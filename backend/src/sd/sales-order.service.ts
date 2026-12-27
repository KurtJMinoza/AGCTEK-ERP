import {
    Injectable,
    BadRequestException,
    ConflictException,
    NotFoundException,
    UnauthorizedException,
    Optional,
} from '@nestjs/common'
import { FicoArCreditCheckService } from '../fico/fico-ar-credit-check.service'
import { Prisma } from '@prisma/client'
import { Decimal } from '@prisma/client/runtime/library'
import { randomUUID } from 'crypto'
import { PrismaService } from '../prisma/prisma.service'
import { PricingResolutionService } from './pricing-resolution.service'
import { DiscountResolutionService } from './discount/discount-resolution.service'
import {
    ChangeSalesOrderLineQtyDto,
    CheckoutPaymentMethod,
    CreateMarketplaceCheckoutDto,
    CreateRetailSalesOrderDto,
    CreateRetailSalesOrderLineDto,
    CreateSalesOrderDto,
    CreateSalesOrderFromCrmOpportunityInput,
    CustomerCancelOrderDto,
    DemoPaymentStatus,
    ListSalesOrdersQueryDto,
    SD_CATALOG_CURRENCY,
    UpdateOrderPaymentStatusDto,
    UpdateRetailSalesOrderStatusDto,
} from './dto/sales-order.dto'
import {
    RESELLER_PACKAGE_ORDER_SOURCE,
    type ResellerPackageOrderInput,
    type ResellerPackageOrderResult,
    type ResellerPackagePaymentMethod,
} from './reseller-package-order.types'
import { RetailClientService } from '../retail/retail-client.service'
import { groupLinesByDivision } from './marketplace-checkout.util'
import { ProductService } from './product.service'
import { SdEventEmitterService } from './sd-event-emitter.service'
import { resolveCommercialCustomerIds } from './customer-master'
import { SD_EVENTS } from './sd-event.types'
import { SdMmPipelineService } from './sd-mm-pipeline.service'
import {
    assertCatalogLineInput,
    assertSellable,
    loadBillableCustomer,
    priceCatalogLines,
} from './sd-catalog-pricing'
import { QuotationService } from './quotation.service'
import { CommercialAvailabilityService } from './commercial-availability.service'
import { SalesInvoiceService } from './sales-invoice.service'
import {
    COD_PENDING_STATUS,
    fromCents,
    summarizeCodCollection,
    toCents,
    type CodCollectionResult,
    type CodCollectionSummary,
    type CodOrderState,
} from './cod-collection'

/** Retail order to persist: single-division (header `divisionId`) or a marketplace master (lines tagged). */
type RetailOrderInput = Omit<
    CreateRetailSalesOrderDto,
    'divisionId' | 'lines'
> & {
    divisionId: string | null
    lines: ReadonlyArray<
        CreateRetailSalesOrderLineDto & { divisionId?: string }
    >
    paymentMethod?: CheckoutPaymentMethod
    paymentProvider?: string
    cardDemoSimulateFailure?: boolean
}

/** One demo-mode checkout payment outcome (no real gateways connected). */
type DemoPaymentPlan = {
    method: CheckoutPaymentMethod | ResellerPackagePaymentMethod
    provider: string | null
    status: DemoPaymentStatus
    /** COD is a real collection method; the remaining choices are demo-only. */
    isDemo: boolean
    reference: string
    paidAt: Date | null
}

/** Payment record statuses that allow warehouse fulfillment (reservation + picking). */
const FULFILLMENT_READY_PAYMENT_STATUSES: ReadonlySet<string> = new Set([
    'Paid',
    'Authorized',
    'Verified',
    'Pending Collection', // Cash on Delivery — collected at the door.
    'Confirmed',
])

export function paymentAllowsFulfillment(
    status: string | null | undefined,
): boolean {
    return !!status && FULFILLMENT_READY_PAYMENT_STATUSES.has(status)
}

export function canStartFulfillment(
    paymentMethod?: string | null,
    paymentStatus?: string | null,
): boolean {
    if (!paymentStatus) return false
    if (
        paymentStatus === 'Failed' ||
        paymentStatus === 'Cancelled' ||
        paymentStatus === 'Refunded' ||
        paymentStatus === 'Pending Verification'
    ) {
        return false
    }
    return FULFILLMENT_READY_PAYMENT_STATUSES.has(paymentStatus)
}

/** Storefront divisions whose e-commerce orders require a registered client account. */
const SIGNED_IN_ECOMMERCE_DIVISIONS: ReadonlySet<string> = new Set([
    'DIV_RETAIL',
    'DIV_LPG',
    'DIV_APPLIANCES',
])

/** Server-authoritative flat delivery fee per selling division (PHP).
 *  The backend re-verifies checkout shipping against this rate — the
 *  storefront never decides its own freight. Override with env. */
const ECOMMERCE_FREIGHT_PHP = Number(process.env.ECOMMERCE_FREIGHT_PHP ?? 50)

export interface CrmSalesOrderHandoffResult {
    salesOrderId: string
    orderNumber: string
    status: string
    customerId: string
    currency: string
    total: string | null
    created: boolean
}

function crmHandoffResult(
    order: {
        id: string
        orderNumber: string
        status: string
        customerId: string
        currency: string
        totalAmount: Decimal | null
    },
    created: boolean,
): CrmSalesOrderHandoffResult {
    return {
        salesOrderId: order.id,
        orderNumber: order.orderNumber,
        status: order.status,
        customerId: order.customerId,
        currency: order.currency,
        total: order.totalAmount === null ? null : order.totalAmount.toFixed(2),
        created,
    }
}

@Injectable()
export class SalesOrderService {
    constructor(
        private prisma: PrismaService,
        private sdEvents: SdEventEmitterService,
        private retailClients: RetailClientService,
        private products: ProductService,
        private mmPipeline: SdMmPipelineService,
        private quotations: QuotationService,
        private commercialAvailability: CommercialAvailabilityService,
        private invoices: SalesInvoiceService,
        private pricingResolution: PricingResolutionService,
        private discountResolution: DiscountResolutionService,
        @Optional() private readonly arCreditCheck?: FicoArCreditCheckService,
    ) {}

    private readonly includes = {
        lines: {
            include: { material: true },
            orderBy: { lineNumber: 'asc' as const },
        },
        warehouse: true,
        company: true,
    }

    async create(dto: CreateSalesOrderDto) {
        if (!dto.lines?.length) {
            throw new BadRequestException('At least one line is required')
        }
        const orderNumber = await this.nextOrderNumber()
        const correlationId = randomUUID()
        return this.prisma.sdSalesOrder.create({
            data: {
                orderNumber,
                companyId: dto.companyId,
                warehouseId: dto.warehouseId,
                customerId: dto.customerId,
                channel: 'STANDARD',
                source: 'ERP',
                correlationId,
                idempotencyKey: dto.idempotencyKey ?? null,
                createdBy: dto.createdBy ?? null,
                status: 'DRAFT',
                lines: {
                    create: dto.lines.map((line, idx) => ({
                        lineNumber: idx + 1,
                        materialId: line.materialId,
                        quantity: new Decimal(line.quantity),
                    })),
                },
            },
            include: this.includes,
        })
    }

    /**
     * CRM Closed Won handoff: an ECOMMERCE / CRM draft priced from the SD catalog.
     * Idempotent on `crmOpportunityId` (unique): a repeat returns the recorded order
     * with `created: false`. No MM work happens until SD confirms the order.
     *
     * Pass `tx` to create inside the caller's transaction. A unique violation then
     * aborts that transaction; the caller retries it (see
     * `isRetryableCrmHandoffConflict`) and the retry finds the recorded order.
     *
     * With `quotationId` the SENT / ACCEPTED quotation is converted instead: its frozen lines and
     * prices become the order and it is marked CONVERTED in the same transaction (unique
     * `quotationId` on the order; a concurrent conversion returns the first order).
     */
    async createFromCrmOpportunity(
        input: CreateSalesOrderFromCrmOpportunityInput,
        options: { tx?: Prisma.TransactionClient; attempt?: number } = {},
    ): Promise<CrmSalesOrderHandoffResult> {
        if (options.tx) {
            return this.createFromCrmOpportunityIn(
                options.tx,
                input,
                options.attempt ?? 0,
            )
        }
        for (let attempt = 0; attempt < 3; attempt++) {
            try {
                return await this.prisma.$transaction((tx) =>
                    this.createFromCrmOpportunityIn(tx, input, attempt),
                )
            } catch (error) {
                if (this.isRetryableCrmHandoffConflict(error)) continue
                throw error
            }
        }
        throw new ConflictException(
            'Could not allocate a sales order number; retry',
        )
    }

    /**
     * True for sales-order unique violations that a retry of the handoff resolves. Quotations'
     * one-active-per-opportunity index also reports target `crmOpportunityId`, so the model is checked.
     */
    isRetryableCrmHandoffConflict(error: unknown) {
        const target = this.uniqueViolationTarget(error)
        const model = (error as Prisma.PrismaClientKnownRequestError).meta
            ?.modelName
        return (
            !!target &&
            (model === undefined || model === 'SdSalesOrder') &&
            (target.includes('crmOpportunityId') ||
                target.includes('orderNumber'))
        )
    }

    private async createFromCrmOpportunityIn(
        tx: Prisma.TransactionClient,
        input: CreateSalesOrderFromCrmOpportunityInput,
        attempt: number,
    ): Promise<CrmSalesOrderHandoffResult> {
        const existing = await tx.sdSalesOrder.findUnique({
            where: { crmOpportunityId: input.crmOpportunityId },
        })
        if (existing) return crmHandoffResult(existing, false)

        if (input.quotationId && input.lines?.length) {
            throw new BadRequestException(
                'Send either a quotation or lines, not both',
            )
        }
        let customer: Awaited<ReturnType<typeof loadBillableCustomer>>
        let commercial: {
            quotationId: string | null
            divisionId: string | null
            subtotal: Decimal
            totalAmount: Decimal
            lines: {
                lineNumber: number
                productId: string
                sku: string
                description: string
                quantity: Decimal
                unitPrice: Decimal
                lineTotal: Decimal
            }[]
        }
        if (input.quotationId) {
            const claim = await this.quotations.claimForConversion(tx, {
                quotationId: input.quotationId,
                crmOpportunityId: input.crmOpportunityId,
                customerId: input.customerId,
                convertedBy: input.createdBy ?? null,
            })
            if (claim.alreadyConverted) {
                const converted = await tx.sdSalesOrder.findUnique({
                    where: { quotationId: input.quotationId },
                })
                if (!converted) {
                    throw new ConflictException(
                        `Quotation ${claim.quote.quotationNumber} is CONVERTED but has no sales order`,
                    )
                }
                return crmHandoffResult(converted, false)
            }
            customer = await loadBillableCustomer(tx, input.customerId)
            const { quote } = claim
            commercial = {
                quotationId: quote.id,
                divisionId: quote.divisionId,
                subtotal: quote.subtotal,
                totalAmount: quote.totalAmount,
                lines: quote.lines.map((l) => ({
                    lineNumber: l.lineNumber,
                    productId: l.productId,
                    sku: l.sku,
                    description: l.description,
                    quantity: l.quantity,
                    unitPrice: l.unitPrice,
                    lineTotal: l.lineTotal,
                })),
            }
        } else {
            assertCatalogLineInput(input.lines)
            customer = await loadBillableCustomer(tx, input.customerId)
            const pricing = await priceCatalogLines(tx, input.lines!)
            const { divisionId } = assertSellable(pricing)
            commercial = {
                quotationId: null,
                divisionId,
                subtotal: pricing.subtotal,
                totalAmount: pricing.subtotal,
                lines: pricing.lines.map(
                    ({ inactive: _inactive, ...line }) => line,
                ),
            }
        }
        const { lines } = commercial

        // POS and retail checkout already refuse a sale with no company.
        // CRM handoff stamps the checkout company when one is configured;
        // confirm still resolves material scope if this stays null.
        const companyId = await this.resolveCheckoutCompanyId()
        const order = await tx.sdSalesOrder.create({
            data: {
                orderNumber: await this.nextOrderNumber('SO', attempt, tx),
                customerId: customer.id,
                customerName: customer.companyName,
                customerEmail: customer.email,
                channel: 'ECOMMERCE',
                source: 'CRM',
                ...(companyId ? { companyId } : {}),
                crmOpportunityId: input.crmOpportunityId,
                quotationId: commercial.quotationId,
                divisionId: commercial.divisionId,
                currency: SD_CATALOG_CURRENCY,
                subtotal: commercial.subtotal,
                totalAmount: commercial.totalAmount,
                status: 'DRAFT',
                correlationId: randomUUID(),
                notes: input.notes ?? null,
                salesOwnerId: input.salesOwnerId ?? null,
                createdBy: input.createdBy ?? null,
                lines: { create: lines },
            },
        })
        return crmHandoffResult(order, true)
    }

    /**
     * Checkout company for a new order, or null when none is configured.
     * Callers that must refuse a sale (POS / retail) check the null themselves.
     */
    private async resolveCheckoutCompanyId(): Promise<string | null> {
        const resolve = this.mmPipeline?.resolveCheckoutCompanyId
        if (typeof resolve !== 'function') return null
        try {
            const companyId = await resolve.call(this.mmPipeline)
            return companyId || null
        } catch {
            return null
        }
    }

    /**
     * All commercial orders of one Customer Master, newest first: orders on its own id and on its
     * linked shop account (storefront orders store the shop account id). `total` counts them all;
     * `unlinkedShopAccounts` names a same-email shop account whose orders are not linked yet.
     *
     * `companyId` limits the page (`unassigned` = orders with no company). Company badges use
     * `orderCompanies`, which stays the full set so a filter can list every company this
     * customer has bought from. A null company is labeled Unassigned in CRM.
     */
    async listForCustomerMaster(
        masterCustomerId: string,
        limit = 20,
        companyId?: string,
    ) {
        const ids = await resolveCommercialCustomerIds(this.prisma, masterCustomerId)
        if (!ids) throw new NotFoundException('Customer not found')
        const baseWhere: Prisma.SdSalesOrderWhereInput = {
            customerId: { in: ids.orderCustomerIds },
        }
        const companyFilter = companyId?.trim()
        const where: Prisma.SdSalesOrderWhereInput = {
            ...baseWhere,
            ...(companyFilter === 'unassigned'
                ? { companyId: null }
                : companyFilter && companyFilter !== 'all'
                  ? { companyId: companyFilter }
                  : {}),
        }
        const [rows, total, matchTotal, companyGroups] = await Promise.all([
            this.prisma.sdSalesOrder.findMany({
                where,
                orderBy: { createdAt: 'desc' },
                take: limit,
                include: {
                    lines: { orderBy: { lineNumber: 'asc' } },
                    company: { select: { id: true, code: true, name: true, logoUrl: true } },
                },
            }),
            this.prisma.sdSalesOrder.count({ where: baseWhere }),
            this.prisma.sdSalesOrder.count({ where }),
            this.prisma.sdSalesOrder.groupBy({
                by: ['companyId'],
                where: baseWhere,
                _count: { _all: true },
            }),
        ])
        const assignedIds = companyGroups
            .map((group) => group.companyId)
            .filter((id): id is string => Boolean(id))
        const companies = assignedIds.length
            ? await this.prisma.company.findMany({
                  where: { id: { in: assignedIds } },
                  select: { id: true, code: true, name: true, logoUrl: true },
              })
            : []
        const companyById = new Map(companies.map((company) => [company.id, company]))
        const branchIds = [
            ...new Set(
                rows
                    .map((row) => row.branchId)
                    .filter((id): id is string => Boolean(id)),
            ),
        ]
        const branches = branchIds.length
            ? await this.prisma.branch.findMany({
                  where: { id: { in: branchIds } },
                  select: { id: true, code: true, name: true },
              })
            : []
        const branchById = new Map(branches.map((branch) => [branch.id, branch]))
        const orderCompanies = companyGroups
            .filter((group) => group.companyId)
            .map((group) => {
                const company = companyById.get(group.companyId!)
                return {
                    id: group.companyId!,
                    code: company?.code ?? null,
                    name: company?.name ?? 'Company',
                    logoUrl: company?.logoUrl ?? null,
                    orderCount: group._count._all,
                }
            })
            .sort((a, b) => (a.code ?? a.name).localeCompare(b.code ?? b.name))
        const unassignedOrderCount =
            companyGroups.find((group) => !group.companyId)?._count._all ?? 0
        return {
            rows: rows.map((row) => ({
                ...row,
                branch: row.branchId
                    ? (branchById.get(row.branchId) ?? null)
                    : null,
            })),
            total,
            matchTotal,
            unlinkedShopAccounts: ids.unlinkedShopAccounts,
            orderCompanies,
            unassignedOrderCount,
        }
    }

    async list(query: ListSalesOrdersQueryDto) {
        const where: Prisma.SdSalesOrderWhereInput = {}
        const and: Prisma.SdSalesOrderWhereInput[] = []
        if (query.channel) where.channel = query.channel
        if (query.source) where.source = query.source
        if (query.customerId) where.customerId = query.customerId
        // `all` (the dashboard's default select value) means no company filter.
        if (query.companyId && query.companyId !== 'all') {
            where.companyId = query.companyId
        }
        if (query.divisionId) {
            and.push({
                OR: [
                    { divisionId: query.divisionId },
                    { lines: { some: { divisionId: query.divisionId } } },
                ],
            })
        }
        if (query.branchId) where.branchId = query.branchId

        const search = query.search?.trim()
        if (search) {
            and.push({
                OR: [
                { orderNumber: { contains: search, mode: 'insensitive' } },
                { customerName: { contains: search, mode: 'insensitive' } },
                    {
                        customerEmail: {
                            contains: search,
                            mode: 'insensitive',
                        },
                    },
                ],
            })
        }
        if (and.length) where.AND = and

        const from = this.dateRangeStart(query.dateRange)
        if (from) where.createdAt = { gte: from }

        const rows = await this.prisma.sdSalesOrder.findMany({
            where,
            orderBy: { createdAt: 'desc' },
            take: query.limit ?? 200,
            include: {
                lines: {
                    orderBy: { lineNumber: 'asc' },
                    include: {
                        material: {
                            select: { id: true, standardCost: true },
                        },
                    },
                },
                company: true,
                // POS split sales need every tender on the detail dialog.
                payments: { orderBy: { createdAt: 'asc' } },
            },
        })
        const cancellation = await this.customerCancellationMap(rows)
        const returnRequests = await this.returnRequestMap(rows)
        return rows.map((row) => ({
            ...row,
            customerCancel: cancellation.get(row.id) ?? {
                canCancel: false,
                reason: null,
            },
            // Active sales-return requests per order so My Orders can show the
            // return status under the item and the refund status when present.
            customerReturns: returnRequests.get(row.id) ?? [],
        }))
    }

    /**
     * Latest non-closed return requests per order (Phase 9 My Orders badges).
     * Only return status + refund status flow to the storefront — no pricing.
     */
    private async returnRequestMap(rows: Array<{ id: string }>) {
        if (!rows.length) return new Map<string, unknown[]>()
        const requests = await this.prisma.sdReturnRequest.findMany({
            where: {
                salesOrderId: { in: rows.map((r) => r.id) },
                status: { notIn: ['CLOSED', 'CANCELLED'] },
            },
            orderBy: { createdAt: 'desc' },
            select: {
                id: true,
                salesOrderId: true,
                requestNumber: true,
                status: true,
                refundStatus: true,
                preferredResolution: true,
                reason: true,
                lines: { select: { salesOrderLineId: true, quantity: true } },
            },
            take: 50,
        })
        const map = new Map<string, unknown[]>()
        for (const request of requests) {
            const bucket = map.get(request.salesOrderId) ?? []
            bucket.push(request)
            map.set(request.salesOrderId, bucket)
        }
        return map
    }

    /**
     * Persists a priced retail order (POS fast-track or e-commerce standard).
     * Idempotent on `idempotencyKey`. Totals are re-verified server-side; no MM
     * events are emitted until retail SKUs are mapped to MM-01 materials.
     */
    async createRetail(
        dto: CreateRetailSalesOrderDto,
        sessionClientId: string | null = null,
        actor?: { role: string } | null,
    ) {
        const existing = await this.prisma.sdSalesOrder.findUnique({
            where: { idempotencyKey: dto.idempotencyKey },
            include: { lines: { orderBy: { lineNumber: 'asc' } } },
        })
        if (existing) return existing

        const isPos = dto.channel === 'POS'
        if (isPos && !dto.branchId) {
            throw new BadRequestException(
                'Select a branch before completing a POS sale.',
            )
        }
        await this.resolveAndSetUnitPrices(
            dto.divisionId,
            dto.lines,
            dto.channel,
            dto.promoCode,
            dto.branchId,
            {
                customerId: dto.customerId,
                companyId: dto.companyId,
                headerDiscountAmount: dto.discountAmount,
                actor,
            },
        )
        this.applyResolvedPricesToLines(dto.lines)
        this.adoptResolvedMerchandiseTotals(dto)
        const totals = this.verifyRetailTotals(dto)
        const account = await this.requireSignedInClient(
            dto.channel,
            [dto.divisionId],
            dto.customerId,
            sessionClientId,
        )
        const snapshots = await this.retailLineSnapshots(
            dto.lines,
            dto.divisionId,
        )
        // POS passes the open register shift's company. Ecommerce (and a POS
        // call that did not) uses the configured selling company. Branch stays
        // whatever the caller sent: required for POS, empty for ecommerce.
        const requestedCompanyId = dto.companyId?.trim() || null
        let checkoutCompanyId = requestedCompanyId
        if (!checkoutCompanyId) {
            try {
                checkoutCompanyId =
                    await this.mmPipeline.resolveCheckoutCompanyId()
            } catch {
                checkoutCompanyId = null
            }
        }
        if (!checkoutCompanyId) {
            throw new BadRequestException(
                'No company is configured for this store. Please contact your administrator before completing the sale.',
            )
        }

        // A counter sale is a request for stock too: require current MM ATP for
        // the fulfillment warehouse before the order exists. Without this a POS
        // terminal could sell stock that another terminal already took, and the
        // sale would only fail later at reservation/PGI.
        if (isPos) {
            await this.commercialAvailability.assertCheckoutAvailability({
                companyId: checkoutCompanyId,
                lines: dto.lines.map((line) => ({
                    ...line,
                    divisionId: dto.divisionId,
                })),
                channel: 'POS',
                branchId: dto.branchId ?? null,
            })
        }

        for (let attempt = 0; attempt < 3; attempt++) {
            const orderNumber = await this.nextOrderNumber(
                isPos ? 'POS' : 'SO',
                attempt,
            )
            try {
                const created = await this.prisma.sdSalesOrder.create({
                    data: this.retailOrderData(
                        dto,
                        totals,
                        account?.email,
                        orderNumber,
                        randomUUID(),
                        undefined,
                        snapshots,
                        checkoutCompanyId,
                    ),
                    include: { lines: { orderBy: { lineNumber: 'asc' } } },
                })
                const { integrated, order: enriched } =
                    await this.mmPipeline.integrateConfirmedOrder(created.id)
                // Material resolution may move the header onto the company that
                // holds the stock. A POS sale's commercial company and branch
                // stay the register shift; goods issue still uses the reservation.
                let current = enriched ?? created
                if (isPos && requestedCompanyId && dto.branchId) {
                    current = await this.prisma.sdSalesOrder.update({
                        where: { id: created.id },
                        data: {
                            companyId: requestedCompanyId,
                            branchId: dto.branchId,
                        },
                        include: { lines: { orderBy: { lineNumber: 'asc' } } },
                    })
                }
                // A staged POS checkout completes the order only after the
                // tenders are captured and the goods issue is posted.
                if (isPos && integrated && dto.deferCompletion !== true) {
                    return this.prisma.sdSalesOrder.update({
                        where: { id: created.id },
                        data: { status: 'COMPLETED' },
                        include: { lines: { orderBy: { lineNumber: 'asc' } } },
                    })
                }
                // Enrichment rewrites companyId/warehouseId from the linked MM
                // material (e.g. AWIC stock while checkout defaulted to AGCTEK).
                // Return that refreshed row so POS goods-issue looks up bins
                // under the company that actually holds the stock.
                if (current) return current
                return this.prisma.sdSalesOrder.findUniqueOrThrow({
                    where: { id: created.id },
                    include: { lines: { orderBy: { lineNumber: 'asc' } } },
                })
            } catch (error) {
                const target = this.uniqueViolationTarget(error)
                if (target?.includes('idempotencyKey')) {
                    const existing =
                        await this.prisma.sdSalesOrder.findUniqueOrThrow({
                            where: { idempotencyKey: dto.idempotencyKey },
                            include: {
                                lines: { orderBy: { lineNumber: 'asc' } },
                            },
                        })
                    return existing
                }
                if (target?.includes('orderNumber')) continue
                throw error
            }
        }
        throw new ConflictException(
            'Could not allocate a sales order number; retry',
        )
    }

    /**
     * Marketplace checkout: the whole cart (any mix of divisions) becomes ONE
     * master ECOMMERCE sales order. SD does not split the cart — every line
     * carries its own `divisionId` and MM splits fulfillment downstream. The
     * header `divisionId` stays null. Idempotent on `checkoutId`.
     */
    async createMarketplaceCheckout(
        dto: CreateMarketplaceCheckoutDto,
        sessionClientId: string | null = null,
        actor?: { role: string } | null,
    ) {
        const master: RetailOrderInput = {
            channel: 'ECOMMERCE',
            idempotencyKey: dto.checkoutId,
            divisionId: null,
                customerId: dto.customerId,
                customerName: dto.customerName,
                customerEmail: dto.customerEmail,
            lines: dto.cartItems,
            subtotal: dto.subtotal,
            discountAmount: dto.discountAmount,
            promoCode: dto.promoCode,
            shippingAmount: dto.shippingAmount,
            totalAmount: dto.totalAmount,
                shippingAddress: dto.shippingAddress,
                createdBy: dto.createdBy,
            paymentMethod: dto.paymentMethod,
            paymentProvider: dto.paymentProvider,
            cardDemoSimulateFailure: dto.cardDemoSimulateFailure,
        }
        const payment = this.demoPaymentPlan(dto)

        const existing = await this.findCheckoutOrder(dto.checkoutId)
        if (existing) {
            // Replayed checkout: heal a payment record that a crash may have
            // missed without touching the already-recorded order. Enrichment
            // remains safe to repeat and lets a recovered eligible checkout
            // resume the canonical SD-to-MM handoff.
            const enriched = await this.mmPipeline.enrichOrderForMmIntegration(
                existing.id,
            )
            await this.recordPaymentForOrder(
                enriched ?? existing,
                payment,
                dto.createdBy,
            )
            if (enriched && this.isFulfillmentEligible(enriched)) {
                await this.createReservationAndPickingForSalesOrder(existing.id)
            }
            return this.checkoutResult(dto, existing)
        }

        // A declined demo card creates no order. Standard ERP behavior: when
        // payment fails at checkout, nothing is persisted — the cart stays and
        // the shopper can retry another method. Creating a CONFIRMED order for
        // a Failed payment would leave a phantom order that can never fulfill.
        if (payment.status === 'Failed') {
            throw new BadRequestException(
                'Payment declined. No order was placed — please try another payment method.',
            )
        }

        for (const [divisionId, items] of groupLinesByDivision(dto.cartItems)) {
            // Resolve the cart lines themselves so the saved order keeps the
            // winning discount. A copy would drop it and charge the list price.
            await this.resolveAndSetUnitPrices(
                divisionId,
                items,
                master.channel,
                dto.promoCode,
                master.branchId,
                {
                    customerId: dto.customerId,
                    headerDiscountAmount: dto.discountAmount,
                    actor,
                },
            )
            this.applyResolvedPricesToLines(items)
            await this.verifyCatalogPrices(divisionId, items)
        }
        this.adoptResolvedMerchandiseTotals(master)
        const totals = this.verifyRetailTotals(master)
        const account = await this.requireSignedInClient(
            master.channel,
            dto.cartItems.map((line) => line.divisionId),
            dto.customerId,
            sessionClientId,
        )
        const snapshots = await this.retailLineSnapshots(dto.cartItems, null)

        // Ecommerce company comes from the Organization selling company
        // (validated to exist) — never from the client, and never a branch.
        // Block checkout when no company is configured.
        let checkoutCompanyId: string | null = null
        try {
            checkoutCompanyId = await this.mmPipeline.resolveCheckoutCompanyId()
        } catch {
            checkoutCompanyId = null
        }
        if (!checkoutCompanyId) {
            throw new BadRequestException(
                'No company is configured for this store. Please contact your administrator before placing an order.',
            )
        }

        // A storefront quantity is only a request. Before creating an SO,
        // resolve the product-to-material assignments and require current MM
        // ATP for the actual fulfillment warehouse. This prevents an
        // out-of-stock cart from becoming an order that cannot be reserved.
        await this.commercialAvailability.assertCheckoutAvailability(
            {
                companyId: checkoutCompanyId,
                lines: dto.cartItems,
                channel: 'ECOMMERCE',
            },
        )

        for (let attempt = 0; attempt < 3; attempt++) {
            const orderNumber = await this.nextOrderNumber('SO', attempt)
            try {
                const order = await this.prisma.sdSalesOrder.create({
                                data: this.retailOrderData(
                        master,
                        totals,
                                    account?.email,
                                    orderNumber,
                                    dto.checkoutId,
                        payment,
                        snapshots,
                        checkoutCompanyId,
                    ),
                    include: { lines: { orderBy: { lineNumber: 'asc' } } },
                })
                // Material resolution + company/warehouse scope always run;
                // a payment record is persisted before the fulfillment event.
                // Reservation and auto-picking only fire when that payment is
                // cleared for fulfillment (see demoPaymentPlan).
                const enriched =
                    await this.mmPipeline.enrichOrderForMmIntegration(order.id)
                await this.recordPaymentForOrder(
                    enriched ?? order,
                    payment,
                    dto.createdBy,
                )
                if (enriched && this.isFulfillmentEligible(enriched)) {
                    await this.createReservationAndPickingForSalesOrder(
                        order.id,
                    )
                }
                return this.checkoutResult(dto, order)
            } catch (error) {
                const target = this.uniqueViolationTarget(error)
                if (target?.includes('idempotencyKey')) {
                    const recorded = await this.findCheckoutOrder(
                        dto.checkoutId,
                    )
                    if (recorded) {
                        const enriched =
                            await this.mmPipeline.enrichOrderForMmIntegration(
                                recorded.id,
                            )
                        await this.recordPaymentForOrder(
                            enriched ?? recorded,
                            payment,
                            dto.createdBy,
                        )
                        if (enriched && this.isFulfillmentEligible(enriched)) {
                            await this.createReservationAndPickingForSalesOrder(
                                recorded.id,
                            )
                        }
                        return this.checkoutResult(dto, recorded)
                    }
                }
                if (target?.includes('orderNumber')) continue
                throw error
            }
        }
        throw new ConflictException(
            'Could not allocate a sales order number; retry',
        )
    }

    /**
     * Demo-mode payment outcome for a checkout. No real gateway is connected:
     * COD is recorded pending collection, demo cards may simulate failure,
     * wallets/QR confirm as paid, bank transfers wait for admin verification.
     */
    private demoPaymentPlan(
        dto: CreateMarketplaceCheckoutDto,
    ): DemoPaymentPlan {
        const reference = `DEMO-${dto.checkoutId
            .replace(/[^a-zA-Z0-9]/g, '')
            .slice(-10)
            .toUpperCase()}`
        const paidAt = new Date()
        switch (dto.paymentMethod) {
            case 'COD':
                return {
                    method: dto.paymentMethod,
                    provider: dto.paymentProvider ?? null,
                    status: 'Pending Collection',
                    isDemo: false,
                    reference,
                    paidAt: null,
                }
            case 'BANK_TRANSFER_DEMO':
                return {
                    method: dto.paymentMethod,
                    provider: dto.paymentProvider ?? null,
                    status: 'Pending Verification',
                    isDemo: true,
                    reference,
                    paidAt: null,
                }
            case 'CARD_DEMO':
                return dto.cardDemoSimulateFailure
                    ? {
                          method: dto.paymentMethod,
                          provider: dto.paymentProvider ?? null,
                          status: 'Failed',
                          isDemo: true,
                          reference,
                          paidAt: null,
                      }
                    : {
                          method: dto.paymentMethod,
                          provider: dto.paymentProvider ?? null,
                          status: 'Paid',
                          isDemo: true,
                          reference,
                          paidAt,
                      }
            case 'WALLET_DEMO':
            case 'QR_DEMO':
                return {
                    method: dto.paymentMethod,
                    provider: dto.paymentProvider ?? null,
                    status: 'Paid',
                    isDemo: true,
                    reference,
                    paidAt,
                }
        }
    }

    /**
     * Reseller package or tier upgrade. CRM has already verified the payment,
     * so the order is created Paid and released to MM like a paid e-commerce
     * order: material resolution, payment record, reservation and picking.
     * Revenue posts when the invoice issues on delivery. Idempotent on
     * `idempotencyKey`; a replay heals a missing payment record or release.
     */
    async createResellerPackageOrder(input: ResellerPackageOrderInput): Promise<ResellerPackageOrderResult> {
        const payment: DemoPaymentPlan = {
            method: input.payment.method,
            provider: null,
            status: 'Paid',
            isDemo: false,
            reference: input.payment.reference?.trim() || input.idempotencyKey,
            paidAt: input.payment.paidAt,
        }
        const existing = await this.prisma.sdSalesOrder.findUnique({
            where: { idempotencyKey: input.idempotencyKey },
        })
        if (existing) return this.releasePaidPackageOrder(existing, payment, input.createdBy)

        const product = await this.prisma.sdProduct.findUnique({
            where: { id: input.productId },
            select: {
                sku: true,
                divisionId: true,
                status: true,
                productConfig: true,
                defaultVariantId: true,
            },
        })
        if (!product || product.status !== 'ACTIVE') {
            throw new BadRequestException('The package product is not an active catalog product')
        }
        if (product.productConfig !== 'SIMPLE') {
            throw new BadRequestException('The package product must not have options to choose from')
        }
        const customer = await loadBillableCustomer(this.prisma, input.customerId)
        const unitPrice = new Decimal(input.unitPrice).toDecimalPlaces(2)
        const shipping = new Decimal(input.shippingAmount).toDecimalPlaces(2)
        const order: RetailOrderInput = {
            channel: 'ECOMMERCE',
            idempotencyKey: input.idempotencyKey,
            divisionId: product.divisionId,
            customerId: customer.id,
            customerName: customer.companyName,
            customerEmail: customer.email ?? undefined,
            lines: [
                {
                    sku: product.sku,
                    variantId: product.defaultVariantId ?? undefined,
                    description: input.description,
                    quantity: 1,
                    unitPrice: unitPrice.toNumber(),
                    lineTotal: unitPrice.toNumber(),
                },
            ],
            subtotal: unitPrice.toNumber(),
            discountAmount: 0,
            shippingAmount: shipping.toNumber(),
            totalAmount: unitPrice.plus(shipping).toNumber(),
            shippingAddress: input.shipTo,
            createdBy: input.createdBy,
        }
        const totals = this.verifyRetailTotals(order, 'STAFF_VERIFIED')
        const snapshots = await this.retailLineSnapshots(order.lines, product.divisionId)

        for (let attempt = 0; attempt < 3; attempt++) {
            try {
                const created = await this.prisma.sdSalesOrder.create({
                    data: {
                        ...this.retailOrderData(
                            order,
                            totals,
                            undefined,
                            await this.nextOrderNumber('SO', attempt),
                            randomUUID(),
                            payment,
                            snapshots,
                            input.companyId,
                        ),
                        source: RESELLER_PACKAGE_ORDER_SOURCE,
                    },
                })
                return this.releasePaidPackageOrder(created, payment, input.createdBy)
            } catch (error) {
                const target = this.uniqueViolationTarget(error)
                if (target?.includes('idempotencyKey')) {
                    const recorded = await this.prisma.sdSalesOrder.findUniqueOrThrow({
                        where: { idempotencyKey: input.idempotencyKey },
                    })
                    return this.releasePaidPackageOrder(recorded, payment, input.createdBy)
                }
                if (target?.includes('orderNumber')) continue
                throw error
            }
        }
        throw new ConflictException('Could not allocate a sales order number; retry')
    }

    /** A shortage leaves the paid order confirmed; SD can create the missing fulfillment later. */
    private async releasePaidPackageOrder(
        order: { id: string; orderNumber: string; companyId: string | null; customerId: string; totalAmount: Decimal | null },
        payment: DemoPaymentPlan,
        createdBy: string,
    ): Promise<ResellerPackageOrderResult> {
        const enriched = await this.mmPipeline.enrichOrderForMmIntegration(order.id)
        await this.recordPaymentForOrder(enriched ?? order, payment, createdBy)
        let fulfillmentError: string | null = null
        if (enriched && this.isFulfillmentEligible(enriched)) {
            try {
                await this.createReservationAndPickingForSalesOrder(order.id)
            } catch (error) {
                fulfillmentError = error instanceof Error ? error.message : String(error)
            }
        }
        return { salesOrderId: order.id, orderNumber: order.orderNumber, fulfillmentError }
    }

    /**
     * One payment record per order, always company-scoped. Uses the enriched
     * order's company so `companyId` is never null (checks skipped otherwise).
     */
    private async recordPaymentForOrder(
        order: {
            id: string
            companyId: string | null
            customerId: string
            totalAmount: Decimal | null
        },
        payment: DemoPaymentPlan,
        createdBy?: string,
    ) {
        if (!order.companyId) return null
        // The first checkout is authoritative. A retry only heals a missing
        // record; it must not rewrite its payment outcome. A POS sale may carry
        // several tenders, so the write is keyed by the order, not by a unique
        // per-order constraint.
        const existing = await this.prisma.sdSalesOrderPayment.findFirst({
            where: { salesOrderId: order.id },
        })
        if (existing) return existing
        const idempotencyKey = `order:${order.id}`
        return this.prisma.sdSalesOrderPayment.upsert({
            where: { idempotencyKey },
            create: {
                companyId: order.companyId,
                salesOrderId: order.id,
                customerId: order.customerId,
                paymentMethod: payment.method,
                paymentProvider: payment.provider,
                amount: order.totalAmount ?? new Decimal(0),
                tenderAmount: order.totalAmount ?? new Decimal(0),
                currency: SD_CATALOG_CURRENCY,
                status: payment.status,
                referenceNumber: payment.reference,
                idempotencyKey,
                isDemo: payment.isDemo,
                paidAt: payment.paidAt,
                createdBy: createdBy ?? null,
            },
            update: {},
        })
    }

    /**
     * Determines whether an order's payment outcome is eligible for warehouse fulfillment.
     * Cash on Delivery (Pending Collection or Paid) = eligible.
     * Paid / Authorized / Verified demo payments = eligible.
     * Bank Transfer (Pending Verification) = not eligible until verified.
     * Failed / Cancelled / Refunded = not eligible.
     */
    isFulfillmentEligible(order: {
        channel?: string | null
        paymentMethod?: string | null
        paymentStatus?: string | null
        status?: string | null
    }): boolean {
        if (order.status === 'CANCELLED' || order.status === 'COMPLETED') {
            return false
        }
        if (
            order.paymentStatus === 'Failed' ||
            order.paymentStatus === 'Cancelled' ||
            order.paymentStatus === 'Refunded' ||
            order.paymentStatus === 'Pending Verification'
        ) {
            return false
        }
        if (
            order.paymentMethod === 'COD' &&
            (order.paymentStatus === 'Pending Collection' ||
                order.paymentStatus === 'Paid')
        ) {
            return true
        }
        if (
            order.paymentStatus === 'Paid' ||
            order.paymentStatus === 'Authorized' ||
            order.paymentStatus === 'Verified' ||
            order.paymentStatus === 'Confirmed'
        ) {
            return true
        }
        if (!order.paymentMethod && order.channel !== 'ECOMMERCE') {
            return true
        }
        return false
    }

    private paymentBlocksFulfillment(order: {
        channel: string
        paymentMethod?: string | null
        paymentStatus?: string | null
        status?: string | null
    }) {
        if (order.status === 'CANCELLED' || order.status === 'COMPLETED') {
            return true
        }
        return !this.isFulfillmentEligible(order)
    }

    /**
     * The sole SD release point for a paid/eligible order. It never creates
     * reservations or pick tasks itself; it emits the established SD-to-MM
     * confirmation contract, which remains idempotent in MM.
     */
    private async emitFulfillmentIfEligible(
        order: NonNullable<
            Awaited<
                ReturnType<SdMmPipelineService['enrichOrderForMmIntegration']>
            >
        >,
    ) {
        if (this.paymentBlocksFulfillment(order)) return false
        if (!this.mmPipeline.isMmLinked(order)) return false
        // Re-delivery is deliberately safe. The MM consumer receipt,
        // source/warehouse reservation idempotency, and allocation-line task
        // key together prevent duplicate work. Re-emitting is required to
        // heal a partial failure where one line was reserved before another
        // warehouse failed to generate its pick task.
        await this.mmPipeline.emitSalesOrderConfirmedIntegration(order)
        return true
    }

    private findCheckoutOrder(checkoutId: string) {
        return this.prisma.sdSalesOrder.findUnique({
            where: { idempotencyKey: checkoutId },
            include: { lines: { orderBy: { lineNumber: 'asc' } } },
        })
    }

    /** A replayed `checkoutId` must describe the cart that was recorded. */
    private checkoutResult(
        dto: CreateMarketplaceCheckoutDto,
        order: NonNullable<
            Awaited<ReturnType<SalesOrderService['findCheckoutOrder']>>
        >,
    ) {
        const sameCart =
            order.channel === 'ECOMMERCE' &&
            order.lines.length === dto.cartItems.length &&
            dto.cartItems.every((item, idx) => {
                const line = order.lines[idx]
                return (
                    line.sku === item.sku &&
                    line.divisionId === item.divisionId &&
                    line.quantity.eq(item.quantity)
                )
            })
        if (!sameCart) {
            throw new ConflictException(
                'This checkout was already placed with a different cart',
            )
        }
        return {
            checkoutId: dto.checkoutId,
            salesOrderId: order.id,
            orderNumber: order.orderNumber,
            order,
        }
    }

    /**
     * Latest catalog product / variant data per retail line. Snapshots are
     * stored on the order line so order history keeps the correct name and
     * photo even when the catalog product or its image changes later.
     */
    private async retailLineSnapshots(
        lines: ReadonlyArray<
            CreateRetailSalesOrderLineDto & { divisionId?: string }
        >,
        headerDivisionId: string | null,
    ) {
        const skuKeys = new Set<string>()
        const variantIds = new Set<string>()
        for (const line of lines) {
            const divisionId = line.divisionId ?? headerDivisionId
            if (line.sku && divisionId) skuKeys.add(`${divisionId}:${line.sku}`)
            if (line.variantId) variantIds.add(line.variantId)
        }
        const [products, variants] = await Promise.all([
            skuKeys.size
                ? this.prisma.sdProduct.findMany({
                      where: {
                          OR: [...skuKeys].map((key) => {
                              const [divisionId, sku] = key.split(':')
                              return { divisionId, sku }
                          }),
                      },
                      select: {
                          divisionId: true,
                          sku: true,
                          name: true,
                          imageUrl: true,
                      },
                  })
                : Promise.resolve([]),
            variantIds.size
                ? this.prisma.sdProductVariant.findMany({
                      where: { id: { in: [...variantIds] } },
                      select: {
                          id: true,
                          variantName: true,
                          sku: true,
                          barcode: true,
                          imageUrl: true,
                      },
                  })
                : Promise.resolve([]),
        ])
        return {
            productByKey: new Map(
                products.map((product) => [
                    `${product.divisionId}:${product.sku}`,
                    product,
                ]),
            ),
            variantById: new Map(
                variants.map((variant) => [variant.id, variant]),
            ),
        }
    }

    private retailOrderData(
        dto: RetailOrderInput,
        totals: ReturnType<SalesOrderService['verifyRetailTotals']>,
        accountEmail: string | undefined,
        orderNumber: string,
        correlationId: string,
        payment?: DemoPaymentPlan,
        snapshots?: Awaited<
            ReturnType<SalesOrderService['retailLineSnapshots']>
        >,
        companyId?: string | null,
    ):
        | Prisma.SdSalesOrderCreateInput
        | Prisma.SdSalesOrderUncheckedCreateInput {
        const isPos = dto.channel === 'POS'
        // A staged POS checkout keeps the order CONFIRMED until the tenders are
        // captured and the goods issue is posted.
        const deferred = isPos && dto.deferCompletion === true
        const shipTo = isPos ? undefined : dto.shippingAddress
        return {
            orderNumber,
            channel: dto.channel,
            source: isPos ? 'POS' : 'WEBSITE',
            companyId: companyId ?? null,
            divisionId: dto.divisionId,
            branchId: dto.branchId ?? null,
            customerId: dto.customerId,
            customerName: dto.customerName,
            customerEmail: accountEmail ?? dto.customerEmail ?? null,
            shipToName: shipTo?.fullName ?? null,
            shipToPhone: shipTo?.phone ?? null,
            shipToAddressLine1: shipTo?.addressLine1 ?? null,
            shipToCity: shipTo?.city ?? null,
            shipToRegion: shipTo?.region ?? null,
            shipToPostalCode: shipTo?.postalCode ?? null,
            shipToCountry: shipTo?.country ?? null,
            subtotal: totals.subtotal,
            discountAmount: totals.discountAmount,
            promoCode: dto.promoCode ?? null,
            shippingAmount: totals.shippingAmount,
            taxAmount: totals.taxAmount,
            totalAmount: totals.totalAmount,
            paymentReceived: totals.paymentReceived,
            changeAmount: totals.changeAmount,
            paymentMethod: payment?.method ?? null,
            paymentStatus: payment?.status ?? null,
            paymentReference: payment?.reference ?? null,
            paymentProvider: payment?.provider ?? null,
            isDemoPayment: payment?.isDemo ?? false,
            status: isPos ? (deferred ? 'CONFIRMED' : 'COMPLETED') : 'CONFIRMED',
            correlationId,
            idempotencyKey: dto.idempotencyKey,
            createdBy: dto.createdBy ?? null,
            lines: {
                create: dto.lines.map((line, idx) => {
                    const divisionId = line.divisionId ?? dto.divisionId
                    const key =
                        line.sku && divisionId
                            ? `${divisionId}:${line.sku}`
                            : null
                    const product = key
                        ? snapshots?.productByKey.get(key)
                        : undefined
                    const variant = line.variantId
                        ? snapshots?.variantById.get(line.variantId)
                        : undefined
                    return {
                    lineNumber: idx + 1,
                        divisionId,
                        companyId: companyId ?? null,
                    sku: line.sku,
                    description: line.description,
                        productNameSnapshot:
                            product?.name ?? line.description ?? undefined,
                        productSkuSnapshot:
                            product?.sku ?? line.sku ?? undefined,
                        productImageSnapshot: product?.imageUrl?.trim()
                            ? product.imageUrl
                            : undefined,
                        variantId: line.variantId ?? null,
                        variantName:
                            variant?.variantName ?? line.variantName ?? null,
                        variantSku: variant?.sku ?? null,
                        variantBarcode: variant?.barcode ?? null,
                        quantity: new Decimal(line.quantity),
                        unitPrice: new Decimal(
                            (line as any)._resolvedUnitPrice ?? line.unitPrice,
                        ),
                        lineTotal: new Decimal(
                            (line as any)._resolvedUnitPrice != null
                                ? Number((line as any)._resolvedUnitPrice) *
                                      Number(line.quantity)
                                : line.lineTotal,
                        ),
                        listUnitPrice:
                            (line as any)._resolvedListUnitPrice != null
                                ? new Decimal((line as any)._resolvedListUnitPrice)
                                : null,
                        discountTemplateId:
                            (line as any)._resolvedDiscountTemplateId ?? null,
                        discountCode:
                            (line as any)._resolvedDiscountCode ?? null,
                        discountName:
                            (line as any)._resolvedDiscountName ?? null,
                        discountType:
                            (line as any)._resolvedDiscountType ?? null,
                        discountValue:
                            (line as any)._resolvedDiscountValue != null
                                ? new Decimal((line as any)._resolvedDiscountValue)
                                : null,
                        discountAmount:
                            (line as any)._resolvedDiscountPerUnit != null
                                ? new Decimal((line as any)._resolvedDiscountPerUnit)
                                : null,
                        integrationStatus:
                            isPos && !deferred ? 'FULFILLED' : 'OPEN',
                    }
                }),
            },
        }
    }

    /**
     * Retail back-office lifecycle actions. Cancellation is allowed only
     * before warehouse work; completion is allowed only after SCM marks the
     * shipment delivered.
     */
    async updateRetailStatus(id: string, dto: UpdateRetailSalesOrderStatusDto) {
        const order = await this.findOne(id)
        if (order.channel !== 'ECOMMERCE') {
            throw new BadRequestException(
                'Only e-commerce orders can be updated through this endpoint',
            )
        }
        if (order.status === dto.status) return order

        if (dto.status === 'CANCELLED') {
            const gate = await this.customerCancellationState(order)
            if (!gate.canCancel) {
                throw new ConflictException(
                    gate.reason ?? 'This order can no longer be cancelled',
                )
            }
            return this.cancelRetailOrderBeforeFulfillment(order)
        }

        if (dto.status === 'COMPLETED') {
            return this.completeDeliveredRetailOrder(order)
        }

        throw new BadRequestException('Unsupported sales order status change')
    }

    /**
     * Admin action on an e-commerce order's demo payment record: mark a bank
     * transfer Verified / a COD Collected / any order Paid. When the payment
     * becomes allowed for fulfillment, reservation + auto picking are
     * triggered if they have not been created yet.
     */
    async updateOrderPaymentStatus(
        id: string,
        dto: UpdateOrderPaymentStatusDto,
    ) {
        const order = await this.prisma.sdSalesOrder.findUnique({
            where: { id },
            include: {
                lines: { orderBy: { lineNumber: 'asc' } },
                payments: { orderBy: { createdAt: 'desc' } },
            },
        })
        if (!order) throw new NotFoundException('Sales order not found')
        const payment = order.payments[0]
        if (!payment) {
            throw new BadRequestException(
                'This order has no payment record to update',
            )
        }
        if (order.status === 'CANCELLED' || order.status === 'COMPLETED') {
            throw new ConflictException(
                `Cannot record payment for a ${order.status.toLowerCase()} order`,
            )
        }
        if (order.status === 'DELIVERED' && payment.paymentMethod !== 'COD') {
            throw new ConflictException(
                'Only an unpaid Cash on Delivery order can be collected after delivery',
            )
        }
        if (payment.status === dto.status) return this.findOne(id)

        const target = dto.status
        const settled =
            payment.status === 'Paid' || payment.status === 'Refunded'
        if (target === 'Refunded' && payment.status !== 'Paid') {
            throw new ConflictException(
                `Only a Paid payment can be refunded (current: ${payment.status})`,
            )
        }
        if ((target === 'Failed' || target === 'Cancelled') && settled) {
            throw new ConflictException(
                `Cannot mark a ${payment.status} payment as ${target}`,
            )
        }

        await this.transitionPayment(id, payment, target)
        return this.findOne(id)
    }

    /**
     * Claims the exact observed payment state. Only the request that wins
     * this compare-and-set applies side effects (invoice PAID, fulfillment
     * release); a concurrent request gets `false` and changes nothing.
     */
    private async transitionPayment(
        salesOrderId: string,
        payment: { id: string; status: string; paidAt: Date | null },
        target: UpdateOrderPaymentStatusDto['status'],
    ): Promise<boolean> {
        const paidAt =
            target === 'Paid' || target === 'Verified'
                ? (payment.paidAt ?? new Date())
                : payment.paidAt
        const transitioned = await this.prisma.$transaction(async (tx) => {
            const claim = await tx.sdSalesOrderPayment.updateMany({
                where: { id: payment.id, status: payment.status },
                data: { status: target, paidAt },
            })
            if (claim.count === 0) return false
            await tx.sdSalesOrder.update({
                where: { id: salesOrderId },
                data: { paymentStatus: target },
            })
            return true
        })
        if (!transitioned) return false

        // Fulfillment gate opens when payment is cleared (Paid / Verified / Authorized):
        // reserve + auto picking if picking does not exist yet.
        if (
            target === 'Paid' ||
            target === 'Verified' ||
            target === 'Authorized'
        ) {
            if (target === 'Paid') {
                await this.invoices.markPaidForSalesOrder(
                    salesOrderId,
                    paidAt ?? new Date(),
                )
            }
            await this.createReservationAndPickingForSalesOrder(salesOrderId)
        }
        return true
    }

    /** COD collection state of the given orders; null when none is Cash on Delivery. */
    async getCodCollection(salesOrderIds: string[]): Promise<CodCollectionSummary | null> {
        return summarizeCodCollection(await this.loadCodOrders(salesOrderIds))
    }

    /**
     * Ship-to contact per order for the delivering driver (orders without a
     * phone are omitted). Callers decide when a driver may see it.
     */
    async getShipToContacts(
        salesOrderIds: string[],
    ): Promise<Map<string, { orderNumber: string; name: string | null; phone: string }>> {
        const result = new Map<string, { orderNumber: string; name: string | null; phone: string }>()
        if (!salesOrderIds.length) return result
        const orders = await this.prisma.sdSalesOrder.findMany({
            where: { id: { in: salesOrderIds } },
            select: {
                id: true,
                orderNumber: true,
                shipToName: true,
                customerName: true,
                shipToPhone: true,
            },
        })
        for (const order of orders) {
            const phone = order.shipToPhone?.trim()
            if (!phone) continue
            result.set(order.id, {
                orderNumber: order.orderNumber,
                name: order.shipToName ?? order.customerName ?? null,
                phone,
            })
        }
        return result
    }

    /**
     * Driver "Cash Received": collect every Pending Collection COD order in the
     * set (payment Paid → posted invoice PAID). By default the received cash
     * must cover the full payment amount. Pass `amountDue` after a POD partial
     * accept so the due (and stored payment amount) matches accepted qty.
     * Idempotent: already-collected orders return their state.
     */
    async collectCashOnDelivery(
        salesOrderIds: string[],
        amountReceived: number,
        opts: { amountDue?: number | null } = {},
    ): Promise<CodCollectionResult> {
        const orders = await this.loadCodOrders(salesOrderIds)
        const before = summarizeCodCollection(orders)
        if (!before) {
            throw new BadRequestException(
                'This stop has no Cash on Delivery order — nothing to collect',
            )
        }
        if (before.status === 'COLLECTED') {
            return { ...before, amountReceived: null, change: null, collectedOrderIds: [] }
        }
        if (before.status === 'NOT_COLLECTIBLE') {
            throw new BadRequestException(
                `Cash on Delivery cannot be collected (payment ${[
                    ...new Set(orders.map((o) => o.paymentStatus ?? 'missing')),
                ].join(', ')})`,
            )
        }
        if (before.amountDue == null) {
            throw new BadRequestException(
                'Amount due is missing for this Cash on Delivery order — contact dispatch',
            )
        }
        if (!Number.isFinite(amountReceived) || amountReceived < 0) {
            throw new BadRequestException('amountReceived must be a non-negative number')
        }
        const amountDue =
            opts.amountDue != null && Number.isFinite(opts.amountDue)
                ? opts.amountDue
                : before.amountDue
        if (amountDue < 0) {
            throw new BadRequestException('amountDue must be non-negative')
        }
        if (toCents(amountDue) > toCents(before.amountDue)) {
            throw new BadRequestException(
                `COD due (${amountDue.toFixed(2)}) cannot exceed the order payment ` +
                    `(${before.amountDue.toFixed(2)})`,
            )
        }
        const dueCents = toCents(amountDue)
        if (toCents(amountReceived) < dueCents) {
            throw new BadRequestException(
                `Cash received (${amountReceived.toFixed(2)}) is less than the amount due ` +
                    `(${amountDue.toFixed(2)})`,
            )
        }
        const pending = orders.filter((o) => o.paymentStatus === COD_PENDING_STATUS)
        const blocked = pending.find(
            (o) => o.orderStatus === 'CANCELLED' || o.orderStatus === 'COMPLETED',
        )
        if (blocked) {
            throw new ConflictException(
                `Cannot record payment for ${blocked.orderStatus.toLowerCase()} order ${blocked.orderNumber}`,
            )
        }

        const payments = await this.prisma.sdSalesOrderPayment.findMany({
            where: { salesOrderId: { in: pending.map((o) => o.salesOrderId) } },
            select: { id: true, salesOrderId: true, status: true, paidAt: true, amount: true },
        })
        const collectedOrderIds: string[] = []
        const reduced = toCents(amountDue) < toCents(before.amountDue)
        for (const payment of payments) {
            if (reduced && pending.length === 1) {
                // Single COD order at the stop: payment amount becomes the accepted due.
                await this.prisma.sdSalesOrderPayment.update({
                    where: { id: payment.id },
                    data: { amount: amountDue },
                })
            }
            if (await this.transitionPayment(payment.salesOrderId, payment, 'Paid')) {
                collectedOrderIds.push(payment.salesOrderId)
            }
        }

        const after = summarizeCodCollection(await this.loadCodOrders(salesOrderIds))!
        if (!collectedOrderIds.length) {
            // A concurrent request collected first — same state, no second receipt.
            return { ...after, amountReceived: null, change: null, collectedOrderIds }
        }
        return {
            ...after,
            amountDue,
            amountReceived,
            change: fromCents(toCents(amountReceived) - dueCents),
            collectedOrderIds,
        }
    }

    private async loadCodOrders(salesOrderIds: string[]): Promise<CodOrderState[]> {
        const ids = [...new Set(salesOrderIds)]
        if (!ids.length) return []
        const orders = await this.prisma.sdSalesOrder.findMany({
            where: { id: { in: ids }, paymentMethod: 'COD' },
            select: {
                id: true,
                orderNumber: true,
                status: true,
                currency: true,
                paymentStatus: true,
                payments: {
                    select: { status: true, amount: true, currency: true, paidAt: true },
                    take: 1,
                },
            },
            orderBy: { orderNumber: 'asc' },
        })
        return orders.map((order) => {
            const payment = order.payments[0]
            return {
                salesOrderId: order.id,
                orderNumber: order.orderNumber,
                orderStatus: order.status,
                paymentStatus: payment?.status ?? order.paymentStatus ?? null,
                amount: payment ? Number(payment.amount) : null,
                currency: payment?.currency ?? order.currency ?? SD_CATALOG_CURRENCY,
                paidAt: payment?.paidAt ?? null,
            }
        })
    }

    /**
     * Can the customer still cancel this order? Only before warehouse
     * processing: nobody may cancel once picking started, packing began,
     * a shipment/invoice exists, goods were issued, or it was delivered.
     */
    private async customerCancellationState(order: {
        id: string
        orderNumber: string
        channel: string
        status: string
        lines: Array<{ integrationStatus: string }>
    }): Promise<{ canCancel: boolean; reason: string | null }> {
        const blocked = (reason: string) => ({ canCancel: false, reason })
        if (order.channel !== 'ECOMMERCE') {
            return blocked(
                'Only online orders can be cancelled by the customer',
            )
        }
        if (order.status === 'CANCELLED')
            return blocked('Order is already cancelled')
        if (order.status === 'COMPLETED') {
            return blocked(
                'Order is already delivered — please request a return instead',
            )
        }
        if (
            order.lines.some((line) => line.integrationStatus === 'FULFILLED')
        ) {
            return blocked(
                'Order is already delivered — please request a return instead',
            )
        }
        if (order.status !== 'CONFIRMED') {
            return blocked('Order is not in a cancellable state')
        }

        const [goodsIssue, shipment, invoice, startedPick, packing] =
            await Promise.all([
                this.prisma.mmGoodsIssue.findFirst({
                    where: {
                        sourceDocumentType: 'SALES_ORDER',
                        sourceDocumentId: order.id,
                    },
                    select: { id: true },
                }),
                this.prisma.sdShipment.findFirst({
                    where: { salesOrderId: order.id },
                    select: { id: true },
                }),
                this.prisma.sdSalesInvoice.findFirst({
                    where: { salesOrderId: order.id },
                    select: { id: true },
                }),
                this.prisma.wmPickingTask.findFirst({
                    where: {
                        salesOrderId: order.id,
                        status: { notIn: ['OPEN', 'ASSIGNED'] },
                    },
                    select: { id: true },
                }),
                this.prisma.wmPackage.findFirst({
                    where: { orderNumber: order.orderNumber },
                    select: { id: true },
                }),
            ])
        if (goodsIssue) {
            return blocked(
                'Goods issue already posted — please request a return instead',
            )
        }
        if (shipment) return blocked('Order has been shipped')
        if (invoice) return blocked('Order has been dispatched')
        if (startedPick) return blocked('Picking has already started')
        if (packing) return blocked('Packing has already started')
        return { canCancel: true, reason: null }
    }

    /** Cancellation state for a page of orders (bulk, no N+1). */
    private async customerCancellationMap(
        orders: Array<{
            id: string
            orderNumber: string
            channel: string
            status: string
            lines: Array<{ integrationStatus: string }>
        }>,
    ): Promise<Map<string, { canCancel: boolean; reason: string | null }>> {
        const result = new Map<
            string,
            { canCancel: boolean; reason: string | null }
        >()
        if (!orders.length) return result
        const ids = orders.map((o) => o.id)
        const numbers = orders.map((o) => o.orderNumber)
        const [goodsIssues, shipments, invoices, startedPicks, packing] =
            await Promise.all([
                this.prisma.mmGoodsIssue.findMany({
                    where: {
                        sourceDocumentType: 'SALES_ORDER',
                        sourceDocumentId: { in: ids },
                    },
                    select: { sourceDocumentId: true },
                }),
                this.prisma.sdShipment.findMany({
                    where: { salesOrderId: { in: ids } },
                    select: { salesOrderId: true },
                }),
                this.prisma.sdSalesInvoice.findMany({
                    where: { salesOrderId: { in: ids } },
                    select: { salesOrderId: true },
                }),
                this.prisma.wmPickingTask.findMany({
                    where: {
                        salesOrderId: { in: ids },
                        status: { notIn: ['OPEN', 'ASSIGNED'] },
                    },
                    select: { salesOrderId: true },
                }),
                this.prisma.wmPackage.findMany({
                    where: { orderNumber: { in: numbers } },
                    select: { orderNumber: true },
                }),
            ])
        const issued = new Set(goodsIssues.map((g) => g.sourceDocumentId))
        const shipped = new Set(shipments.map((s) => s.salesOrderId))
        const invoiced = new Set(invoices.map((i) => i.salesOrderId))
        const pickingStarted = new Set(startedPicks.map((p) => p.salesOrderId))
        const packed = new Set(packing.map((p) => p.orderNumber))

        for (const order of orders) {
            const blocked = (reason: string) =>
                result.set(order.id, { canCancel: false, reason })
            if (order.channel !== 'ECOMMERCE') {
                blocked('Only online orders can be cancelled by the customer')
                continue
            }
            if (order.status === 'CANCELLED') {
                blocked('Order is already cancelled')
                continue
            }
            if (
                order.status === 'COMPLETED' ||
                order.lines.some(
                    (line) => line.integrationStatus === 'FULFILLED',
                ) ||
                issued.has(order.id)
            ) {
                blocked(
                    'Order is already delivered — please request a return instead',
                )
                continue
            }
            if (shipped.has(order.id)) {
                blocked('Order has been shipped')
                continue
            }
            if (invoiced.has(order.id)) {
                blocked('Order has been dispatched')
                continue
            }
            if (pickingStarted.has(order.id)) {
                blocked('Picking has already started')
                continue
            }
            if (packed.has(order.orderNumber)) {
                blocked('Packing has already started')
                continue
            }
            if (order.status !== 'CONFIRMED') {
                blocked('Order is not in a cancellable state')
                continue
            }
            result.set(order.id, { canCancel: true, reason: null })
        }
        return result
    }

    /**
     * Customer self-service cancellation of an online order before warehouse
     * processing. Releases the reservation through the standard SD→MM cancel
     * event (reserved quantity only — on-hand never changes), cancels open
     * picking tasks, and transitions the demo payment status. Idempotent:
     * an already-cancelled order returns success without releasing twice.
     */
    async cancelRetailOrderForCustomer(
        id: string,
        clientId: string | null,
        dto: CustomerCancelOrderDto,
    ) {
        if (!clientId) {
            throw new UnauthorizedException(
                'Please sign in to cancel your order',
            )
        }
        const order = await this.findOne(id)
        if (order.customerId !== clientId) {
            throw new UnauthorizedException(
                'You can only cancel your own orders',
            )
        }
        // Idempotent: already cancelled → success, nothing is released twice.
        if (order.status === 'CANCELLED') return order

        const gate = await this.customerCancellationState(order)
        if (!gate.canCancel) {
                throw new ConflictException(
                gate.reason ?? 'This order can no longer be cancelled',
            )
        }

        return this.cancelRetailOrderBeforeFulfillment(order, dto.reason)
    }

    /**
     * Shared cancellation command for customer and back-office flows. This is
     * the sole retail cancellation path: it releases the MM reservation by
     * event and only cancels warehouse work that has not started.
     */
    private async cancelRetailOrderBeforeFulfillment(
        order: {
            id: string
            status: string
            notes: string | null
            payments?: Array<{ id: string; status: string | null }>
        },
        reason?: string,
    ) {
        if (order.status === 'CANCELLED') return order

        const payment = order.payments?.[0]
        const demoPaid =
            payment !== undefined &&
            ['Paid', 'Authorized'].includes(payment.status ?? '')
        const nextPaymentStatus = payment
            ? demoPaid
                ? 'Refunded Demo'
                : 'Cancelled'
            : null

        // Optimistic lock: a concurrent cancel loses this update and simply
        // returns the already-cancelled order.
        const locked = await this.prisma.sdSalesOrder.updateMany({
            where: { id: order.id, status: { not: 'CANCELLED' } },
            data: {
                status: 'CANCELLED',
                ...(nextPaymentStatus
                    ? { paymentStatus: nextPaymentStatus }
                    : {}),
                ...(reason
                    ? {
                          notes: order.notes
                              ? `${order.notes}\nCancelled: ${reason}`
                              : `Cancelled: ${reason}`,
                      }
                    : {}),
            },
        })
        if (locked.count === 0) return this.findOne(order.id)

        await this.prisma.sdSalesOrderLine.updateMany({
            where: { salesOrderId: order.id },
            data: { integrationStatus: 'CANCELLED' },
        })
        if (payment && nextPaymentStatus) {
            await this.prisma.sdSalesOrderPayment.update({
                where: { id: payment.id },
                data: { status: nextPaymentStatus },
            })
        }

        // Cancel only tasks that were never started (the gate guarantees all
        // picks are OPEN/ASSIGNED when we get here).
        const picks = await this.prisma.wmPickingTask.findMany({
            where: {
                salesOrderId: order.id,
                status: { in: ['OPEN', 'ASSIGNED'] },
            },
            select: { id: true, warehouseTaskId: true },
        })
        if (picks.length) {
            await this.prisma.wmPickingTask.updateMany({
                where: { id: { in: picks.map((p) => p.id) } },
                data: { status: 'CANCELLED' },
            })
            const warehouseTaskIds = picks
                .map((p) => p.warehouseTaskId)
                .filter((x): x is string => Boolean(x))
            if (warehouseTaskIds.length) {
                await this.prisma.wmWarehouseTask.updateMany({
                    where: {
                        id: { in: warehouseTaskIds },
                        status: { in: ['PENDING', 'ASSIGNED', 'IN_PROGRESS'] },
                    },
                    data: { status: 'CANCELLED', cancelledAt: new Date() },
                })
            }
        }

        // Standard SD→MM cancellation: releases reserved quantity (available
        // stock rises again; on-hand is untouched) and cancels planning
        // demand. The consumer is idempotent per order.
        const updated = await this.findOne(order.id)
        await this.createOrderNotification(
            updated,
            'Order Cancelled',
            `Your order #${updated.orderNumber} has been cancelled.`,
        )
        if (this.mmPipeline.isMmLinked(updated)) {
            await this.sdEvents.emit(
                SD_EVENTS.SALES_ORDER_CANCELLED,
                this.mmPipeline.toEventPayload(updated),
            )
        }
        return updated
    }

    /** Final commercial close, permitted only after SCM delivery evidence. */
    private async completeDeliveredRetailOrder(order: {
        id: string
        orderNumber: string
        status: string
    }) {
        if (order.status !== 'DELIVERED') {
            throw new ConflictException(
                `${order.orderNumber} can be completed only after its shipment is delivered`,
            )
        }

        const completed = await this.prisma.sdSalesOrder.updateMany({
            where: { id: order.id, status: 'DELIVERED' },
            data: { status: 'COMPLETED' },
        })
        if (completed.count === 0) {
            throw new ConflictException(
                `${order.orderNumber} was changed by someone else; refresh and retry`,
            )
        }
        return this.findOne(order.id)
    }

    private dateRangeStart(
        range: ListSalesOrdersQueryDto['dateRange'],
    ): Date | null {
        if (!range || range === 'all') return null
        const start = new Date()
        start.setHours(0, 0, 0, 0)
        if (range === 'last7days') start.setDate(start.getDate() - 6)
        if (range === 'last30days') start.setDate(start.getDate() - 29)
        return start
    }

    /** Rewrite submitted line money fields from discount/pricing resolution. */
    private applyResolvedPricesToLines(
        lines: ReadonlyArray<CreateRetailSalesOrderLineDto>,
    ) {
        for (const line of lines) {
            const resolvedRaw = (line as any)?._resolvedUnitPrice
            const resolvedPrice = Number(resolvedRaw)
            if (!Number.isFinite(resolvedPrice) || resolvedPrice < 0) continue
            ;(line as any).unitPrice = resolvedPrice
            ;(line as any).lineTotal = new Decimal(resolvedPrice)
                .times(line.quantity)
                .toDecimalPlaces(2)
                .toNumber()
        }
    }

    /**
     * Resolve unit prices for each order line using Discount Management
     * (with legacy pricing-condition fallback), then stamp `_resolved*` fields.
     */
    /**
     * Shop checkout previews catalog prices. The server price (promo or
     * reseller, whichever is lower) replaces those totals. POS does not:
     * the terminal already quoted, and the tender must match that quote.
     */
    private adoptResolvedMerchandiseTotals(order: {
        channel: string
        lines: ReadonlyArray<{ lineTotal: number }>
        discountAmount: number
        shippingAmount: number
        subtotal: number
        totalAmount: number
    }) {
        if (order.channel === 'POS') return
        const subtotal = order.lines
            .reduce(
                (sum, line) => sum.plus(new Decimal(line.lineTotal ?? 0)),
                new Decimal(0),
            )
            .toDecimalPlaces(2)
        const total = subtotal
            .minus(order.discountAmount ?? 0)
            .plus(order.shippingAmount ?? 0)
            .toDecimalPlaces(2)
        order.subtotal = subtotal.toNumber()
        order.totalAmount = total.toNumber()
    }

    private async resolveAndSetUnitPrices(
        divisionId: string,
        lines: ReadonlyArray<CreateRetailSalesOrderLineDto>,
        channel: string,
        promoCode?: string | null,
        branchId?: string | null,
        pricing?: {
            customerId?: string | null
            companyId?: string | null
            headerDiscountAmount?: number | null
            actor?: { role: string } | null
        },
    ) {
        let companyId = pricing?.companyId?.trim() || null
        if (!companyId && branchId) {
            const branch = await this.prisma.branch.findUnique({
                where: { id: branchId },
                select: { companyId: true },
            })
            companyId = branch?.companyId ?? null
        }
        if (!companyId) {
            try {
                companyId = await this.mmPipeline.resolveCheckoutCompanyId()
            } catch {
                companyId = null
            }
        }

        if (companyId) {
            await this.discountResolution?.assertResellerHeaderDiscount?.({
                companyId,
                customerId: pricing?.customerId,
                discountAmount: pricing?.headerDiscountAmount,
                actor: pricing?.actor ?? null,
            })
        }

        for (const line of lines) {
            const product = await this.prisma.sdProduct.findFirst({
                where: { divisionId, sku: line.sku },
                select: { id: true, sku: true, price: true },
            })

            if (!product) {
                throw new BadRequestException(
                    `Line with sku ${line.sku} is not an active ${divisionId} product`,
                )
            }

            if (companyId) {
                const resolved = await this.discountResolution.resolveForProduct({
                    companyId,
                    branchId,
                    productId: product.id,
                    customerId: pricing?.customerId,
                    listUnitPrice: Number(product.price),
                })
                ;(line as any)._resolvedUnitPrice = Number(resolved.unitPrice)
                ;(line as any)._resolvedListUnitPrice = Number(
                    resolved.listUnitPrice,
                )
                ;(line as any)._resolvedDiscountPerUnit = Number(
                    resolved.discountPerUnit,
                )
                ;(line as any)._resolvedDiscountTemplateId =
                    resolved.discountTemplateId
                ;(line as any)._resolvedDiscountCode = resolved.discountCode
                ;(line as any)._resolvedDiscountName = resolved.discountName
                ;(line as any)._resolvedDiscountType = resolved.discountType
                ;(line as any)._resolvedDiscountValue = resolved.discountValue
                    ? Number(resolved.discountValue)
                    : null
                continue
            }

            // Fallback: legacy pricing conditions when company scope is unavailable.
            const customerType =
                channel === 'POS' || channel === 'WEBSITE' ? 'RETAIL' : 'RETAIL'
            const resolved = await this.pricingResolution.resolveUnitPrice({
                productId: product.id,
                sku: line.sku,
                variantId: line.variantId ?? undefined,
                quantity: line.quantity,
                customerType,
                promoCode,
            })
            ;(line as any)._resolvedUnitPrice = resolved.unitPrice
            ;(line as any)._resolvedListUnitPrice = resolved.baseUnitPrice
            ;(line as any)._resolvedDiscountPerUnit = resolved.discountPerUnit
            ;(line as any)._resolvedDiscountTemplateId = null
            ;(line as any)._resolvedDiscountCode =
                resolved.appliedConditionCode
            ;(line as any)._resolvedDiscountName = null
            ;(line as any)._resolvedDiscountType = null
            ;(line as any)._resolvedDiscountValue = resolved.appliedValue
        }
    }

    /** Each line must be an active SdProduct of `divisionId`, at its resolved price. */
    private async verifyCatalogPrices(
        divisionId: string,
        lines: ReadonlyArray<
            CreateRetailSalesOrderLineDto & { lineNumber?: number }
        >,
    ) {
        const pricePromises = lines.map(async (line, idx) => {
            const lineNumber = line.lineNumber ?? idx + 1

            // Use resolved price from pricing conditions; falls back to catalog base if no conditions.
            // Treat missing/NaN as "not resolved" — `NaN <= 0` is false in JS and used to
            // incorrectly enter the conditions branch (showing "resolved price is NaN").
            const resolvedRaw = (line as any)?._resolvedUnitPrice
            const resolvedPrice = Number(resolvedRaw)

            if (!Number.isFinite(resolvedPrice) || resolvedPrice <= 0) {
                // No usable resolved price; verify against catalog base price
                const prices = await this.products.activePriceMap(
                    divisionId,
                    lines.map((l) => l.sku),
                )
                const price = prices.get(line.sku)
                if (!price) {
                    throw new BadRequestException(
                        `Line ${lineNumber}: ${line.sku} is not an active ${divisionId} product`,
                    )
                }
                if (!new Decimal(line.unitPrice).toDecimalPlaces(2).eq(price)) {
                    throw new BadRequestException(
                        `Line ${lineNumber}: price for ${line.sku} changed to ${price.toFixed(
                            2,
                        )}, refresh and try again`,
                    )
                }
            } else {
                // Conditions applied (or resolver returned base); verify submitted unitPrice
                if (!new Decimal(line.unitPrice).toDecimalPlaces(2).eq(resolvedPrice)) {
                    throw new BadRequestException(
                        `Line ${lineNumber}: price for ${line.sku} is ${line.unitPrice.toFixed(
                            2,
                        )} but resolved price (with conditions) is ${resolvedPrice.toFixed(
                            2,
                        )}. Please verify the line price reflects active pricing conditions.`,
                    )
                }
            }
        })

        await Promise.all(pricePromises)
    }

    private verifyRetailTotals(
        dto: Pick<
            RetailOrderInput,
            | 'channel'
            | 'lines'
            | 'subtotal'
            | 'discountAmount'
            | 'shippingAmount'
            | 'totalAmount'
            | 'paymentReceived'
            | 'taxAmount'
            | 'allowPartialPayment'
            | 'chargeSale'
            | 'deferCompletion'
        >,
        /** STAFF_VERIFIED: the fee was set and checked by staff (reseller packages), not the storefront. */
        freight: 'STOREFRONT' | 'STAFF_VERIFIED' = 'STOREFRONT',
    ) {
        const money = (value: number | Decimal) =>
            new Decimal(value).toDecimalPlaces(2)
        const mismatch = (label: string, expected: Decimal, got: number) => {
            if (!money(got).eq(expected)) {
                throw new BadRequestException(
                    `${label} mismatch: expected ${expected.toFixed(2)}, received ${money(got).toFixed(2)}`,
                )
            }
        }

        let subtotal = new Decimal(0)
        dto.lines.forEach((line, idx) => {
            const expected = money(
                new Decimal(line.unitPrice).times(line.quantity),
            )
            mismatch(`Line ${idx + 1} total`, expected, line.lineTotal)
            subtotal = subtotal.plus(expected)
        })
        mismatch('Subtotal', subtotal, dto.subtotal)

        const discountAmount = money(dto.discountAmount)
        if (discountAmount.gt(subtotal)) {
            throw new BadRequestException('Discount cannot exceed subtotal')
        }
        const shippingAmount = money(dto.shippingAmount)
        // Tax is a POS concept: the amount the customer pays on top of the
        // catalogue price (VAT-exclusive lines). VAT-inclusive lines already
        // carry their tax inside the price.
        const taxAmount =
            dto.channel === 'POS' ? money(dto.taxAmount ?? 0) : new Decimal(0)
        const totalAmount = subtotal
            .minus(discountAmount)
            .plus(shippingAmount)
            .plus(taxAmount)
        mismatch('Total', totalAmount, dto.totalAmount)

        if (dto.channel === 'POS') {
            if (!shippingAmount.isZero()) {
                throw new BadRequestException(
                    'POS orders cannot carry shipping',
                )
            }
            if (dto.paymentReceived === undefined) {
                throw new BadRequestException(
                    'POS orders require paymentReceived',
                )
            }
            const paymentReceived = money(dto.paymentReceived)
            if (dto.chargeSale) {
                // Charge sale: nothing is collected at the register. It must be
                // a staged checkout so the POS checkout service books the
                // receivable; a directly completed order would be unpaid with
                // no receivable behind it.
                if (dto.deferCompletion !== true) {
                    throw new BadRequestException(
                        'A charge sale must go through the POS checkout.',
                    )
                }
                if (!paymentReceived.isZero()) {
                    throw new BadRequestException(
                        'A charge sale takes no payment at the register.',
                    )
                }
                return {
                    subtotal,
                    discountAmount,
                    shippingAmount,
                    taxAmount,
                    totalAmount,
                    paymentReceived,
                    changeAmount: new Decimal(0),
                }
            }
            // Down payment / partial payment: tenders cover only the initial
            // amount; the rest is an outstanding receivable. Full-payment POS
            // sales still require paymentReceived >= totalAmount.
            if (
                paymentReceived.lt(totalAmount) &&
                !dto.allowPartialPayment
            ) {
                throw new BadRequestException(
                    `Insufficient payment: received ${paymentReceived.toFixed(2)}, due ${totalAmount.toFixed(2)}`,
                )
            }
            if (
                dto.allowPartialPayment &&
                paymentReceived.gt(totalAmount)
            ) {
                throw new BadRequestException(
                    'A partial POS payment cannot exceed the order total.',
                )
            }
            // A deferred POS checkout may contain only pending payment
            // evidence. It is still a valid recognized sale, but no cash may
            // be reported as received until the tender is verified.
            if (
                dto.allowPartialPayment &&
                paymentReceived.lte(0) &&
                dto.deferCompletion !== true
            ) {
                throw new BadRequestException(
                    'A partial POS payment must record a positive amount unless it is a deferred checkout.',
                )
            }
            return {
                subtotal,
                discountAmount,
                shippingAmount,
                taxAmount,
                totalAmount,
                paymentReceived,
                // Partial payment never produces change from this total check;
                // cash change is recorded on the individual tender rows.
                changeAmount: paymentReceived.gt(totalAmount)
                    ? paymentReceived.minus(totalAmount)
                    : new Decimal(0),
            }
        }

        // E-commerce freight is server-authoritative: one flat rate per selling
        // division. The storefront cannot pick its own delivery fee.
        if (freight === 'STAFF_VERIFIED') {
            if (shippingAmount.lt(0)) {
                throw new BadRequestException('Shipping cannot be negative')
            }
        } else {
            const divisionCount = new Set(
                dto.lines.map((l) => l.divisionId).filter(Boolean),
            ).size
            const expectedShipping = money(
                new Decimal(ECOMMERCE_FREIGHT_PHP).times(
                    Math.max(1, divisionCount),
                ),
            )
            mismatch('Shipping', expectedShipping, dto.shippingAmount)
        }

        if (dto.paymentReceived !== undefined) {
            throw new BadRequestException(
                'E-commerce orders do not accept paymentReceived',
            )
        }
        return {
            subtotal,
            discountAmount,
            shippingAmount,
            taxAmount: new Decimal(0),
            totalAmount,
            paymentReceived: null,
            changeAmount: null,
        }
    }

    private async requireSignedInClient(
        channel: RetailOrderInput['channel'],
        divisionIds: readonly string[],
        customerId: string,
        sessionClientId: string | null,
    ) {
        if (
            channel !== 'ECOMMERCE' ||
            !divisionIds.some((id) => SIGNED_IN_ECOMMERCE_DIVISIONS.has(id))
        ) {
            return null
        }
        if (!sessionClientId || sessionClientId !== customerId) {
            throw new UnauthorizedException(
                'Please sign in to your account before placing an order.',
            )
        }
        try {
            return await this.retailClients.getProfile(customerId)
        } catch (error) {
            if (error instanceof NotFoundException) {
                throw new BadRequestException(
                    'Please sign in to your account before placing an order.',
                )
            }
            throw error
        }
    }

    private uniqueViolationTarget(error: unknown): string[] | null {
        if (
            error instanceof Prisma.PrismaClientKnownRequestError &&
            error.code === 'P2002'
        ) {
            const target = error.meta?.target
            return Array.isArray(target) ? target.map(String) : [String(target)]
        }
        return null
    }

    async findOne(id: string, companyId?: string) {
        const row = await this.prisma.sdSalesOrder.findUnique({
            where: { id },
            include: {
                ...this.includes,
                payments: { orderBy: { createdAt: 'asc' } },
            },
        })
        if (!row) throw new NotFoundException('Sales order not found')
        // The detail endpoint is company-scoped: refuse orders of another company.
        if (companyId && row.companyId && row.companyId !== companyId) {
            throw new NotFoundException('Sales order not found')
        }
        return row
    }

    /**
     * Read-only FICO linkage for an SD/POS sales order.
     *
     * Journals are resolved from:
     * - `fico_journal_entries.sourceDocumentId` = order id (`SALES_ORDER` / SD revenue)
     * - idempotency / posting keys `pos-revenue:<orderId>`
     * - POS collection journals (`sourceDocumentId` = collection id)
     * - MM goods-issue accounting events / journals when GI.sourceDocumentId = order id
     */
    async findAccounting(id: string, companyId?: string) {
        const order = await this.findOne(id, companyId)

        const collections = await this.prisma.sdPosCollection.findMany({
            where: { salesOrderId: order.id },
            select: { id: true, collectionNumber: true },
        })
        const collectionIds = collections.map((row) => row.id)

        const goodsIssues = await this.prisma.mmGoodsIssue.findMany({
            where: {
                sourceDocumentType: 'SALES_ORDER',
                sourceDocumentId: order.id,
            },
            select: { id: true, documentNumber: true },
            orderBy: { createdAt: 'asc' },
        })
        const goodsIssueIds = goodsIssues.map((row) => row.id)
        const goodsIssueNumberById = new Map(
            goodsIssues.map((row) => [row.id, row.documentNumber]),
        )

        const documentIds = [order.id, ...collectionIds]
        const revenueKeyPrefix = `pos-revenue:${order.id}`

        const [directJournals, giJournals, events, giEvents] = await Promise.all([
            this.prisma.ficoJournalEntry.findMany({
                where: {
                    OR: [
                        {
                            sourceDocumentId: { in: documentIds },
                            // Exclude accidental MM stock-ops journals if a GI
                            // id somehow matched (defensive — GI ids are omitted).
                            NOT: { sourceModule: 'STOCK_OPS' },
                        },
                        {
                            idempotencyKey: { startsWith: revenueKeyPrefix },
                        },
                        { sourcePostingKey: { startsWith: revenueKeyPrefix } },
                        ...collectionIds.map((collectionId) => ({
                            idempotencyKey: `pos-collection:${collectionId}`,
                        })),
                        ...collectionIds.map((collectionId) => ({
                            sourcePostingKey: `pos-collection:${collectionId}`,
                        })),
                    ],
                },
                include: {
                    lines: {
                        orderBy: { lineNumber: 'asc' },
                        include: {
                            glAccount: {
                                select: {
                                    id: true,
                                    accountCode: true,
                                    accountName: true,
                                },
                            },
                        },
                    },
                },
                orderBy: [{ postingDate: 'asc' }, { createdAt: 'asc' }],
            }),
            goodsIssueIds.length
                ? this.prisma.ficoJournalEntry.findMany({
                      where: { sourceDocumentId: { in: goodsIssueIds } },
                      include: {
                          lines: {
                              orderBy: { lineNumber: 'asc' },
                              include: {
                                  glAccount: {
                                      select: {
                                          id: true,
                                          accountCode: true,
                                          accountName: true,
                                      },
                                  },
                              },
                          },
                      },
                      orderBy: [{ postingDate: 'asc' }, { createdAt: 'asc' }],
                  })
                : Promise.resolve([]),
            this.prisma.mmAccountingEvent.findMany({
                where: {
                    OR: [
                        {
                            documentId: { in: documentIds },
                            NOT: { sourceModule: 'STOCK_OPS' },
                        },
                        {
                            idempotencyKey: { startsWith: revenueKeyPrefix },
                        },
                    ],
                },
                orderBy: { createdAt: 'asc' },
                select: {
                    id: true,
                    eventType: true,
                    sourceModule: true,
                    documentType: true,
                    documentId: true,
                    status: true,
                    lastError: true,
                    journalEntryId: true,
                    createdAt: true,
                    consumedAt: true,
                },
            }),
            goodsIssueIds.length
                ? this.prisma.mmAccountingEvent.findMany({
                      where: {
                          documentId: { in: goodsIssueIds },
                          eventType: 'GoodsIssuePosted',
                      },
                      orderBy: { createdAt: 'asc' },
                      select: {
                          id: true,
                          eventType: true,
                          sourceModule: true,
                          documentType: true,
                          documentId: true,
                          status: true,
                          lastError: true,
                          journalEntryId: true,
                          createdAt: true,
                          consumedAt: true,
                      },
                  })
                : Promise.resolve([]),
        ])

        // Journals referenced only via SD accounting events (not MM GI).
        const missingJournalIds = events
            .map((event) => event.journalEntryId)
            .filter(
                (journalId): journalId is string =>
                    Boolean(journalId) &&
                    !directJournals.some((journal) => journal.id === journalId),
            )

        const eventJournals =
            missingJournalIds.length > 0
                ? await this.prisma.ficoJournalEntry.findMany({
                      where: {
                          id: { in: missingJournalIds },
                          NOT: { sourceModule: 'STOCK_OPS' },
                      },
                      include: {
                          lines: {
                              orderBy: { lineNumber: 'asc' },
                              include: {
                                  glAccount: {
                                      select: {
                                          id: true,
                                          accountCode: true,
                                          accountName: true,
                                      },
                                  },
                              },
                          },
                      },
                  })
                : []

        const mapJournalRow = (journal: (typeof directJournals)[number]) => {
            const giId =
                journal.documentType === 'MM_GI' &&
                journal.sourceDocumentId &&
                goodsIssueNumberById.has(journal.sourceDocumentId)
                    ? journal.sourceDocumentId
                    : null
            const accountingScope =
                journal.documentType === 'MM_GI' ||
                journal.sourceModule === 'STOCK_OPS'
                    ? ('INVENTORY' as const)
                    : journal.documentType === 'SD_REVENUE' ||
                        journal.idempotencyKey?.startsWith('pos-revenue:')
                      ? ('REVENUE' as const)
                      : journal.idempotencyKey?.startsWith('pos-collection:')
                        ? ('COLLECTION' as const)
                        : ('OTHER' as const)
            return {
                id: journal.id,
                documentNumber: journal.documentNumber,
                status: journal.status,
                documentType: journal.documentType,
                documentTypeCode: journal.documentType ?? null,
                documentTypeName: null,
                postingDate: journal.postingDate,
                currencyCode: journal.currencyCode,
                sourceModule: journal.sourceModule,
                sourceDocumentType: journal.sourceDocumentType,
                sourceDocumentId: journal.sourceDocumentId,
                mmAccountingEventId: journal.mmAccountingEventId,
                headerText: journal.description,
                accountingScope,
                goodsIssueId: giId,
                goodsIssueNumber: giId
                    ? (goodsIssueNumberById.get(giId) ?? null)
                    : null,
                lines: journal.lines.map((line) => ({
                    lineNumber: line.lineNumber,
                    glAccountId: line.glAccountId,
                    accountCode: line.glAccount?.accountCode ?? null,
                    accountName: line.glAccount?.accountName ?? null,
                    debit: Number(line.debitAmount),
                    credit: Number(line.creditAmount),
                    description: line.description,
                })),
            }
        }

        const journalsById = new Map(
            [...directJournals, ...eventJournals, ...giJournals].map(
                (journal) => [journal.id, journal],
            ),
        )

        const journals = Array.from(journalsById.values())
            .map(mapJournalRow)
            .sort((left, right) => {
                const statusRank = (status: string) =>
                    status === 'POSTED' ? 0 : status === 'REVERSED' ? 1 : 2
                const scopeRank = (scope: string) =>
                    scope === 'REVENUE' ? 0 : scope === 'INVENTORY' ? 1 : 2
                const statusDelta =
                    statusRank(left.status) - statusRank(right.status)
                if (statusDelta !== 0) return statusDelta
                const scopeDelta =
                    scopeRank(left.accountingScope) -
                    scopeRank(right.accountingScope)
                if (scopeDelta !== 0) return scopeDelta
                return (
                    new Date(right.postingDate).getTime() -
                    new Date(left.postingDate).getTime()
                )
            })

        const allEvents = [...events, ...giEvents]

        return {
            salesOrderId: order.id,
            orderNumber: order.orderNumber,
            journals,
            events: allEvents.map((event) => ({
                id: event.id,
                eventType: event.eventType,
                sourceModule: event.sourceModule,
                documentType: event.documentType,
                documentId: event.documentId,
                status: event.status,
                lastError: event.lastError,
                journalEntryId: event.journalEntryId,
                createdAt: event.createdAt,
                consumedAt: event.consumedAt,
            })),
        }
    }

    private async assertCreditForOrder(
        order: Awaited<ReturnType<SalesOrderService['findOne']>>,
    ) {
        if (!order.customerId || !order.companyId || !this.arCreditCheck) return
        if (order.paymentStatus === 'Paid') return
        const customer = await this.prisma.sdCustomer.findUnique({
            where: { id: order.customerId },
            select: { customerAccountType: true },
        })
        if (customer?.customerAccountType !== 'CREDIT') return
        await this.arCreditCheck.assertWithinCreditLimit({
            companyId: order.companyId,
            customerId: order.customerId,
            additionalExposure: order.totalAmount?.toString() ?? '0',
            context: `Sales order ${order.orderNumber} confirmation`,
        })

    }

    async confirm(id: string) {
        const order = await this.findOne(id)
        if (order.status === 'CANCELLED') {
            throw new BadRequestException(
                'Cannot confirm a cancelled sales order',
            )
        }
        if (order.status === 'CONFIRMED') {
            // Self-heal: orders recorded CONFIRMED before MM enrichment (e.g.
            // e-commerce checkout created before pipeline wiring) get one more
            // pass. Pending, failed, or unverified checkout payments remain
            // confirmed commercially but cannot release warehouse work.
            if (this.paymentBlocksFulfillment(order)) return order
            await this.mmPipeline.enrichOrderForMmIntegration(id)
            const integrated = await this.findOne(id)
            await this.emitFulfillmentIfEligible(integrated)
            return integrated
        }
        if (order.status !== 'DRAFT') {
            throw new BadRequestException(
                `Cannot confirm order in status ${order.status}`,
            )
        }

        await this.mmPipeline.enrichOrderForMmIntegration(id)
        const enriched = await this.findOne(id)
        if (!this.mmPipeline.isMmLinked(enriched)) {
            throw new BadRequestException(
                'Sales order must reference a company, warehouse and MM materials before confirmation',
            )
        }

        await this.assertCreditForOrder(enriched)

        const updated = await this.prisma.sdSalesOrder.update({
            where: { id },
            data: { status: 'CONFIRMED', approvedAt: new Date() },
            include: this.includes,
        })

        await this.createOrderNotification(
            updated,
            'Order Approved',
            `Your order #${updated.orderNumber} has been approved and is preparing for delivery.`,
        )

        await this.emitFulfillmentIfEligible(updated)
        return updated
    }

    /**
     * Authoritatively creates or repairs stock reservation and warehouse picking
     * for a sales order. Idempotently creates only missing lines/tasks without
     * duplicating existing active reservations or picking tasks.
     */
    async createReservationAndPickingForSalesOrder(
        salesOrderId: string,
        options?: { throwOnIneligible?: boolean },
    ) {
        const enriched =
            await this.mmPipeline.enrichOrderForMmIntegration(salesOrderId)
        if (!enriched) throw new NotFoundException('Sales order not found')
        if (
            enriched.status === 'CANCELLED' ||
            enriched.status === 'COMPLETED'
        ) {
            throw new ConflictException(
                `Cannot start fulfillment for a ${enriched.status?.toLowerCase() ?? 'closed'} order`,
            )
        }
        if (!this.isFulfillmentEligible(enriched)) {
            if (options?.throwOnIneligible) {
                throw new BadRequestException(
                    `Payment is not eligible for fulfillment (current status: ${enriched.paymentStatus ?? 'Unknown'}).`,
                )
            }
            return {
                success: false,
                created: false,
                orderId: salesOrderId,
                reason: `Payment is not eligible for fulfillment (current status: ${enriched.paymentStatus ?? 'Unknown'}).`,
                pickingTasks: [],
            }
        }

        // Pre-fulfillment validation (Part 3 & Test 11):
        if (!enriched.companyId) {
            throw new BadRequestException(
                'No company is configured for this sales order.',
            )
        }
        if (!enriched.warehouseId) {
            throw new BadRequestException(
                'No fulfillment warehouse configured.',
            )
        }
        const missingMaterial = enriched.lines.find((line) => !line.materialId)
        if (missingMaterial) {
            throw new BadRequestException(
                `Missing MM material link for sales order line ${missingMaterial.lineNumber}.`,
            )
        }

        // Idempotency: check existing active picking tasks
        const existingTasks = this.prisma.wmPickingTask
            ? await this.prisma.wmPickingTask.findMany({
                  where: {
                      salesOrderId,
                      status: { not: 'CANCELLED' },
                  },
                  orderBy: { createdAt: 'asc' },
              })
            : []
        const missingPickingLines = (
            tasks: Array<{
                salesOrderLineId: string | null
                requiredQty: Decimal
            }>,
        ) =>
            enriched.lines.filter((line) => {
                const required = new Decimal(line.baseQuantity ?? line.quantity)
                const tasked = tasks
                    .filter((task) => task.salesOrderLineId === line.id)
                    .reduce(
                        (total, task) => total.plus(task.requiredQty),
                        new Decimal(0),
                    )
                return !tasked.eq(required)
            })

        const initiallyMissing = missingPickingLines(existingTasks)

        if (initiallyMissing.length === 0 && existingTasks.length > 0) {
            return {
                success: true,
                created: false,
                orderId: salesOrderId,
                pickingTasks: existingTasks,
                pickingTask: existingTasks[0],
            }
        }

        // A stable key makes concurrent/retried repair requests the same MM
        // command. Failed consumers remain retryable, while a duplicate
        // checkout cannot create another reservation/allocation/task set.
        const repairKey = `fulfillment-repair:${salesOrderId}:${initiallyMissing
            .map(
                (line) =>
                    `${line.id}:${new Decimal(
                        line.baseQuantity ?? line.quantity,
                    ).toString()}`,
            )
            .sort()
            .join('|')}`
        await this.emitFulfillmentRepair(enriched, repairKey)

        const resultingTasks = this.prisma.wmPickingTask
            ? await this.prisma.wmPickingTask.findMany({
                  where: {
                      salesOrderId,
                      status: { not: 'CANCELLED' },
                  },
                  orderBy: { createdAt: 'asc' },
              })
            : []

        const stillMissing = missingPickingLines(resultingTasks)
        if (resultingTasks.length === 0 || stillMissing.length > 0) {
            const lineNumbers = stillMissing
                .map((line) => line.lineNumber)
                .join(', ')
            throw new BadRequestException(
                resultingTasks.length === 0
                    ? 'Fulfillment did not create a picking task. Verify reservation, allocation, and pickable-bin stock.'
                    : `Fulfillment did not create the full picking quantity for sales order line(s) ${lineNumbers}.`,
            )
        }

        return {
            success: true,
            created: resultingTasks.length > existingTasks.length,
            orderId: salesOrderId,
            pickingTasks: resultingTasks,
            pickingTask: resultingTasks[0] ?? null,
        }
    }

    /** Alias for createReservationAndPickingForSalesOrder */
    async ensureReservationAndPickingForSalesOrder(salesOrderId: string) {
        return this.createReservationAndPickingForSalesOrder(salesOrderId)
    }

    /**
     * Customer Return approve (REPLACEMENT): open a new $0 outbound sales order
     * for the returned materials, confirm it, and start MM reservation/picking.
     * Idempotent on `SdReturnRequest.replacementSalesOrderId` (caller stores the link).
     */
    async createReplacementForReturnRequest(input: {
        returnRequestId: string
        companyId: string
        createdBy?: string
    }) {
        const request = await this.prisma.sdReturnRequest.findFirst({
            where: { id: input.returnRequestId, companyId: input.companyId },
            include: {
                lines: true,
                salesOrder: {
                    select: {
                        id: true,
                        orderNumber: true,
                        companyId: true,
                        warehouseId: true,
                        customerId: true,
                        customerName: true,
                        customerEmail: true,
                        shipToName: true,
                        shipToPhone: true,
                        shipToAddressLine1: true,
                        shipToCity: true,
                        shipToRegion: true,
                        shipToPostalCode: true,
                        shipToCountry: true,
                        branchId: true,
                        divisionId: true,
                        currency: true,
                    },
                },
            },
        })
        if (!request) {
            throw new NotFoundException('Return request not found in company scope')
        }
        if (request.replacementSalesOrderId) {
            return this.findOne(request.replacementSalesOrderId)
        }
        const original = request.salesOrder
        if (!original?.companyId || !original.warehouseId) {
            throw new BadRequestException(
                'Original order needs company and warehouse before a replacement can ship',
            )
        }
        const lines = request.lines.filter(
            (l) =>
                l.materialId &&
                l.disposition !== 'REFUND_ONLY' &&
                new Decimal(l.quantity.toString()).gt(0),
        )
        if (!lines.length) {
            throw new BadRequestException(
                'No replaceable lines on this return (need materials that are not refund-only)',
            )
        }

        const idempotencyKey = `replacement:${request.id}`
        const existing = await this.prisma.sdSalesOrder.findUnique({
            where: { idempotencyKey },
            select: { id: true },
        })
        if (existing) return this.completeReplacement(existing.id)

        const orderNumber = await this.nextOrderNumber()
        let createdId: string
        try {
            const created = await this.prisma.sdSalesOrder.create({
                data: {
                    orderNumber,
                    companyId: original.companyId,
                    warehouseId: original.warehouseId,
                    customerId: original.customerId,
                    customerName: original.customerName,
                    customerEmail: original.customerEmail,
                    shipToName: original.shipToName,
                    shipToPhone: original.shipToPhone,
                    shipToAddressLine1: original.shipToAddressLine1,
                    shipToCity: original.shipToCity,
                    shipToRegion: original.shipToRegion,
                    shipToPostalCode: original.shipToPostalCode,
                    shipToCountry: original.shipToCountry,
                    branchId: original.branchId,
                    divisionId: original.divisionId,
                    channel: 'STANDARD',
                    source: 'ERP',
                    correlationId: randomUUID(),
                    idempotencyKey,
                    createdBy: input.createdBy ?? null,
                    status: 'DRAFT',
                    currency: original.currency ?? SD_CATALOG_CURRENCY,
                    paymentMethod: 'STORE_CREDIT',
                    paymentStatus: 'Paid',
                    subtotal: 0,
                    discountAmount: 0,
                    shippingAmount: 0,
                    totalAmount: 0,
                    notes: `Replacement for return ${request.requestNumber} (original ${original.orderNumber})`,
                    lines: {
                        create: lines.map((line, idx) => ({
                            lineNumber: idx + 1,
                            materialId: line.materialId!,
                            quantity: line.quantity,
                            unitPrice: 0,
                            lineTotal: 0,
                            description: `Replacement — ${request.requestNumber}`,
                        })),
                    },
                    payments: {
                        create: {
                            companyId: original.companyId,
                            customerId: original.customerId,
                            paymentMethod: 'STORE_CREDIT',
                            amount: 0,
                            currency: original.currency ?? SD_CATALOG_CURRENCY,
                            status: 'Paid',
                            paidAt: new Date(),
                            isDemo: true,
                        },
                    },
                },
                select: { id: true },
            })
            createdId = created.id
        } catch (error) {
            // A concurrent approval created it first; that caller confirms and starts picking.
            if (!this.uniqueViolationTarget(error)?.includes('idempotencyKey')) throw error
            const winner = await this.prisma.sdSalesOrder.findUniqueOrThrow({
                where: { idempotencyKey },
                select: { id: true },
            })
            return this.findOne(winner.id)
        }
        return this.completeReplacement(createdId)
    }

    /**
     * Confirms a replacement order and starts MM reservation / picking. Both steps are idempotent,
     * so an approval retried after a failed start (e.g. no pickable stock yet) finishes the order
     * instead of reporting it as started.
     */
    private async completeReplacement(id: string) {
        const order = await this.prisma.sdSalesOrder.findUniqueOrThrow({
            where: { id },
            select: { status: true },
        })
        if (order.status === 'DRAFT') await this.confirm(id)
        await this.createReservationAndPickingForSalesOrder(id, {
            throwOnIneligible: true,
        })
        return this.findOne(id)
    }

    /**
     * Idempotently repair the SD-to-MM handoff for an eligible order.
     */
    async createMissingFulfillment(id: string) {
        return this.createReservationAndPickingForSalesOrder(id, {
            throwOnIneligible: true,
        })
    }

    /**
     * Re-emits the SD → MM confirmation contract for repair. An MM failure
     * (insufficient pickable stock, missing storage bin, unmapped warehouse)
     * must reach the caller with its real reason.
     */
    private async emitFulfillmentRepair(
        enriched: NonNullable<
            Awaited<
                ReturnType<SdMmPipelineService['enrichOrderForMmIntegration']>
            >
        >,
        repairKey: string,
    ) {
        try {
            await this.mmPipeline.emitSalesOrderConfirmedIntegration(enriched, {
                fulfillmentRepairKey: repairKey,
            })
        } catch (error) {
            const reason =
                error instanceof Error ? error.message : 'unknown error'
            throw new BadRequestException(
                `Fulfillment could not start: ${reason} ` +
                    'Verify the material has pickable stock in a storage bin (complete putaway or bin transfer) ' +
                    'and that a fulfillment warehouse is configured.',
            )
        }
    }

    async cancel(id: string) {
        const order = await this.findOne(id)
        if (order.status === 'CANCELLED') return order

        const updated = await this.prisma.sdSalesOrder.update({
            where: { id },
            data: { status: 'CANCELLED' },
            include: this.includes,
        })

        await this.createOrderNotification(
            updated,
            'Order Cancelled',
            `Your order #${updated.orderNumber} has been cancelled.`,
        )

        if (this.mmPipeline.isMmLinked(updated)) {
            await this.sdEvents.emit(
                SD_EVENTS.SALES_ORDER_CANCELLED,
                this.mmPipeline.toEventPayload(updated),
            )
        }
        return updated
    }

    async changeQuantity(
        orderId: string,
        lineId: string,
        dto: ChangeSalesOrderLineQtyDto,
    ) {
        const order = await this.findOne(orderId)
        if (order.status === 'CANCELLED') {
            throw new BadRequestException(
                'Cannot change quantity on cancelled order',
            )
        }
        const line = order.lines.find((l) => l.id === lineId)
        if (!line) throw new NotFoundException('Sales order line not found')

        const newQty = new Decimal(dto.quantity)
        if (newQty.lt(line.issuedQuantity)) {
            throw new BadRequestException(
                'New quantity cannot be less than already issued quantity',
            )
        }

        const previousQuantity = line.quantity.toString()
        await this.prisma.sdSalesOrderLine.update({
            where: { id: lineId },
            data: { quantity: newQty },
        })

        const refreshed = await this.findOne(orderId)
        if (!this.mmPipeline.isMmLinked(refreshed)) return refreshed
        await this.sdEvents.emit(SD_EVENTS.SALES_DEMAND_CHANGED, {
            ...this.mmPipeline.toEventPayload(refreshed),
            changedLines: [
                {
                    lineId,
                    demandReferenceLineId: lineId,
                    previousQuantity,
                    newQuantity: newQty.toString(),
                },
            ],
        })
        return refreshed
    }

    async applyReservationCreated(args: {
        salesOrderId: string
        reservationHeaderId: string
        lines: Array<{
            lineId: string
            reservedQuantity: string
            integrationStatus: string
        }>
    }) {
        for (const line of args.lines) {
            await this.prisma.sdSalesOrderLine.update({
                where: { id: line.lineId },
                data: {
                    reservationHeaderId: args.reservationHeaderId,
                    reservedQuantity: new Decimal(line.reservedQuantity),
                    integrationStatus: line.integrationStatus,
                },
            })
        }
    }

    async applyReservationReleased(salesOrderId: string, reason?: string) {
        const order = await this.findOne(salesOrderId)
        for (const line of order.lines) {
            const status = order.status === 'CANCELLED' ? 'CANCELLED' : 'OPEN'
            await this.prisma.sdSalesOrderLine.update({
                where: { id: line.id },
                data: {
                    reservedQuantity: new Decimal(0),
                    reservationHeaderId: null,
                    integrationStatus: status,
                },
            })
        }
        return { salesOrderId, reason: reason ?? 'RELEASED' }
    }

    async applyPartialRelease(args: {
        salesOrderId: string
        lineId: string
        newReservedQuantity: string
    }) {
        await this.prisma.sdSalesOrderLine.update({
            where: { id: args.lineId },
            data: {
                reservedQuantity: new Decimal(args.newReservedQuantity),
                integrationStatus: 'RESERVED',
            },
        })
    }

    async applyGoodsIssuePosted(args: {
        salesOrderId: string
        lines: Array<{ lineId: string; issuedQuantity: string }>
    }) {
        for (const line of args.lines) {
            const existing = await this.prisma.sdSalesOrderLine.findUnique({
                where: { id: line.lineId },
            })
            if (!existing) continue
            const issued = new Decimal(existing.issuedQuantity).plus(
                line.issuedQuantity,
            )
            const fulfilled = issued.gte(existing.quantity)
            await this.prisma.sdSalesOrderLine.update({
                where: { id: line.lineId },
                data: {
                    issuedQuantity: issued,
                    integrationStatus: fulfilled ? 'FULFILLED' : 'RESERVED',
                },
            })
        }
    }

    /**
     * `attempt > 0` adds a random suffix after an orderNumber collision. Pass the
     * transaction client so orders created earlier in it are counted. The base
     * number is `max numeric suffix + 1`, so deleting orders never reuses a
     * number and count-based collisions (e.g. `SO-000004-DA6F`) do not happen.
     */
    private async nextOrderNumber(
        prefix = 'SO',
        attempt = 0,
        client: Prisma.TransactionClient = this.prisma,
    ) {
        const rows = await client.sdSalesOrder.findMany({
            where: { orderNumber: { startsWith: `${prefix}-` } },
            select: { orderNumber: true },
        })
        const pattern = new RegExp(`^${prefix}-(\\d{6})$`)
        let max = 0
        for (const row of rows) {
            const match = pattern.exec(row.orderNumber)
            if (match) max = Math.max(max, Number(match[1]))
        }
        const number = `${prefix}-${String(max + 1).padStart(6, '0')}`
        return attempt === 0
            ? number
            : `${number}-${randomUUID().slice(0, 4).toUpperCase()}`
    }

    private async createOrderNotification(
        order: {
            orderNumber: string
            customerId?: string | null
            createdBy?: string | null
            customerEmail?: string | null
        },
        title: string,
        message: string,
    ) {
        try {
            if (order.customerId) {
                const shopper = await this.prisma.retailClient.findUnique({
                    where: { id: order.customerId },
                    select: { id: true },
                })
                if (shopper) {
                    await this.prisma.notification.create({
                        data: {
                            retailClientId: shopper.id,
                            title,
                            message,
                            target: order.orderNumber,
                            description: message,
                            location: '/shop/orders',
                            locationLabel: 'My orders',
                            status: 'UNREAD',
                            isRead: false,
                            readed: false,
                        },
                    })
                    return
                }
            }

            let userId: string | null = null
            if (order.customerId) {
                const userById = await this.prisma.user.findUnique({
                    where: { id: order.customerId },
                    select: { id: true },
                })
                if (userById) userId = userById.id
            }
            if (!userId && order.customerEmail) {
                const userByEmail = await this.prisma.user.findUnique({
                    where: { email: order.customerEmail },
                    select: { id: true },
                })
                if (userByEmail) userId = userByEmail.id
            }
            if (!userId && order.createdBy) {
                const userByCreated = await this.prisma.user.findUnique({
                    where: { id: order.createdBy },
                    select: { id: true },
                })
                if (userByCreated) userId = userByCreated.id
            }

            if (this.prisma.notification) {
                await this.prisma.notification.create({
                    data: {
                        userId,
                        title,
                        message,
                        target: order.customerId || order.orderNumber,
                        description: message,
                        status: 'UNREAD',
                        isRead: false,
                        readed: false,
                    },
                })
            }
        } catch (err) {
            // Notification creation is best-effort and non-blocking for order state changes
        }
    }
}

