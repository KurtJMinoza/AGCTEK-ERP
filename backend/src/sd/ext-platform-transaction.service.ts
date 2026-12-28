import {
    BadRequestException,
    ConflictException,
    Injectable,
    Logger,
    NotFoundException,
    Optional,
} from '@nestjs/common'
import { Prisma, ShipmentStatus } from '@prisma/client'
import { OnEvent } from '@nestjs/event-emitter'
import { randomUUID } from 'crypto'
import { PrismaService } from '../prisma/prisma.service'
import {
    FicoTaxCalculationService,
    type TaxCalculationInput,
} from '../fico/fico-tax-calculation.service'
import {
    type CompleteExtPlatformOrderDto,
    type ConfirmExtPlatformOrderDto,
    type CreateExtPlatformTransactionDto,
    type DeliverExtPlatformOrderDto,
    type ExtPlatformDispatchLogisticsDto,
    type ReadyForDispatchExtPlatformOrderDto,
    type RecordExtPlatformPickDto,
    type ShipExtPlatformOrderDto,
    type StartExtPlatformPackingDto,
    type StartExtPlatformPickingDto,
    type UpdateExtPlatformTransactionDto,
    type UpdateExtPlatformTransactionStatusDto,
    type ListExtPlatformTransactionsQueryDto,
    type ExtPlatformTransactionLineDto,
    type CreateSalesSourceDto,
    type UpdateSalesSourceDto,
    type PreviewExtPlatformTransactionDto,
    type ReconcileExtPlatformShipmentsDto,
    type VerifyExtPlatformPackingDto,
} from './dto/ext-platform-transaction.dto'
import { ReservationEngineService } from '../mm/inventory/reservation-allocation/reservation-engine.service'
import { AllocationEngineService } from '../mm/inventory/reservation-allocation/allocation-engine.service'
import {
    resolveCurrentTaxRate,
    taxDateOnly,
    taxTodayUtc,
    type TaxCodeLike,
} from '../mm/materials/material-tax'
import { MaterialResolutionService } from './material-resolution.service'
import { ProductService } from './product.service'
import { CommercialAvailabilityService } from './commercial-availability.service'
import { GoodsIssueService } from '../mm/stock-ops/goods-issue.service'
import { PickingService } from '../mm/warehouse/picking/picking.service'
import { PackingService } from '../mm/warehouse/packing/packing.service'
import { ShipmentsService } from '../scm/shipments/shipments.service'
import type { PackageShipmentSourceContext } from '../scm/shipments/shipments.service'
import {
    COURIER_EVENTS,
    type CourierStatusChangedEvent,
} from '../scm/couriers/courier-events'
import { ConsignmentsService } from '../scm/couriers/consignments.service'
import { SD_MM_ERROR, SdMmIntegrationException } from './sd-integration.errors'
import { formatTrackingNumber } from '../mm/common/tracking-number.format'
import { ensureMaterialBatch } from '../mm/batches/line-tracking.util'
import { parseCalendarDateString } from '../mm/common/calendar-date.util'
import { resolveSellableProductExpiry } from './sd-product-expiry.util'
import { FicoSdAccountingBridgeService } from '../fico/fico-sd-accounting-bridge.service'
import { SdSaleTaxResolutionService } from './sd-sale-tax-resolution.service'
import { extPlatformAccountingStatus, extPlatformFeeRecognitionStatus } from './ext-platform-accounting-status'
import type { AuthRequestUser } from '../auth/auth.decorator'
import { FicoAccountingEventsService } from '../fico/fico-accounting-events.service'
import { ExternalPlatformPricingService } from './external-platform-pricing.service'
import { PermissionsService } from '../permissions/permissions.service'
import { resolveSdActors } from './sd-user-actor.util'
import {
    ExternalPlatformConfigurationService,
    type ResolvedExternalPlatformFees,
} from './external-platform-configuration.service'

const Decimal = Prisma.Decimal

type CatalogLink = {
    productId: string
    variantId: string | null
    productSku: string
    productName: string
    variantName: string | null
    materialId: string
    /** Effective catalog SRP at entry time (variant price, else product price). */
    originalSrp?: Prisma.Decimal | null
    /** Barcode of the sold variant (else the product's default variant), if it has one. */
    variantBarcode: string | null
    productCategory?: string | null
}
type LinkSuccess = { lineNumber: number; link: CatalogLink }
type LinkFailure = { lineNumber: number; error: string }
type LinkResult = LinkSuccess | LinkFailure
type StockRow = {
    productId: string
    variantId: string | null
    materialId: string | null
    availableQuantity: number
    state: string
    primaryBatchNumber: string | null
    primaryLotNumber: string | null
    primaryProductExpiry: string | null
    /** Variant barcode, else the material's primary MM barcode. */
    barcode: string | null
}

type ExtStockScope = {
    companyId?: string
    branchId?: string | null
    warehouseId?: string | null
}
/** MM goods-issue source type for approved company-owned external platform sales. */
const EXT_GI_SOURCE = 'EXT_PLATFORM_SALE'
/** SD fulfillment ladder; the picking and packing steps mirror MM warehouse execution. */
const FULFILLMENT_LADDER = [
    'DRAFT',
    'CONFIRMED',
    'PICKING',
    'PICKED',
    'PACKING',
    'PACKED',
    'SHIPPED',
    'DELIVERED',
    'COMPLETED',
]
/** MM package statuses that mean Warehouse Management finished packing. */
const MM_PACKED_PACKAGE_STATUSES = [
    'VERIFIED',
    'SEALED',
    'READY_FOR_DISPATCH',
    'DISPATCHED',
]
/** Max items per storefront availability batch call. */
const STOCK_BATCH_SIZE = 200
type MmFulfillmentTx = {
    id: string
    companyId: string
    status: string
    warehouseId: string | null
    reservationHeaderId?: string | null
    pickingTaskIds?: string[]
    packageId?: string | null
    shipmentId?: string | null
    trackingNumber?: string | null
    customerName?: string | null
    lines: Array<{
        id: string
        materialId: string
        quantity: Prisma.Decimal
        pickedQuantity?: Prisma.Decimal | number | null
        packedQuantity?: Prisma.Decimal | number | null
        warehouseId?: string | null
        storageBinId?: string | null
        batchId?: string | null
        reservationLineId?: string | null
        pickingTaskId?: string | null
    }>
}

type CatalogLine = Omit<
    ExtPlatformTransactionLineDto,
    'variantId' | 'unitPrice' | 'manualOverrideReason'
> &
    CatalogLink & {
        lineNumber: number
        unitPrice?: number | Prisma.Decimal
        configuredPlatformPrice?: Prisma.Decimal | null
        pricingRuleId?: string | null
        pricingTemplateId?: string | null
        pricingTemplateVersion?: number | null
        pricingTemplateName?: string | null
        pricingSource?: string
        manualOverrideReason?: string | null
    }

type LineAmounts = {
    lineSubtotal: Prisma.Decimal
    discount: Prisma.Decimal
    taxAmount: Prisma.Decimal
    grossAmount: Prisma.Decimal
}

function headerTotals(lines: LineAmounts[]) {
    const sum = (pick: (l: LineAmounts) => Prisma.Decimal) =>
        lines.reduce((s, l) => s.plus(pick(l)), new Decimal(0))
    return {
        subtotal: sum((l) => l.lineSubtotal),
        discountTotal: sum((l) => l.discount),
        taxTotal: sum((l) => l.taxAmount),
        grandTotal: sum((l) => l.grossAmount),
    }
}

const TX_INCLUDE = {
    salesSource: true,
    shop: true,
    company: { select: { id: true, code: true, name: true } },
    branch: { select: { id: true, code: true, name: true } },
    customer: { select: { id: true, companyName: true, customerNumber: true } },
    lines: {
        include: {
            material: {
                select: {
                    id: true,
                    materialCode: true,
                    materialName: true,
                    sku: true,
                    baseUomId: true,
                },
            },
            uom: { select: { id: true, code: true, name: true } },
        },
        orderBy: { lineNumber: 'asc' as const },
    },
    feeSnapshots: { orderBy: { createdAt: 'asc' as const } },
    ficoArDocument: { select: { openItem: { select: { status: true, originalAmount: true, openAmount: true } } } },
} satisfies Prisma.SdExtPlatformTransactionInclude

const financialSettlementStatusFor = (tx: {
    salesSource?: { code?: string | null } | null
    paymentMethod?: string | null
    settlementStatus?: string | null
    ficoArDocument?: { openItem?: { status: string; originalAmount: Prisma.Decimal; openAmount: Prisma.Decimal } | null } | null
}) => {
    const sourceCode = tx.salesSource?.code?.trim().toUpperCase()
    const paymentMethod = tx.paymentMethod?.trim().toUpperCase()
    const required = sourceCode !== 'POS' && (
        Boolean(tx.ficoArDocument) || ['PLATFORM_PAYOUT', 'COD'].includes(paymentMethod ?? '')
    )
    if (!required) return 'NOT_REQUIRED'
    if (tx.settlementStatus === 'PARTIAL' || tx.settlementStatus === 'PARTIALLY_SETTLED') return 'PARTIALLY_SETTLED'
    return tx.settlementStatus ?? 'PENDING'
}

const arClearingStatusFor = (ar: { openItem?: { status: string; originalAmount: Prisma.Decimal; openAmount: Prisma.Decimal } | null } | null | undefined) => {
    if (!ar) return 'NOT_REQUIRED'
    if (!ar.openItem) return 'OPEN'
    if (ar.openItem.openAmount.lte(0.01) || ar.openItem.status === 'CLEARED') return 'CLEARED'
    if (ar.openItem.originalAmount.minus(ar.openItem.openAmount).gt(0) || ['PARTIAL', 'PARTIALLY_CLEARED'].includes(ar.openItem.status)) return 'PARTIALLY_CLEARED'
    return 'OPEN'
}

/**
 * Manages manually-entered external platform sales transactions.
 *
 * Each line resolves tax from the MM Material Master + FICO tax engine.
 * No marketplace APIs are involved — this is pure back-office data entry.
 */
@Injectable()
export class ExtPlatformTransactionService {
    private readonly logger = new Logger(ExtPlatformTransactionService.name)

    constructor(
        private readonly prisma: PrismaService,
        private readonly taxCalc: FicoTaxCalculationService,
        private readonly materialResolution: MaterialResolutionService,
        private readonly products: ProductService,
        private readonly availability: CommercialAvailabilityService,
        private readonly goodsIssue: GoodsIssueService,
        private readonly sdAccounting: FicoSdAccountingBridgeService,
        private readonly saleTax: SdSaleTaxResolutionService,
        @Optional() private readonly reservations?: ReservationEngineService,
        @Optional() private readonly allocations?: AllocationEngineService,
        @Optional() private readonly picking?: PickingService,
        @Optional() private readonly packing?: PackingService,
        @Optional() private readonly shipments?: ShipmentsService,
        @Optional() private readonly consignments?: ConsignmentsService,
        @Optional()
        private readonly accountingEvents?: FicoAccountingEventsService,
        @Optional()
        private readonly externalPlatformPricing?: ExternalPlatformPricingService,
        @Optional() private readonly permissions?: PermissionsService,
        @Optional()
        private readonly externalPlatformConfiguration?: ExternalPlatformConfigurationService,
    ) {}

    // ─── Sales Sources ───────────────────────────────────────────

    async listSalesSources() {
        return this.prisma.sdSalesSource.findMany({
            // POS is a separate order-entry flow and must not be offered as
            // an external-platform channel.
            where: { code: { not: 'POS' } },
            orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        })
    }

    private assertExternalPlatformSource(source: { code: string }) {
        if (source.code.trim().toUpperCase() === 'POS') {
            throw new BadRequestException(
                'POS is reserved for the Point of Sale flow and cannot be used for external-platform sales.',
            )
        }
    }

    async createSalesSource(dto: CreateSalesSourceDto, userId?: string) {
        const code = dto.code.toUpperCase().replace(/\s+/g, '_')
        const existing = await this.prisma.sdSalesSource.findUnique({
            where: { code },
        })
        if (existing) {
            throw new ConflictException(
                `Sales source with code "${code}" already exists.`,
            )
        }
        return this.prisma.sdSalesSource.create({
            data: {
                code,
                name: dto.name,
                description: dto.description,
                badgeColor: dto.badgeColor,
                revenueRecognitionPolicy:
                    dto.revenueRecognitionPolicy ?? 'ON_DELIVERY',
                paymentEntitlementPolicy:
                    dto.paymentEntitlementPolicy ?? 'UNCONDITIONAL_AT_REVENUE',
                createdBy: userId,
            },
        })
    }

    async updateSalesSource(id: string, dto: UpdateSalesSourceDto) {
        const source = await this.prisma.sdSalesSource.findUnique({
            where: { id },
        })
        if (!source) throw new NotFoundException('Sales source not found.')
        return this.prisma.sdSalesSource.update({
            where: { id },
            data: {
                name: dto.name,
                description: dto.description,
                badgeColor: dto.badgeColor,
                isActive: dto.isActive,
                sortOrder: dto.sortOrder,
                saleTaxPolicy: dto.saleTaxPolicy,
                revenueRecognitionPolicy: dto.revenueRecognitionPolicy,
                paymentEntitlementPolicy: dto.paymentEntitlementPolicy,
            },
        })
    }

    async deleteSalesSource(id: string) {
        const source = await this.prisma.sdSalesSource.findUnique({
            where: { id },
        })
        if (!source) throw new NotFoundException('Sales source not found.')
        if (source.origin === 'SYSTEM') {
            throw new BadRequestException(
                'System sales sources cannot be deleted.',
            )
        }
        const txCount = await this.prisma.sdExtPlatformTransaction.count({
            where: { salesSourceId: id },
        })
        if (txCount > 0) {
            throw new ConflictException(
                'Cannot delete a sales source that has transactions. Deactivate it instead.',
            )
        }
        return this.prisma.sdSalesSource.delete({ where: { id } })
    }

    // ─── Transactions ────────────────────────────────────────────

    async list(query: ListExtPlatformTransactionsQueryDto) {
        const limit = Math.min(query.limit ?? 100, 500)
        const offset = query.offset ?? 0
        const where: Prisma.SdExtPlatformTransactionWhereInput = {}

        if (query.companyId) where.companyId = query.companyId
        if (query.salesSourceId) where.salesSourceId = query.salesSourceId
        if (query.branchId) where.branchId = query.branchId
        if (query.status) where.status = query.status
        if (query.fulfillmentStatus)
            where.fulfillmentStatus = query.fulfillmentStatus

        if (query.from || query.to) {
            where.transactionDate = {}
            if (query.from) where.transactionDate.gte = new Date(query.from)
            if (query.to) where.transactionDate.lte = new Date(query.to)
        }
        if (query.search) {
            where.OR = [
                {
                    transactionNumber: {
                        contains: query.search,
                        mode: 'insensitive',
                    },
                },
                {
                    externalOrderRef: {
                        contains: query.search,
                        mode: 'insensitive',
                    },
                },
                {
                    customerName: {
                        contains: query.search,
                        mode: 'insensitive',
                    },
                },
            ]
        }

        const [data, total] = await Promise.all([
            this.prisma.sdExtPlatformTransaction.findMany({
                where,
                include: TX_INCLUDE,
                orderBy: { createdAt: 'desc' },
                take: limit,
                skip: offset,
            }),
            this.prisma.sdExtPlatformTransaction.count({ where }),
        ])

        const ids = data.map((tx) => tx.id)
        const [issues, accounting] = await Promise.all([
            this.goodsIssuesFor(ids),
            this.accountingStatusesFor(ids),
        ])
        return {
            data: data.map((tx) => ({
                ...tx,
                paymentStatus: tx.paymentStatus === 'UNPAID' ? 'UNKNOWN' : tx.paymentStatus,
                accountingStatus: accounting.get(tx.id) ?? tx.accountingStatus,
                accountingPostingStatus: accounting.get(tx.id) ?? tx.accountingStatus,
                financialSettlementStatus: financialSettlementStatusFor(tx),
                settlementStatus: financialSettlementStatusFor(tx),
                buyerPaymentStatus: tx.paymentStatus === 'UNPAID' ? 'UNKNOWN' : tx.paymentStatus,
                marketplaceFeeRecognitionStatus: extPlatformFeeRecognitionStatus(tx.feeSnapshots ?? []),
                arClearingStatus: arClearingStatusFor(tx.ficoArDocument),
                goodsIssues: issues.get(tx.id) ?? [],
            })),
            total,
            limit,
            offset,
        }
    }

    async findById(id: string) {
        let tx = await this.prisma.sdExtPlatformTransaction.findUnique({
            where: { id },
            include: TX_INCLUDE,
        })
        if (!tx) throw new NotFoundException('Transaction not found.')
        // Warehouse Management executes picking and packing; mirror its
        // progress so SD and MM never show a different stage for the same order.
        if (await this.pullWarehouseProgress(tx)) {
            const refreshed =
                await this.prisma.sdExtPlatformTransaction.findUnique({
                    where: { id },
                    include: TX_INCLUDE,
                })
            if (refreshed) tx = refreshed
        }
        const [
            issues,
            statusHistory,
            pickingTasks,
            warehousePackage,
            accounting,
        ] = await Promise.all([
            this.goodsIssuesFor([tx.id]),
            this.prisma.sdExtPlatformStatusHistory?.findMany
                ? this.prisma.sdExtPlatformStatusHistory.findMany({
                      where: { transactionId: tx.id },
                      orderBy: { createdAt: 'asc' },
                  })
                : Promise.resolve([]),
            tx.pickingTaskIds?.length && this.prisma.wmPickingTask?.findMany
                ? this.prisma.wmPickingTask.findMany({
                      where: { id: { in: tx.pickingTaskIds } },
                      select: {
                          id: true,
                          taskNumber: true,
                          status: true,
                          requiredQty: true,
                          pickedQty: true,
                          warehouse: { select: { code: true, name: true } },
                          sourceBin: { select: { code: true } },
                      },
                  })
                : Promise.resolve([]),
            tx.packageId && this.prisma.wmPackage?.findUnique
                ? this.prisma.wmPackage.findUnique({
                      where: { id: tx.packageId },
                      select: {
                          id: true,
                          packageNumber: true,
                          status: true,
                          packingListNumber: true,
                          fulfillmentMethod: true,
                          carrier: true,
                          trackingNumber: true,
                          shippingLabelRef: true,
                          labelsAppliedAt: true,
                          weight: true,
                          length: true,
                          width: true,
                          height: true,
                          shipToName: true,
                          shipToAddress: true,
                          warehouse: {
                              select: { code: true, name: true },
                          },
                          shipment: {
                              select: {
                                  id: true,
                                  reference: true,
                                  status: true,
                                  goodsIssueId: true,
                                  destAddress: true,
                                  deliveredAt: true,
                                  courierConsignment: {
                                      select: {
                                          id: true,
                                          status: true,
                                          trackingNumber: true,
                                          labelUrl: true,
                                          podUrl: true,
                                          bookedAt: true,
                                          pickedUpAt: true,
                                          deliveredAt: true,
                                          externalBookingId: true,
                                          carrier: { select: { name: true } },
                                          events: {
                                              orderBy: { occurredAt: 'asc' },
                                              select: {
                                                  id: true,
                                                  status: true,
                                                  occurredAt: true,
                                                  source: true,
                                                  rawStatus: true,
                                                  note: true,
                                              },
                                          },
                                      },
                                  },
                              },
                          },
                      },
                  })
                : Promise.resolve(null),
            this.accountingStatusesFor([tx.id]),
        ])
        return {
            ...tx,
            paymentStatus: tx.paymentStatus === 'UNPAID' ? 'UNKNOWN' : tx.paymentStatus,
            accountingStatus: accounting.get(tx.id) ?? tx.accountingStatus,
            accountingPostingStatus: accounting.get(tx.id) ?? tx.accountingStatus,
            financialSettlementStatus: financialSettlementStatusFor(tx),
            settlementStatus: financialSettlementStatusFor(tx),
            buyerPaymentStatus: tx.paymentStatus === 'UNPAID' ? 'UNKNOWN' : tx.paymentStatus,
            marketplaceFeeRecognitionStatus: extPlatformFeeRecognitionStatus(tx.feeSnapshots ?? []),
            arClearingStatus: arClearingStatusFor(tx.ficoArDocument),
            goodsIssues: issues.get(tx.id) ?? [],
            statusHistory: await this.withReadableHistoryActors(statusHistory),
            mmFulfillment: { pickingTasks, package: warehousePackage },
        }
    }

    async getStatusHistory(id: string) {
        const existing = await this.prisma.sdExtPlatformTransaction.findUnique({
            where: { id },
            select: { id: true },
        })
        if (!existing) throw new NotFoundException('Transaction not found.')
        if (!this.prisma.sdExtPlatformStatusHistory?.findMany) return []
        const history = await this.prisma.sdExtPlatformStatusHistory.findMany({
            where: { transactionId: id },
            orderBy: { createdAt: 'asc' },
        })
        return this.withReadableHistoryActors(history)
    }

    private async withReadableHistoryActors<T extends { actorId?: string | null; actorName?: string | null }>(history: T[]): Promise<T[]> {
        const actorRefs = history.map((entry) => entry.actorName || entry.actorId)
        if (!this.prisma.user?.findUnique || !actorRefs.some(Boolean)) return history
        const actors = await resolveSdActors(this.prisma, actorRefs)
        return history.map((entry) => {
            const ref = entry.actorName || entry.actorId
            const actorName = ref ? actors.get(ref)?.fullName ?? ref : 'System'
            return { ...entry, actorName }
        })
    }

    async create(
        dto: CreateExtPlatformTransactionDto,
        user?: AuthRequestUser | string,
    ) {
        // Validate sales source exists
        const source = await this.prisma.sdSalesSource.findUnique({
            where: { id: dto.salesSourceId },
        })
        if (!source) {
            throw new BadRequestException('Sales source not found.')
        }
        if (!source.isActive) {
            throw new BadRequestException('Sales source is not active.')
        }
        this.assertExternalPlatformSource(source)

        // Validate company
        const company = await this.prisma.company.findUnique({
            where: { id: dto.companyId },
        })
        if (!company) {
            throw new BadRequestException('Company not found.')
        }

        await this.assertUniqueRef(
            dto.salesSourceId,
            dto.companyId,
            dto.shopId,
            dto.externalOrderRef,
        )

        const lines = await this.resolveLines(
            dto.lines,
            dto.companyId,
            dto.transactionDate,
            dto.isCompanyInventory ?? true,
            dto.salesSourceId,
            dto.shopId,
            user,
            {
                branchId: dto.branchId,
                warehouseId: dto.warehouseId,
            },
        )
        const { subtotal, discountTotal, taxTotal, grandTotal } =
            headerTotals(lines)

        const txNumber = await this.nextTransactionNumber()
        const feeResolution = await this.resolveTransactionFees(
            dto.salesSourceId,
            dto.shopId,
            dto.transactionDate,
            lines,
            dto.platformFees,
            dto.companyId,
        )

        const tx = await this.prisma.sdExtPlatformTransaction.create({
            data: {
                transactionNumber: txNumber,
                salesSourceId: dto.salesSourceId,
                shopId: dto.shopId || null,
                externalPlatformName: dto.externalPlatformName?.trim() || null,
                externalOrderRef: dto.externalOrderRef?.trim() || null,
                transactionDate: new Date(dto.transactionDate),
                companyId: dto.companyId,
                branchId: dto.branchId || null,
                warehouseId: dto.warehouseId || null,
                customerId: dto.customerId || null,
                customerName: dto.customerName?.trim() || null,
                currency: dto.currency || 'PHP',
                status: 'DRAFT',
                fulfillmentStatus: 'UNFULFILLED',
                paymentStatus: 'UNKNOWN',
                paymentEntitlementPolicy:
                    source.paymentEntitlementPolicy ??
                    'UNCONDITIONAL_AT_REVENUE',
                accountingStatus: 'NOT_POSTED',
                subtotal,
                discountTotal,
                taxTotal,
                grandTotal,
                paymentMethod: dto.paymentMethod || null,
                settlementReference: dto.settlementReference?.trim() || null,
                platformFees: feeResolution.amount,
                platformFeesSource: feeResolution.source,
                remarks: dto.remarks?.trim() || null,
                isCompanyInventory: dto.isCompanyInventory ?? true,
                createdBy:
                    (typeof user === 'string' ? user : user?.id) ||
                    dto.createdBy ||
                    null,
                // eslint-disable-next-line @typescript-eslint/no-explicit-any -- resolveLines returns plain objects that match the Prisma create shape
                lines: { create: lines as any },
                feeSnapshots: {
                    create: feeResolution.breakdown.map((fee) =>
                        this.feeSnapshotCreate(fee),
                    ),
                },
            },
            include: TX_INCLUDE,
        })

        return tx
    }

    async update(
        id: string,
        dto: UpdateExtPlatformTransactionDto,
        user?: AuthRequestUser | string,
    ) {
        const existing = await this.prisma.sdExtPlatformTransaction.findUnique({
            where: { id },
            include: { lines: true },
        })
        if (!existing) throw new NotFoundException('Transaction not found.')
        if (existing.status !== 'DRAFT') {
            throw new BadRequestException(
                'Only DRAFT transactions can be edited.',
            )
        }

        if (dto.salesSourceId !== undefined) {
            const source = await this.prisma.sdSalesSource.findUnique({
                where: { id: dto.salesSourceId },
                select: { code: true },
            })
            if (!source)
                throw new BadRequestException('Sales source not found.')
            this.assertExternalPlatformSource(source)
        }

        if (
            dto.externalOrderRef !== undefined ||
            dto.salesSourceId !== undefined ||
            dto.shopId !== undefined
        ) {
            await this.assertUniqueRef(
                dto.salesSourceId ?? existing.salesSourceId,
                existing.companyId,
                dto.shopId === undefined ? existing.shopId : dto.shopId,
                dto.externalOrderRef ?? existing.externalOrderRef,
                id,
            )
        }

        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- resolveLines output fed to Prisma create
        let linesData: any[] | undefined
        let totals: ReturnType<typeof headerTotals> | undefined

        if (dto.lines) {
            const txDate =
                dto.transactionDate ||
                existing.transactionDate.toISOString().slice(0, 10)
            const lines = await this.resolveLines(
                dto.lines,
                existing.companyId,
                txDate,
                dto.isCompanyInventory ?? existing.isCompanyInventory,
                dto.salesSourceId ?? existing.salesSourceId,
                dto.shopId ?? existing.shopId ?? undefined,
                user,
                {
                    branchId: dto.branchId ?? existing.branchId,
                    warehouseId: dto.warehouseId ?? existing.warehouseId,
                },
            )
            linesData = lines
            totals = headerTotals(lines)
        }

        const feeResolution =
            dto.lines || dto.platformFees !== undefined
                ? await this.resolveTransactionFees(
                      dto.salesSourceId ?? existing.salesSourceId,
                      dto.shopId ?? existing.shopId ?? undefined,
                      dto.transactionDate ||
                          existing.transactionDate.toISOString().slice(0, 10),
                      linesData ?? existing.lines,
                      dto.platformFees,
                      existing.companyId,
                  )
                : null

        return this.prisma.sdExtPlatformTransaction.update({
            where: { id },
            data: {
                salesSourceId: dto.salesSourceId,
                shopId: dto.shopId,
                externalPlatformName: dto.externalPlatformName?.trim(),
                externalOrderRef:
                    dto.externalOrderRef === undefined
                        ? undefined
                        : dto.externalOrderRef.trim() || null,
                transactionDate: dto.transactionDate
                    ? new Date(dto.transactionDate)
                    : undefined,
                branchId: dto.branchId,
                warehouseId: dto.warehouseId,
                customerId: dto.customerId,
                customerName: dto.customerName?.trim(),
                paymentMethod: dto.paymentMethod,
                settlementReference: dto.settlementReference?.trim(),
                platformFees: feeResolution?.amount ?? dto.platformFees,
                platformFeesSource: feeResolution?.source,
                remarks: dto.remarks?.trim(),
                isCompanyInventory: dto.isCompanyInventory,
                ...(totals ?? {}),
                ...(linesData
                    ? {
                          lines: {
                              deleteMany: {},
                              create: linesData,
                          },
                      }
                    : {}),
                ...(feeResolution
                    ? {
                          feeSnapshots: {
                              deleteMany: {},
                              create: feeResolution.breakdown.map((fee) =>
                                  this.feeSnapshotCreate(fee),
                              ),
                          },
                      }
                    : {}),
            },
            include: TX_INCLUDE,
        })
    }

    async updateStatus(
        id: string,
        dto: UpdateExtPlatformTransactionStatusDto,
        userId?: string,
    ) {
        const actor = userId || dto.updatedBy || undefined
        switch (dto.status) {
            case 'CONFIRMED':
                return this.confirmOrder(id, {}, actor)
            case 'PICKING':
                return this.startPicking(id, {}, actor)
            case 'PACKING':
                return this.startPacking(id, {}, actor)
            case 'SHIPPED':
                return this.shipOrder(id, {}, actor)
            case 'DELIVERED':
                return this.deliverOrder(id, {}, actor)
            case 'COMPLETED':
                return this.completeOrder(id, {}, actor)
            case 'PICKED':
                throw new BadRequestException(
                    'Use the record-pick action to record picked quantities before marking PICKED.',
                )
            case 'PACKED':
                throw new BadRequestException(
                    'Use the verify-packing action to verify packed quantities before marking PACKED.',
                )
            case 'APPROVED':
                throw new BadRequestException(
                    'Direct approval is retired. Follow the fulfillment workflow: Confirmed → Picking → Picked → Packing → Packed → Shipped → Delivered → Completed.',
                )
            default:
                throw new BadRequestException(
                    `Unsupported status transition: ${dto.status}`,
                )
        }
    }

    /**
     * Step 1: DRAFT → CONFIRMED.
     * Refreshes tax, validates stock, and reserves available inventory in MM.
     * Does NOT deduct physical stock or recognize revenue/AR.
     */
    async confirmOrder(
        id: string,
        dto: ConfirmExtPlatformOrderDto = {},
        userId?: string,
    ) {
        const existing = await this.prisma.sdExtPlatformTransaction.findUnique({
            where: { id },
            include: { lines: { orderBy: { lineNumber: 'asc' } } },
        })
        if (!existing) throw new NotFoundException('Transaction not found.')
        if (existing.status === 'CONFIRMED') return this.findById(id)
        if (existing.status !== 'DRAFT') {
            throw new BadRequestException(
                `Cannot confirm order from ${existing.status}. Only DRAFT orders can be confirmed.`,
            )
        }

        const actor = userId || null
        const warehouseId = existing.isCompanyInventory
            ? await this.resolveWarehouseId(
                  existing.companyId,
                  dto.warehouseId ?? existing.warehouseId,
                  existing.branchId,
              )
            : (dto.warehouseId ?? existing.warehouseId ?? null)

        const claimed = await this.prisma.sdExtPlatformTransaction.updateMany({
            where: { id, status: 'DRAFT' },
            data: {
                status: 'CONFIRMED',
                fulfillmentStatus: existing.isCompanyInventory
                    ? 'RESERVED'
                    : 'UNFULFILLED',
                warehouseId,
                confirmedBy: actor,
                confirmedAt: new Date(),
            },
        })
        if (claimed.count === 0) {
            throw new ConflictException(
                'This transaction was just changed by someone else. Refresh and try again.',
            )
        }

        try {
            await this.refreshTransactionLinesTaxFromMaterial(existing.id)
            await this.assertTaxConfiguredForApproval(existing.id)
            await this.refreshTransactionFeeSnapshots(existing.id)

            if (existing.isCompanyInventory) {
                // Tax refresh deletes and recreates lines, so their IDs change.
                const refreshed =
                    await this.prisma.sdExtPlatformTransaction.findUnique({
                        where: { id: existing.id },
                        include: {
                            lines: { orderBy: { lineNumber: 'asc' } },
                        },
                    })
                if (!refreshed)
                    throw new NotFoundException('Transaction not found.')
                const reservation = await this.reserveInventoryForOrder(
                    refreshed,
                    warehouseId!,
                    dto.allowPartialReservation ?? false,
                )
                if (this.allocations?.ensurePickTasksForHeader) {
                    await this.allocations.ensurePickTasksForHeader(
                        reservation.id,
                        'FIFO',
                    )
                }
                const linked =
                    await this.prisma.sdExtPlatformTransaction.findUnique({
                        where: { id: existing.id },
                        include: { lines: { orderBy: { lineNumber: 'asc' } } },
                    })
                if (linked) await this.ensureMmReferences(linked)
            }
        } catch (err) {
            if (
                existing.isCompanyInventory &&
                this.reservations?.releaseBySourceDocument
            ) {
                try {
                    await this.reservations.releaseBySourceDocument({
                        sourceModule: 'SD',
                        sourceDocumentType: EXT_GI_SOURCE,
                        sourceDocumentId: existing.id,
                        reason: 'ORDER_CONFIRMATION_FAILED',
                    })
                } catch {
                    // Preserve the original confirmation error; MM repair can
                    // reconcile a reservation whose release also failed.
                }
            }
            await this.prisma.sdExtPlatformTransaction.update({
                where: { id },
                data: {
                    status: existing.status,
                    fulfillmentStatus: existing.fulfillmentStatus,
                    warehouseId: existing.warehouseId,
                    confirmedBy: existing.confirmedBy,
                    confirmedAt: existing.confirmedAt,
                },
            })
            throw err
        }

        await this.recordStatusHistory({
            transactionId: id,
            fromStatus: existing.status,
            toStatus: 'CONFIRMED',
            fromFulfillmentStatus: existing.fulfillmentStatus,
            toFulfillmentStatus: existing.isCompanyInventory
                ? 'RESERVED'
                : 'UNFULFILLED',
            action: 'CONFIRM',
            actorId: actor,
            notes:
                dto.notes ??
                (warehouseId
                    ? `Reserved in warehouse ${warehouseId}`
                    : undefined),
        })

        return this.findById(id)
    }

    /** Step 2a: CONFIRMED → PICKING. */
    async startPicking(
        id: string,
        dto: StartExtPlatformPickingDto = {},
        userId?: string,
    ) {
        const existing = await this.prisma.sdExtPlatformTransaction.findUnique({
            where: { id },
            include: { lines: { orderBy: { lineNumber: 'asc' } } },
        })
        if (!existing) throw new NotFoundException('Transaction not found.')
        if (
            existing.isCompanyInventory &&
            existing.lines.some(
                (line) =>
                    Number(line.quantity) > 0 &&
                    Number(line.reservedQuantity ?? 0) <= 0,
            ) &&
            existing.lines.every(
                (line) => Number(line.pickedQuantity ?? 0) <= 0,
            )
        ) {
            const warehouseId =
                existing.warehouseId ??
                (await this.resolveWarehouseId(
                    existing.companyId,
                    null,
                    existing.branchId,
                ))
            const reservation = await this.reserveInventoryForOrder(
                existing,
                warehouseId,
                false,
            )
            if (this.allocations?.ensurePickTasksForHeader) {
                await this.allocations.ensurePickTasksForHeader(
                    reservation.id,
                    'FIFO',
                )
            }
        }
        if (existing.isCompanyInventory) {
            const current =
                await this.prisma.sdExtPlatformTransaction.findUnique({
                    where: { id },
                    include: { lines: { orderBy: { lineNumber: 'asc' } } },
                })
            if (current) await this.ensureMmReferences(current)
        }
        if (existing.status === 'PICKING') return this.findById(id)
        if (existing.status !== 'CONFIRMED') {
            throw new BadRequestException(
                `Cannot start picking from ${existing.status}. Order must be CONFIRMED first.`,
            )
        }

        const actor = userId || null
        const claimed = await this.prisma.sdExtPlatformTransaction.updateMany({
            where: { id, status: 'CONFIRMED' },
            data: {
                status: 'PICKING',
                fulfillmentStatus: 'PICKING',
                pickingStartedAt: new Date(),
            },
        })
        if (claimed.count === 0) {
            throw new ConflictException(
                'Transaction was modified concurrently. Refresh and try again.',
            )
        }

        await this.recordStatusHistory({
            transactionId: id,
            fromStatus: existing.status,
            toStatus: 'PICKING',
            fromFulfillmentStatus: existing.fulfillmentStatus,
            toFulfillmentStatus: 'PICKING',
            action: 'START_PICKING',
            actorId: actor,
            notes: dto.notes,
        })

        return this.findById(id)
    }

    /**
     * Step 2b: Record actual picked quantities per line (CONFIRMED | PICKING → PICKING | PICKED).
     * Validates picked quantities against ordered quantities and resolves warehouse/bin/batch/lot.
     */
    async recordPick(
        id: string,
        dto: RecordExtPlatformPickDto,
        userId?: string,
    ) {
        const existing = await this.prisma.sdExtPlatformTransaction.findUnique({
            where: { id },
            include: { lines: { orderBy: { lineNumber: 'asc' } } },
        })
        if (!existing) throw new NotFoundException('Transaction not found.')
        if (existing.status !== 'CONFIRMED' && existing.status !== 'PICKING') {
            throw new BadRequestException(
                `Cannot record pick in status ${existing.status}. Order must be CONFIRMED or PICKING.`,
            )
        }

        const lineById = new Map(existing.lines.map((l) => [l.id, l]))
        for (const pickLine of dto.lines) {
            const line = lineById.get(pickLine.lineId)
            if (!line) {
                throw new BadRequestException(
                    `Order line ${pickLine.lineId} not found on this transaction.`,
                )
            }
            const ordered = Number(line.quantity)
            if (pickLine.pickedQuantity < 0) {
                throw new BadRequestException(
                    `Picked quantity cannot be negative for ${line.productName ?? line.materialCode ?? line.id}.`,
                )
            }
            if (
                existing.isCompanyInventory &&
                pickLine.pickedQuantity < Number(line.pickedQuantity ?? 0)
            ) {
                throw new BadRequestException(
                    `Picked quantity for ${line.productName ?? line.materialCode ?? line.id} cannot be reduced after MM picking is confirmed.`,
                )
            }
            if (pickLine.pickedQuantity > ordered) {
                throw new BadRequestException(
                    `Picked quantity (${pickLine.pickedQuantity}) exceeds ordered quantity (${ordered}) for ${line.productName ?? line.materialCode ?? line.id}.`,
                )
            }
            if (
                existing.isCompanyInventory &&
                pickLine.pickedQuantity > Number(line.reservedQuantity ?? 0)
            ) {
                throw new BadRequestException(
                    `Insufficient reserved stock for ${line.productName ?? line.materialCode ?? line.id}: picked quantity (${pickLine.pickedQuantity}) exceeds reserved quantity (${Number(line.reservedQuantity ?? 0)}). Add stock and re-confirm the order, or pick a smaller quantity.`,
                )
            }
        }

        const actor = userId || null
        const pickUpdates: Array<{
            lineId: string
            pickedQuantity: number
            warehouseId: string | null
            storageBinId: string | null
            batchId: string | null
            batchNumber: string | null
            lotNumber: string | null
        }> = []

        for (const pickLine of dto.lines) {
            const line = lineById.get(pickLine.lineId)!
            let warehouseId =
                pickLine.warehouseId ??
                line.warehouseId ??
                existing.warehouseId ??
                null
            let storageBinId =
                pickLine.storageBinId ?? line.storageBinId ?? null
            let batchId = pickLine.batchId ?? line.batchId ?? null
            const batchNumber = pickLine.batchNumber ?? line.batchNumber ?? null
            const lotNumber = pickLine.lotNumber ?? line.lotNumber ?? null

            if (
                existing.isCompanyInventory &&
                existing.warehouseId &&
                warehouseId !== existing.warehouseId
            ) {
                throw new BadRequestException(
                    `Picked warehouse ${warehouseId ?? '(none)'} does not match the reserved warehouse ${existing.warehouseId}.`,
                )
            }

            if (existing.isCompanyInventory && pickLine.pickedQuantity > 0) {
                if (!warehouseId) {
                    warehouseId = await this.resolveWarehouseId(
                        existing.companyId,
                        null,
                        existing.branchId,
                    )
                }
                const resolved = await this.resolveBinAndBatchForPick({
                    companyId: existing.companyId,
                    warehouseId,
                    materialId: line.materialId,
                    requestedQty: pickLine.pickedQuantity,
                    storageBinId,
                    batchId,
                    batchNumber,
                    lotNumber,
                    productLabel:
                        line.productName ??
                        line.materialCode ??
                        line.materialId,
                })
                storageBinId = resolved.storageBinId
                batchId = resolved.batchId
            }

            pickUpdates.push({
                lineId: line.id,
                pickedQuantity: pickLine.pickedQuantity,
                warehouseId,
                storageBinId,
                batchId,
                batchNumber,
                lotNumber,
            })
        }

        const mmTx = {
            ...existing,
            lines: existing.lines.map((line) => {
                const update = pickUpdates.find((u) => u.lineId === line.id)
                return update
                    ? {
                          ...line,
                          pickedQuantity: new Decimal(update.pickedQuantity),
                          warehouseId: update.warehouseId,
                          storageBinId: update.storageBinId,
                          batchId: update.batchId,
                      }
                    : line
            }),
        }
        if (existing.isCompanyInventory)
            await this.syncMmPicking(mmTx, actor ?? undefined)

        for (const u of pickUpdates) {
            await this.prisma.sdExtPlatformTransactionLine.update({
                where: { id: u.lineId },
                data: {
                    pickedQuantity: new Decimal(u.pickedQuantity),
                    warehouseId: u.warehouseId,
                    storageBinId: u.storageBinId,
                    batchId: u.batchId,
                    batchNumber: u.batchNumber,
                    lotNumber: u.lotNumber,
                },
            })
        }

        const updatedLines =
            await this.prisma.sdExtPlatformTransactionLine.findMany({
                where: { transactionId: id },
            })
        const totalPicked = updatedLines.reduce(
            (sum, l) => sum + Number(l.pickedQuantity),
            0,
        )
        const completePicking = dto.completePicking ?? true

        if (completePicking && totalPicked <= 0) {
            throw new BadRequestException(
                'At least one line must have a picked quantity greater than zero to complete picking.',
            )
        }

        const nextStatus = completePicking ? 'PICKED' : 'PICKING'
        await this.prisma.sdExtPlatformTransaction.update({
            where: { id },
            data: {
                status: nextStatus,
                fulfillmentStatus: nextStatus,
                pickingStartedAt: existing.pickingStartedAt ?? new Date(),
                ...(completePicking
                    ? { pickedAt: new Date(), pickedBy: actor }
                    : {}),
            },
        })

        await this.recordStatusHistory({
            transactionId: id,
            fromStatus: existing.status,
            toStatus: nextStatus,
            fromFulfillmentStatus: existing.fulfillmentStatus,
            toFulfillmentStatus: nextStatus,
            action: 'RECORD_PICK',
            actorId: actor,
            notes: dto.notes,
            metadata: {
                lines: pickUpdates.map((u) => ({
                    lineId: u.lineId,
                    pickedQuantity: u.pickedQuantity,
                })),
            },
        })

        return this.findById(id)
    }

    /** Step 3a: PICKED → PACKING. */
    async startPacking(
        id: string,
        dto: StartExtPlatformPackingDto = {},
        userId?: string,
    ) {
        const existing = await this.prisma.sdExtPlatformTransaction.findUnique({
            where: { id },
        })
        if (!existing) throw new NotFoundException('Transaction not found.')
        if (existing.status === 'PACKING') return this.findById(id)
        if (existing.status !== 'PICKED') {
            throw new BadRequestException(
                `Cannot start packing from ${existing.status}. Order must be PICKED first.`,
            )
        }

        const actor = userId || null
        const claimed = await this.prisma.sdExtPlatformTransaction.updateMany({
            where: { id, status: 'PICKED' },
            data: {
                status: 'PACKING',
                fulfillmentStatus: 'PACKING',
                packingStartedAt: new Date(),
            },
        })
        if (claimed.count === 0) {
            throw new ConflictException(
                'Transaction was modified concurrently. Refresh and try again.',
            )
        }

        await this.recordStatusHistory({
            transactionId: id,
            fromStatus: existing.status,
            toStatus: 'PACKING',
            fromFulfillmentStatus: existing.fulfillmentStatus,
            toFulfillmentStatus: 'PACKING',
            action: 'START_PACKING',
            actorId: actor,
            notes: dto.notes,
        })

        return this.findById(id)
    }

    /**
     * Step 3b: Verify packing and transition PICKED | PACKING → PACKED.
     * Packing verification is required before shipment.
     */
    async verifyPacking(
        id: string,
        dto: VerifyExtPlatformPackingDto,
        userId?: string,
    ) {
        if (!dto.verified) {
            throw new BadRequestException(
                'Packing verification must be confirmed (verified = true) before marking PACKED.',
            )
        }
        const existing = await this.prisma.sdExtPlatformTransaction.findUnique({
            where: { id },
            include: { lines: { orderBy: { lineNumber: 'asc' } } },
        })
        if (!existing) throw new NotFoundException('Transaction not found.')
        if (existing.status !== 'PICKED' && existing.status !== 'PACKING') {
            throw new BadRequestException(
                `Cannot verify packing from ${existing.status}. Order must be PICKED or PACKING.`,
            )
        }

        const overrideByLine = new Map(
            (dto.lines ?? []).map((l) => [l.lineId, l.packedQuantity]),
        )
        for (const [lineId] of overrideByLine) {
            if (!existing.lines.some((l) => l.id === lineId)) {
                throw new BadRequestException(
                    `Order line ${lineId} not found on this transaction.`,
                )
            }
        }

        let totalPacked = 0
        const packedByLine = new Map<string, number>()
        for (const line of existing.lines) {
            const picked = Number(line.pickedQuantity)
            const packed = overrideByLine.has(line.id)
                ? overrideByLine.get(line.id)!
                : picked
            if (packed < 0 || packed > picked) {
                throw new BadRequestException(
                    `Packed quantity (${packed}) must be between 0 and picked quantity (${picked}) for ${line.productName ?? line.materialCode ?? line.id}.`,
                )
            }
            totalPacked += packed
            packedByLine.set(line.id, packed)
        }

        if (totalPacked <= 0) {
            throw new BadRequestException(
                'At least one line must have packed quantity greater than zero.',
            )
        }

        if (existing.isCompanyInventory) {
            await this.syncMmPacking({
                ...existing,
                lines: existing.lines.map((line) => ({
                    ...line,
                    packedQuantity: new Decimal(packedByLine.get(line.id) ?? 0),
                })),
            })
        }
        for (const line of existing.lines) {
            await this.prisma.sdExtPlatformTransactionLine.update({
                where: { id: line.id },
                data: {
                    packedQuantity: new Decimal(packedByLine.get(line.id) ?? 0),
                },
            })
        }

        const actor = userId || null
        const now = new Date()
        await this.prisma.sdExtPlatformTransaction.update({
            where: { id },
            data: {
                status: 'PACKED',
                fulfillmentStatus: 'PACKED',
                packingStartedAt: existing.packingStartedAt ?? now,
                packedAt: now,
                packedBy: actor,
                packingVerifiedAt: now,
                packingVerifiedBy: actor,
                packageReference:
                    dto.packageReference ?? existing.packageReference,
                packingNotes: dto.packingNotes ?? existing.packingNotes,
            },
        })

        await this.recordStatusHistory({
            transactionId: id,
            fromStatus: existing.status,
            toStatus: 'PACKED',
            fromFulfillmentStatus: existing.fulfillmentStatus,
            toFulfillmentStatus: 'PACKED',
            action: 'VERIFY_PACKING',
            actorId: actor,
            notes: dto.packingNotes ?? dto.packageReference,
        })

        return this.findById(id)
    }

    /**
     * Step 3c: PICKED | PACKING | PACKED → package READY_FOR_DISPATCH + SCM release.
     *
     * Runs the MM packing completion, the READY_FOR_DISPATCH transition and the
     * SCM release from the External Platform Sales screen, so the operator never
     * has to leave the page. Requirements follow the selected fulfillment
     * method, and no stock is posted: Goods Issue stays an explicit later step.
     */
    async readyForDispatch(
        id: string,
        dto: ReadyForDispatchExtPlatformOrderDto = {},
        userId?: string,
    ) {
        const existing = await this.prisma.sdExtPlatformTransaction.findUnique({
            where: { id },
            include: {
                salesSource: true,
                lines: { orderBy: { lineNumber: 'asc' } },
            },
        })
        if (!existing) throw new NotFoundException('Transaction not found.')
        const stage = FULFILLMENT_LADDER.indexOf(existing.status)
        if (stage < 0 || existing.status === 'CANCELLED') {
            throw new BadRequestException(
                `Cannot prepare dispatch from ${existing.status}.`,
            )
        }
        // Shipment already confirmed — nothing left to prepare.
        if (existing.status === 'SHIPPED' || stage > 6) {
            return this.findById(id)
        }
        if (stage < 3) {
            throw new BadRequestException(
                `Cannot mark ready for dispatch from ${existing.status}. Confirm the order and complete picking first.`,
            )
        }

        const actor = userId || null
        const alreadyPrepared =
            existing.status === 'PACKED' &&
            Boolean(existing.packageId) &&
            Boolean(existing.shipmentId)
        const { packageId, shipmentId, fulfillmentMethod } =
            await this.preparePackageForDispatch(existing, dto)
        if (!shipmentId) {
            throw new BadRequestException(
                'The SCM shipment reference was not created for the released package.',
            )
        }

        await this.prisma.sdExtPlatformTransaction.update({
            where: { id },
            data: {
                status: 'PACKED',
                fulfillmentStatus: 'PACKED',
                packageId,
                shipmentId,
                fulfillmentMethod,
            },
        })

        if (!alreadyPrepared) {
            await this.recordStatusHistory({
                transactionId: id,
                fromStatus: existing.status,
                toStatus: 'PACKED',
                fromFulfillmentStatus: existing.fulfillmentStatus,
                toFulfillmentStatus: 'PACKED',
                action: 'READY_FOR_DISPATCH',
                actorId: actor,
                notes:
                    dto.notes ??
                    `Package ${packageId} released to SCM (${fulfillmentMethod})`,
            })
        }

        const courierFulfillment =
            fulfillmentMethod === 'THIRD_PARTY_COURIER' ||
            fulfillmentMethod === 'PLATFORM_MANAGED'
        if (courierFulfillment) {
            const carrierId = dto.carrierId?.trim()
            const trackingNumber =
                dto.trackingNumber?.trim() || existing.trackingNumber?.trim()
            if (fulfillmentMethod === 'THIRD_PARTY_COURIER' && !carrierId) {
                throw new BadRequestException(
                    'A SCM courier carrier is required for third-party courier fulfillment.',
                )
            }
            // Tracking number and waybill are optional at release. Either one
            // is enough to book the consignment now; both may be entered later
            // in Transportation & Shipping.
            const bookingTracking =
                trackingNumber ||
                dto.shippingLabelRef?.trim() ||
                existing.shippingLabelRef?.trim() ||
                ''
            if (fulfillmentMethod === 'PLATFORM_MANAGED' && this.consignments) {
                const marketplaceBooking =
                    await this.consignments.findByShipmentId(shipmentId)
                if (marketplaceBooking) {
                    await this.prisma.sdExtPlatformTransaction.update({
                        where: { id },
                        data: {
                            courierName: marketplaceBooking.carrier.name,
                            trackingNumber: marketplaceBooking.trackingNumber,
                        },
                    })
                    return this.findById(id)
                }
            }
            // Marketplace/platform-managed shipping may be assigned before a
            // booking or waybill exists. Preserve the assignment and wait for
            // the platform handover instead of fabricating a consignment.
            if (!carrierId || !bookingTracking) return this.findById(id)
            if (!this.consignments) {
                throw new BadRequestException(
                    'SCM courier booking is unavailable. Retry after SCM is ready.',
                )
            }
            const consignment =
                await this.consignments.ensureBookedForExternalPlatform(
                    {
                        shipmentId,
                        carrierId,
                        trackingNumber: bookingTracking,
                        notes: dto.notes,
                    },
                    actor ?? undefined,
                )
            await this.prisma.sdExtPlatformTransaction.update({
                where: { id },
                data: {
                    courierName: consignment.carrier.name,
                    trackingNumber: consignment.trackingNumber,
                },
            })
        }

        return this.findById(id)
    }

    /**
     * Step 4: PACKED → SHIPPED / Goods Issued.
     * Requires packing verification; generates MM Goods Issue (deducting warehouse/bin/batch/lot
     * and releasing reservation atomically); recognizes revenue only if policy is ON_SHIPMENT.
     */
    async shipOrder(
        id: string,
        dto: ShipExtPlatformOrderDto = {},
        userId?: string,
    ) {
        const include = {
            salesSource: true,
            lines: { orderBy: { lineNumber: 'asc' as const } },
        }
        let existing = await this.prisma.sdExtPlatformTransaction.findUnique({
            where: { id },
            include,
        })
        if (!existing) throw new NotFoundException('Transaction not found.')
        // Duplicate confirmation (double click / API retry) is a no-op.
        if (['SHIPPED', 'DELIVERED', 'COMPLETED'].includes(existing.status)) {
            return this.findById(id)
        }
        const fulfillmentMethod = (
            dto.fulfillmentMethod ??
            existing.fulfillmentMethod ??
            ''
        )
            .trim()
            .toUpperCase()
        if (
            fulfillmentMethod === 'THIRD_PARTY_COURIER' ||
            fulfillmentMethod === 'PLATFORM_MANAGED'
        ) {
            throw new BadRequestException(
                fulfillmentMethod === 'THIRD_PARTY_COURIER'
                    ? 'Third-party courier orders are handed to SCM. Update the courier consignment; PICKED_UP posts Goods Issue and advances the order to SHIPPED.'
                    : 'Platform-managed courier orders are handed to SCM when a booking exists. Update the courier consignment; PICKED_UP posts Goods Issue and advances the order to SHIPPED.',
            )
        }
        if (
            existing.status !== 'PACKED' &&
            existing.status !== 'PICKED' &&
            existing.status !== 'PACKING'
        ) {
            throw new BadRequestException(
                `Cannot ship order from ${existing.status}. Order must be PACKED and verified first.`,
            )
        }
        if (existing.status === 'PACKED' && !existing.packingVerifiedAt) {
            throw new BadRequestException(
                'Packing verification is required before shipment confirmation.',
            )
        }

        // Fulfil the MM packing / SCM release requirements here instead of
        // sending the operator to another module to perform the same steps.
        if (existing.isCompanyInventory) {
            const prepared = await this.preparePackageForDispatch(existing, dto)
            const reloaded =
                await this.prisma.sdExtPlatformTransaction.findUnique({
                    where: { id },
                    include,
                })
            if (reloaded) existing = reloaded
            await this.prisma.sdExtPlatformTransaction.update({
                where: { id },
                data: {
                    status: 'PACKED',
                    fulfillmentStatus: 'PACKED',
                    packageId: prepared.packageId,
                    shipmentId: prepared.shipmentId,
                    fulfillmentMethod: prepared.fulfillmentMethod,
                },
            })
            existing.status = 'PACKED'
            existing.packageId = prepared.packageId
            existing.shipmentId = prepared.shipmentId
        }
        if (!existing.packingVerifiedAt) {
            throw new BadRequestException(
                'Packing verification is required before shipment confirmation.',
            )
        }
        const totalPacked = existing.lines.reduce(
            (sum, line) => sum + Number(line.packedQuantity ?? 0),
            0,
        )
        if (totalPacked <= 0) {
            throw new BadRequestException(
                'At least one packed quantity is required before shipment confirmation.',
            )
        }

        const actor = userId || null
        const isPartial = existing.lines.some(
            (l) => Number(l.packedQuantity) < Number(l.quantity),
        )
        const nextFulfillmentStatus = isPartial
            ? 'PARTIALLY_SHIPPED'
            : 'SHIPPED'
        const now = new Date()

        const claimed = await this.prisma.sdExtPlatformTransaction.updateMany({
            where: { id, status: 'PACKED' },
            data: {
                status: 'SHIPPED',
                fulfillmentStatus: nextFulfillmentStatus,
                shippedBy: actor,
                shippedAt: now,
                trackingNumber: dto.trackingNumber ?? existing.trackingNumber,
                courierName: dto.courierName ?? existing.courierName,
                approvedBy: actor,
                approvedAt: now,
            },
        })
        if (claimed.count === 0) {
            throw new ConflictException(
                'This transaction was just changed by someone else. Refresh and try again.',
            )
        }

        let nextAccountingStatus = existing.accountingStatus
        try {
            if (existing.isCompanyInventory) {
                await this.syncMmShipment(existing, existing.packageId, true)
            }
            if (existing.isCompanyInventory) {
                // Hand the goods over: the package and its SCM shipment become
                // DISPATCHED before the Goods Issue posts the stock movement.
                await this.dispatchPackage(existing)
                await this.issueStock(existing, actor)
                if (existing.packageId) {
                    await this.goodsIssue.linkPostedSourceToPackage(
                        EXT_GI_SOURCE,
                        id,
                        existing.packageId,
                    )
                }
                nextAccountingStatus = 'PARTIALLY_POSTED'
            }

            for (const line of existing.lines) {
                await this.prisma.sdExtPlatformTransactionLine.update({
                    where: { id: line.id },
                    data: { shippedQuantity: line.packedQuantity },
                })
            }

            const policy =
                existing.salesSource?.revenueRecognitionPolicy ?? 'ON_DELIVERY'
            if (policy === 'ON_SHIPMENT') {
                try {
                    await this.postRevenue(existing.id, actor)
                    nextAccountingStatus = 'POSTED'
                } catch (revenueErr) {
                    if (existing.isCompanyInventory) {
                        await this.reverseStock(existing.id, actor)
                    }
                    throw revenueErr
                }
            }

            if (nextAccountingStatus !== existing.accountingStatus) {
                await this.prisma.sdExtPlatformTransaction.update({
                    where: { id },
                    data: { accountingStatus: nextAccountingStatus },
                })
            }
        } catch (err) {
            for (const line of existing.lines) {
                await this.prisma.sdExtPlatformTransactionLine.update({
                    where: { id: line.id },
                    data: {
                        shippedQuantity: line.shippedQuantity ?? new Decimal(0),
                    },
                })
            }
            await this.prisma.sdExtPlatformTransaction.update({
                where: { id },
                data: {
                    status: existing.status,
                    fulfillmentStatus: existing.fulfillmentStatus,
                    shippedBy: existing.shippedBy,
                    shippedAt: existing.shippedAt,
                    trackingNumber: existing.trackingNumber,
                    courierName: existing.courierName,
                    approvedBy: existing.approvedBy,
                    approvedAt: existing.approvedAt,
                    accountingStatus: existing.accountingStatus,
                },
            })
            throw err
        }

        await this.recordStatusHistory({
            transactionId: id,
            fromStatus: existing.status,
            toStatus: 'SHIPPED',
            fromFulfillmentStatus: existing.fulfillmentStatus,
            toFulfillmentStatus: nextFulfillmentStatus,
            action: isPartial ? 'PARTIAL_SHIP' : 'SHIP',
            actorId: actor,
            notes:
                dto.notes ??
                (dto.trackingNumber
                    ? `Tracking: ${dto.trackingNumber}`
                    : undefined),
        })

        await this.refreshAccountingStatus(id)

        return this.findById(id)
    }

    /**
     * Step 5: SHIPPED → DELIVERED.
     * Recognizes revenue & marketplace AR if configured policy is ON_DELIVERY (default).
     */
    async deliverOrder(
        id: string,
        dto: DeliverExtPlatformOrderDto = {},
        userId?: string,
    ) {
        const existing = await this.prisma.sdExtPlatformTransaction.findUnique({
            where: { id },
            include: { salesSource: true },
        })
        if (!existing) throw new NotFoundException('Transaction not found.')
        if (existing.status === 'DELIVERED') return this.findById(id)
        if (existing.status !== 'SHIPPED') {
            throw new BadRequestException(
                `Cannot mark delivered from ${existing.status}. Order must be SHIPPED first.`,
            )
        }
        const fulfillmentMethod = existing.fulfillmentMethod?.toUpperCase()
        const requiresCourierConfirmation =
            fulfillmentMethod === 'PLATFORM_MANAGED' ||
            fulfillmentMethod === 'THIRD_PARTY_COURIER'

        let linkedShipment: {
            executionMode: string
            courierConsignment: { status: string } | null
        } | null = null
        if (existing.shipmentId && this.prisma.shipment?.findUnique) {
            linkedShipment = await this.prisma.shipment.findUnique({
                where: { id: existing.shipmentId },
                select: {
                    executionMode: true,
                    courierConsignment: { select: { status: true } },
                },
            })
        }

        const isCourierShipment =
            requiresCourierConfirmation ||
            linkedShipment?.executionMode === 'THIRD_PARTY'
        if (isCourierShipment) {
            if (
                !linkedShipment ||
                linkedShipment.executionMode !== 'THIRD_PARTY' ||
                linkedShipment.courierConsignment?.status !== 'DELIVERED'
            ) {
                throw new BadRequestException(
                    'Courier delivery confirmation is required before marking the External Platform transaction delivered.',
                )
            }
            if (
                !(await this.allExternalShipmentsDelivered(
                    existing,
                    existing.shipmentId!,
                ))
            ) {
                throw new BadRequestException(
                    'All courier shipments must be delivered before completing this transaction.',
                )
            }
        }

        const actor = userId || null
        const now = new Date()
        const claimed = await this.prisma.sdExtPlatformTransaction.updateMany({
            where: { id, status: 'SHIPPED' },
            data: {
                status: 'DELIVERED',
                fulfillmentStatus: 'DELIVERED',
                deliveredBy: actor,
                deliveredAt: now,
                proofOfDeliveryRef:
                    dto.proofOfDeliveryRef ?? existing.proofOfDeliveryRef,
            },
        })
        if (claimed.count === 0) {
            throw new ConflictException(
                'Transaction was modified concurrently. Refresh and try again.',
            )
        }

        const policy =
            existing.salesSource?.revenueRecognitionPolicy ?? 'ON_DELIVERY'
        if (policy === 'ON_DELIVERY') {
            try {
                await this.postRevenue(existing.id, actor)
                await this.prisma.sdExtPlatformTransaction.update({
                    where: { id },
                    data: {
                        accountingStatus: 'POSTED',
                    },
                })
            } catch (err) {
                const message =
                    err instanceof Error
                        ? err.message
                        : 'Accounting posting failed'
                await this.prisma.sdExtPlatformTransaction.update({
                    where: { id },
                    data: {
                        // Delivery is an operational fact.  FICO retry must not
                        // require the courier event to be replayed.
                        accountingStatus: 'NOT_POSTED',
                    },
                })
                await this.recordStatusHistory({
                    transactionId: id,
                    fromStatus: existing.status,
                    toStatus: 'DELIVERED',
                    fromFulfillmentStatus: existing.fulfillmentStatus,
                    toFulfillmentStatus: 'DELIVERED',
                    action: 'DELIVERY_ACCOUNTING_FAILED',
                    actorId: actor,
                    notes: message,
                })
            }
        }

        await this.recordStatusHistory({
            transactionId: id,
            fromStatus: existing.status,
            toStatus: 'DELIVERED',
            fromFulfillmentStatus: existing.fulfillmentStatus,
            toFulfillmentStatus: 'DELIVERED',
            action: 'DELIVER',
            actorId: actor,
            notes: dto.notes ?? dto.proofOfDeliveryRef,
        })

        await this.refreshAccountingStatus(id)

        return this.findById(id)
    }

    /**
     * Projects SCM courier milestones onto the linked External Platform sale.
     * SCM owns the consignment, Goods Issue and shipment state; SD only mirrors
     * the commercial milestone and recognizes revenue under the configured
     * policy. Replayed events are safe because each transition is claimed by
     * its current status.
     */
    @OnEvent(COURIER_EVENTS.STATUS_CHANGED)
    async onCourierConsignmentStatusChanged(event: CourierStatusChangedEvent) {
        try {
            switch (event.status) {
                case 'PICKED_UP':
                    await this.markCourierPickedUp(event.shipmentId)
                    break
                case 'DELIVERED':
                    await this.markCourierDelivered(
                        event.shipmentId,
                        event.podUrl,
                    )
                    break
                case 'BOOKED':
                    await this.projectCourierFulfillment(
                        event.shipmentId,
                        'READY_FOR_SHIPMENT',
                        'COURIER_BOOKED',
                    )
                    break
                case 'IN_TRANSIT':
                    await this.projectCourierFulfillment(
                        event.shipmentId,
                        'IN_TRANSIT',
                        'COURIER_IN_TRANSIT',
                    )
                    break
                case 'OUT_FOR_DELIVERY':
                    await this.projectCourierFulfillment(
                        event.shipmentId,
                        'OUT_FOR_DELIVERY',
                        'COURIER_OUT_FOR_DELIVERY',
                    )
                    break
                case 'EXCEPTION':
                    await this.projectCourierFulfillment(
                        event.shipmentId,
                        'DELIVERY_EXCEPTION',
                        'COURIER_EXCEPTION',
                    )
                    break
                case 'RETURNED':
                    await this.projectCourierFulfillment(
                        event.shipmentId,
                        'RETURNED',
                        'COURIER_RETURNED',
                    )
                    break
                case 'CANCELLED':
                    await this.projectCourierFulfillment(
                        event.shipmentId,
                        'CANCELLED',
                        'COURIER_CANCELLED',
                    )
                    break
            }
        } catch (err) {
            this.logger.warn(
                `External Platform courier projection failed for shipment ${event?.shipmentId}: ${
                    err instanceof Error ? err.message : 'unknown'
                }`,
            )
        }
    }

    private async externalTransactionForShipment(shipmentId: string) {
        const shipment = await this.prisma.shipment.findUnique({
            where: { id: shipmentId },
            select: {
                packageId: true,
                sourceDocumentId: true,
                externalOrderId: true,
            },
        })
        if (!shipment) return null
        return this.prisma.sdExtPlatformTransaction.findFirst({
            where: {
                OR: [
                    { shipmentId },
                    ...(shipment.sourceDocumentId
                        ? [{ id: shipment.sourceDocumentId }]
                        : []),
                    ...(shipment.packageId
                        ? [{ packageId: shipment.packageId }]
                        : []),
                    ...(shipment.externalOrderId
                        ? [{ transactionNumber: shipment.externalOrderId }]
                        : []),
                ],
            },
            include: {
                salesSource: true,
                lines: { orderBy: { lineNumber: 'asc' } },
            },
        })
    }

    private async projectCourierFulfillment(
        shipmentId: string,
        fulfillmentStatus: string,
        action: string,
    ) {
        const existing = await this.externalTransactionForShipment(shipmentId)
        if (
            !existing ||
            existing.status === 'CANCELLED' ||
            existing.status === 'COMPLETED' ||
            existing.fulfillmentStatus === fulfillmentStatus
        ) {
            return
        }
        const claimed = await this.prisma.sdExtPlatformTransaction.updateMany({
            where: { id: existing.id },
            data: { fulfillmentStatus },
        })
        if (claimed.count === 0) return
        await this.recordStatusHistory({
            transactionId: existing.id,
            fromStatus: existing.status,
            toStatus: existing.status,
            fromFulfillmentStatus: existing.fulfillmentStatus,
            toFulfillmentStatus: fulfillmentStatus,
            action,
            actorId: null,
            notes: `SCM consignment status projected from shipment ${shipmentId}`,
        })
    }

    private async allExternalShipmentsDelivered(
        transaction: {
            id: string
            transactionNumber: string
            packageId?: string | null
        },
        currentShipmentId: string,
    ) {
        if (!this.prisma.shipment?.findMany) return true
        const shipments = await this.prisma.shipment.findMany({
            where: {
                OR: [
                    { sourceDocumentId: transaction.id },
                    { externalOrderId: transaction.transactionNumber },
                    ...(transaction.packageId
                        ? [{ packageId: transaction.packageId }]
                        : []),
                    { id: currentShipmentId },
                ],
            },
            select: { id: true, status: true },
        })
        if (!shipments.length) return true
        return shipments.every((shipment) => shipment.status === 'DELIVERED')
    }

    private async markCourierPickedUp(shipmentId: string) {
        const existing = await this.externalTransactionForShipment(shipmentId)
        if (!existing || !existing.isCompanyInventory) return
        if (['SHIPPED', 'DELIVERED', 'COMPLETED'].includes(existing.status)) {
            return
        }
        if (existing.status !== 'PACKED') {
            this.logger.warn(
                `Ignoring courier pickup for ${existing.transactionNumber}: current SD status is ${existing.status}`,
            )
            return
        }

        const shipment = await this.prisma.shipment.findUnique({
            where: { id: shipmentId },
            select: { goodsIssueId: true, packageId: true },
        })
        const postedIssue = shipment?.goodsIssueId
            ? await this.prisma.mmGoodsIssue.findFirst({
                  where: { id: shipment.goodsIssueId, status: 'POSTED' },
                  select: { id: true },
              })
            : shipment?.packageId
              ? await this.prisma.mmGoodsIssue.findFirst({
                    where: {
                        packageId: shipment.packageId,
                        status: 'POSTED',
                    },
                    select: { id: true },
                })
              : null
        if (!postedIssue) {
            throw new BadRequestException(
                `Courier pickup cannot advance ${existing.transactionNumber} before SCM Goods Issue is posted.`,
            )
        }

        const isPartial = existing.lines.some(
            (line) =>
                Number(line.packedQuantity ?? 0) < Number(line.quantity ?? 0),
        )
        const nextFulfillmentStatus = isPartial
            ? 'PARTIALLY_SHIPPED'
            : 'SHIPPED'
        const now = new Date()
        const claimed = await this.prisma.sdExtPlatformTransaction.updateMany({
            where: { id: existing.id, status: 'PACKED' },
            data: {
                status: 'SHIPPED',
                fulfillmentStatus: nextFulfillmentStatus,
                shippedAt: now,
                shippedBy: 'SCM_COURIER',
                approvedAt: existing.approvedAt ?? now,
                approvedBy: existing.approvedBy ?? 'SCM_COURIER',
            },
        })
        if (claimed.count === 0) return

        for (const line of existing.lines) {
            await this.prisma.sdExtPlatformTransactionLine.update({
                where: { id: line.id },
                data: { shippedQuantity: line.packedQuantity },
            })
        }

        const policy =
            existing.salesSource?.revenueRecognitionPolicy ?? 'ON_DELIVERY'
        if (policy === 'ON_SHIPMENT') {
            await this.postRevenue(existing.id, 'SCM_COURIER')
            await this.prisma.sdExtPlatformTransaction.update({
                where: { id: existing.id },
                data: { accountingStatus: 'POSTED' },
            })
        }

        await this.recordStatusHistory({
            transactionId: existing.id,
            fromStatus: existing.status,
            toStatus: 'SHIPPED',
            fromFulfillmentStatus: existing.fulfillmentStatus,
            toFulfillmentStatus: nextFulfillmentStatus,
            action: isPartial
                ? 'COURIER_PICKUP_PARTIAL_SHIP'
                : 'COURIER_PICKUP',
            actorId: null,
            notes: `SCM courier pickup posted Goods Issue ${postedIssue.id}`,
        })
    }

    private async markCourierDelivered(
        shipmentId: string,
        podUrl?: string | null,
    ) {
        const existing = await this.externalTransactionForShipment(shipmentId)
        if (!existing || !existing.isCompanyInventory) return
        if (
            existing.status === 'DELIVERED' ||
            existing.status === 'COMPLETED'
        ) {
            return
        }
        if (existing.status !== 'SHIPPED') return
        if (!(await this.allExternalShipmentsDelivered(existing, shipmentId))) {
            await this.projectCourierFulfillment(
                shipmentId,
                'PARTIALLY_DELIVERED',
                'COURIER_PARTIAL_DELIVERY',
            )
            return
        }
        await this.deliverOrder(
            existing.id,
            { proofOfDeliveryRef: podUrl ?? undefined },
            'SCM_COURIER',
        )
    }

    /**
     * Step 6: DELIVERED → COMPLETED.
     * Recognizes revenue & marketplace AR if configured policy is ON_COMPLETION,
     * and releases any remaining unfulfilled reservation from partial fulfillment.
     */
    async completeOrder(
        id: string,
        dto: CompleteExtPlatformOrderDto = {},
        userId?: string,
    ) {
        const existing = await this.prisma.sdExtPlatformTransaction.findUnique({
            where: { id },
            include: {
                salesSource: true,
                lines: {
                    select: {
                        id: true,
                        reservationLineId: true,
                        pickedQuantity: true,
                        packedQuantity: true,
                        shippedQuantity: true,
                    },
                },
            },
        })
        if (!existing) throw new NotFoundException('Transaction not found.')
        if (existing.status === 'COMPLETED') return this.findById(id)
        if (existing.status !== 'DELIVERED') {
            throw new BadRequestException(
                `Cannot complete order from ${existing.status}. Order must be DELIVERED first.`,
            )
        }
        if (existing.shipmentId && this.prisma.shipment?.findUnique) {
            const linkedShipment = await this.prisma.shipment.findUnique({
                where: { id: existing.shipmentId },
                select: {
                    executionMode: true,
                    courierConsignment: { select: { status: true } },
                },
            })
            if (
                linkedShipment?.executionMode === 'THIRD_PARTY' &&
                linkedShipment.courierConsignment?.status !== 'DELIVERED'
            ) {
                throw new BadRequestException(
                    'Courier delivery confirmation is required before completing the External Platform transaction.',
                )
            }
            if (
                linkedShipment?.executionMode === 'THIRD_PARTY' &&
                !(await this.allExternalShipmentsDelivered(
                    existing,
                    existing.shipmentId,
                ))
            ) {
                throw new BadRequestException(
                    'All courier shipments must be delivered before completing this transaction.',
                )
            }
        }
        if (
            existing.isCompanyInventory &&
            !this.reservations?.releaseBySourceDocument
        ) {
            throw new BadRequestException(
                'Inventory reservation service is unavailable; the order cannot be completed.',
            )
        }
        if (existing.isCompanyInventory) {
            if (
                !this.picking ||
                !this.packing ||
                !existing.pickingTaskIds.length
            ) {
                throw new BadRequestException(
                    'MM picking records are missing. Reconcile warehouse fulfillment before completing the order.',
                )
            }
            const tasks = await this.prisma.wmPickingTask.findMany({
                where: { id: { in: existing.pickingTaskIds } },
                select: {
                    taskNumber: true,
                    reservationLineId: true,
                    status: true,
                    pickedQty: true,
                },
            })
            if (tasks.length !== existing.pickingTaskIds.length) {
                throw new BadRequestException(
                    'A linked MM picking task is missing.',
                )
            }
            for (const line of existing.lines) {
                const picked = new Decimal(line.pickedQuantity ?? 0)
                const packed = new Decimal(line.packedQuantity ?? 0)
                const shipped = new Decimal(line.shippedQuantity ?? 0)
                const lineTasks = line.reservationLineId
                    ? tasks.filter(
                          (task) =>
                              task.reservationLineId === line.reservationLineId,
                      )
                    : []
                const mmPicked = lineTasks.reduce(
                    (total, task) => total.plus(task.pickedQty),
                    new Decimal(0),
                )
                const invalidTask = lineTasks.find(
                    (task) =>
                        new Decimal(task.pickedQty).gt(0) &&
                        !['PARTIALLY_PICKED', 'COMPLETED'].includes(
                            task.status,
                        ),
                )
                if (
                    (shipped.gt(0) && !line.reservationLineId) ||
                    !mmPicked.eq(picked) ||
                    !shipped.eq(packed) ||
                    packed.gt(mmPicked) ||
                    invalidTask
                ) {
                    throw new BadRequestException(
                        `MM picking does not match shipped quantity for order line ${line.id}. Reconcile warehouse fulfillment before completing the order.`,
                    )
                }
            }
            const pkg = existing.packageId
                ? await this.prisma.wmPackage.findUnique({
                      where: { id: existing.packageId },
                      select: {
                          id: true,
                          status: true,
                          packageNumber: true,
                          shipment: { select: { id: true } },
                      },
                  })
                : null
            if (
                !pkg ||
                !['READY_FOR_DISPATCH', 'DISPATCHED'].includes(pkg.status) ||
                !pkg.shipment ||
                pkg.shipment.id !== existing.shipmentId
            ) {
                throw new BadRequestException(
                    'MM package and shipment are not ready for dispatch. Complete warehouse packing and SCM release before completing the order.',
                )
            }
            const gi = await this.prisma.mmGoodsIssue.findFirst({
                where: {
                    status: 'POSTED',
                    OR: [
                        {
                            sourceDocumentType: EXT_GI_SOURCE,
                            sourceDocumentId: id,
                        },
                        ...(pkg?.id ? [{ packageId: pkg.id }] : []),
                    ],
                },
                select: { documentNumber: true },
            })
            if (!gi) {
                throw new BadRequestException(
                    'No posted MM Goods Issue exists for this order. Ship the order before completing it.',
                )
            }
        }

        const actor = userId || null
        const now = new Date()
        const claimed = await this.prisma.sdExtPlatformTransaction.updateMany({
            where: { id, status: 'DELIVERED' },
            data: {
                status: 'COMPLETED',
                fulfillmentStatus: 'COMPLETED',
                completedBy: actor,
                completedAt: now,
            },
        })
        if (claimed.count === 0) {
            throw new ConflictException(
                'Transaction was modified concurrently. Refresh and try again.',
            )
        }

        const policy =
            existing.salesSource?.revenueRecognitionPolicy ?? 'ON_DELIVERY'
        if (policy === 'ON_COMPLETION') {
            try {
                await this.postRevenue(existing.id, actor)
                await this.prisma.sdExtPlatformTransaction.update({
                    where: { id },
                    data: {
                        accountingStatus: 'POSTED',
                    },
                })
            } catch (err) {
                const message =
                    err instanceof Error
                        ? err.message
                        : 'Accounting posting failed'
                await this.prisma.sdExtPlatformTransaction.update({
                    where: { id },
                    data: {
                        // Completion is operational; accounting remains an
                        // independently retryable FICO concern.
                        accountingStatus: 'NOT_POSTED',
                    },
                })
                await this.recordStatusHistory({
                    transactionId: id,
                    fromStatus: existing.status,
                    toStatus: 'COMPLETED',
                    fromFulfillmentStatus: existing.fulfillmentStatus,
                    toFulfillmentStatus: 'COMPLETED',
                    action: 'COMPLETION_ACCOUNTING_FAILED',
                    actorId: actor,
                    notes: message,
                })
            }
        }

        try {
            if (
                existing.isCompanyInventory &&
                this.reservations?.releaseBySourceDocument
            ) {
                await this.reservations.releaseBySourceDocument({
                    sourceModule: 'SD',
                    sourceDocumentType: EXT_GI_SOURCE,
                    sourceDocumentId: existing.id,
                    reason: 'ORDER_COMPLETED_PARTIAL_RELEASE',
                })
            }
        } catch (err) {
            await this.prisma.sdExtPlatformTransaction.update({
                where: { id },
                data: {
                    status: existing.status,
                    fulfillmentStatus: existing.fulfillmentStatus,
                    accountingStatus: existing.accountingStatus,
                    completedBy: existing.completedBy,
                    completedAt: existing.completedAt,
                },
            })
            throw err
        }

        await this.recordStatusHistory({
            transactionId: id,
            fromStatus: existing.status,
            toStatus: 'COMPLETED',
            fromFulfillmentStatus: existing.fulfillmentStatus,
            toFulfillmentStatus: 'COMPLETED',
            action: 'COMPLETE',
            actorId: actor,
            notes: dto.notes,
        })

        await this.refreshAccountingStatus(id)

        return this.findById(id)
    }

    /**
     * Auditable, idempotent shipment reconciliation for historical External
     * Platform sales. Dry-run is the default; evidence-less milestones are
     * reported for review rather than being invented.
     */
    async reconcileExternalPlatformShipments(
        dto: ReconcileExtPlatformShipmentsDto,
        user?: AuthRequestUser,
    ) {
        const runId = randomUUID()
        const dryRun = dto.dryRun !== false
        const requested = Array.from(
            new Set(
                (dto.transactionNumbers ?? [])
                    .map((value) => value.trim())
                    .filter(Boolean),
            ),
        )
        if (!requested.length) {
            throw new BadRequestException(
                'Provide at least one External Platform transaction number.',
            )
        }

        const transactions =
            await this.prisma.sdExtPlatformTransaction.findMany({
                where: { transactionNumber: { in: requested } },
                select: {
                    id: true,
                    transactionNumber: true,
                    status: true,
                    fulfillmentStatus: true,
                    accountingStatus: true,
                    companyId: true,
                    branchId: true,
                    warehouseId: true,
                    packageId: true,
                    shipmentId: true,
                    externalOrderRef: true,
                    externalPlatformName: true,
                    customerName: true,
                    salesSource: { select: { code: true, name: true } },
                },
            })
        const txByNumber = new Map(
            transactions.map((transaction) => [
                transaction.transactionNumber,
                transaction,
            ]),
        )
        const packageIds = transactions
            .map((transaction) => transaction.packageId)
            .filter((id): id is string => Boolean(id))
        const shipmentRows = await this.prisma.shipment.findMany({
            where: {
                OR: [
                    {
                        sourceDocumentId: {
                            in: transactions.map((tx) => tx.id),
                        },
                    },
                    { externalOrderId: { in: requested } },
                    ...(packageIds.length
                        ? [{ packageId: { in: packageIds } }]
                        : []),
                    { externalOrderRef: { in: requested } },
                ],
            },
            select: {
                id: true,
                reference: true,
                packageId: true,
                companyId: true,
                branchId: true,
                sourceModule: true,
                sourceDocumentType: true,
                sourceDocumentId: true,
                externalOrderId: true,
                externalOrderRef: true,
                externalPlatformName: true,
                status: true,
                executionMode: true,
                goodsIssueId: true,
                courierConsignment: {
                    select: {
                        id: true,
                        status: true,
                        carrierId: true,
                        trackingNumber: true,
                    },
                },
            },
        })
        const packages = packageIds.length
            ? await this.prisma.wmPackage.findMany({
                  where: { id: { in: packageIds } },
                  select: {
                      id: true,
                      packageNumber: true,
                      status: true,
                      warehouseId: true,
                      companyId: true,
                      shipment: { select: { id: true } },
                  },
              })
            : []
        const packageById = new Map(packages.map((pkg) => [pkg.id, pkg]))
        const results: Array<Record<string, unknown>> = []

        for (const transactionNumber of requested) {
            const transaction = txByNumber.get(transactionNumber)
            const relatedShipments = shipmentRows.filter(
                (shipment) =>
                    (transaction &&
                        shipment.sourceDocumentId === transaction.id) ||
                    shipment.externalOrderId === transactionNumber ||
                    shipment.externalOrderRef === transactionNumber ||
                    (transaction?.packageId &&
                        shipment.packageId === transaction.packageId),
            )
            const actions: string[] = []
            const flags: string[] = []
            let manualReview = false

            if (!transaction) {
                if (relatedShipments.length) {
                    flags.push('ORPHAN_SHIPMENT_WITHOUT_SD_TRANSACTION')
                    manualReview = true
                } else {
                    flags.push('EXTERNAL_TRANSACTION_NOT_FOUND')
                    manualReview = true
                }
                results.push({
                    transactionNumber,
                    runId,
                    dryRun,
                    actions,
                    flags,
                    manualReview,
                    shipmentIds: relatedShipments.map(
                        (shipment) => shipment.id,
                    ),
                })
                continue
            }

            const pkg = transaction.packageId
                ? (packageById.get(transaction.packageId) ?? null)
                : null
            const shipment =
                relatedShipments.find(
                    (row) => row.id === transaction.shipmentId,
                ) ??
                relatedShipments[0] ??
                null
            const postedGoodsIssue = await this.prisma.mmGoodsIssue.findFirst({
                where: {
                    status: 'POSTED',
                    OR: [
                        {
                            sourceDocumentType: EXT_GI_SOURCE,
                            sourceDocumentId: transaction.id,
                        },
                        ...(pkg ? [{ packageId: pkg.id }] : []),
                    ],
                },
                select: { id: true },
            })

            if (pkg && !shipment) {
                if (['READY_FOR_DISPATCH', 'DISPATCHED'].includes(pkg.status)) {
                    actions.push('CREATE_OR_LINK_SCM_SHIPMENT')
                    if (!dryRun && this.shipments) {
                        const created = await this.shipments.createFromPackage(
                            pkg.id,
                            {
                                companyId: transaction.companyId,
                                branchId: transaction.branchId,
                                sourceModule: 'SD',
                                sourceDocumentType: EXT_GI_SOURCE,
                                sourceDocumentId: transaction.id,
                                externalOrderId: transaction.transactionNumber,
                                externalOrderRef: transaction.externalOrderRef,
                                externalPlatformName:
                                    transaction.externalPlatformName ??
                                    transaction.salesSource.name,
                                customerName: transaction.customerName,
                            },
                        )
                        await this.prisma.sdExtPlatformTransaction.update({
                            where: { id: transaction.id },
                            data: { packageId: pkg.id, shipmentId: created.id },
                        })
                        await this.recordStatusHistory({
                            transactionId: transaction.id,
                            fromStatus: transaction.status,
                            toStatus: transaction.status,
                            fromFulfillmentStatus:
                                transaction.fulfillmentStatus,
                            toFulfillmentStatus: transaction.fulfillmentStatus,
                            action: 'RECONCILE_SHIPMENT_CREATE',
                            actorId: user?.id ?? null,
                            notes: `Reconciliation ${runId} linked ${created.reference}`,
                        })
                    }
                } else {
                    flags.push(`PACKAGE_NOT_READY_FOR_SHIPMENT:${pkg.status}`)
                    manualReview = true
                }
            }

            if (pkg?.status === 'DISPATCHED' && !postedGoodsIssue) {
                flags.push('PACKAGE_DISPATCHED_WITHOUT_POSTED_GOODS_ISSUE')
                manualReview = true
            }
            if (shipment && relatedShipments.length > 1) {
                flags.push('DUPLICATE_SHIPMENT_CANDIDATES')
                manualReview = true
            }
            if (
                shipment?.executionMode === 'THIRD_PARTY' &&
                !shipment.courierConsignment
            ) {
                flags.push('COURIER_ASSIGNED_BUT_CONSIGNMENT_MISSING')
                manualReview = true
            }
            if (shipment?.status === 'READY' && postedGoodsIssue) {
                flags.push('GOODS_ISSUE_POSTED_BUT_SHIPMENT_READY')
                actions.push('RECONCILE_SHIPMENT_STATUS')
                manualReview = true
            }
            if (
                shipment &&
                (!shipment.sourceDocumentId || !shipment.sourceModule)
            ) {
                actions.push('REPAIR_SHIPMENT_SOURCE_REFERENCES')
                if (!dryRun && pkg && this.shipments) {
                    await this.shipments.createFromPackage(pkg.id, {
                        companyId: transaction.companyId,
                        branchId: transaction.branchId,
                        sourceModule: 'SD',
                        sourceDocumentType: EXT_GI_SOURCE,
                        sourceDocumentId: transaction.id,
                        externalOrderId: transaction.transactionNumber,
                        externalOrderRef: transaction.externalOrderRef,
                        externalPlatformName:
                            transaction.externalPlatformName ??
                            transaction.salesSource.name,
                        customerName: transaction.customerName,
                    })
                    await this.recordStatusHistory({
                        transactionId: transaction.id,
                        fromStatus: transaction.status,
                        toStatus: transaction.status,
                        fromFulfillmentStatus: transaction.fulfillmentStatus,
                        toFulfillmentStatus: transaction.fulfillmentStatus,
                        action: 'RECONCILE_SHIPMENT_REFERENCES',
                        actorId: user?.id ?? null,
                        notes: `Reconciliation ${runId} repaired SCM source references`,
                    })
                }
            }
            if (
                shipment?.courierConsignment?.status === 'BOOKED' &&
                transaction.fulfillmentStatus === 'SHIPPED'
            ) {
                flags.push('SHIPMENT_AND_EXTERNAL_FULFILLMENT_STATUS_DIFFER')
                manualReview = true
            }
            if (
                ['DELIVERED', 'COMPLETED'].includes(
                    transaction.fulfillmentStatus,
                ) &&
                shipment?.status !== 'DELIVERED'
            ) {
                flags.push('SD_DELIVERED_BUT_SCM_NOT_DELIVERED')
                manualReview = true
            }
            if (
                transaction.status === 'DELIVERED' ||
                transaction.status === 'COMPLETED'
            ) {
                const revenueEvent =
                    await this.prisma.mmAccountingEvent.findFirst({
                        where: {
                            documentId: transaction.id,
                            eventType: 'ExtPlatformSaleApproved',
                            status: 'CONSUMED',
                            journalEntryId: { not: null },
                        },
                        select: { id: true },
                    })
                if (!revenueEvent) {
                    flags.push('DELIVERED_BUT_REVENUE_ACCOUNTING_NOT_POSTED')
                    actions.push('RETRY_FICO_ACCOUNTING')
                }
            }

            if (!shipment && !pkg) {
                flags.push('MM_PACKAGE_AND_SCM_SHIPMENT_NOT_FOUND')
                manualReview = true
            }
            this.logger.log(
                JSON.stringify({
                    reconciliationRunId: runId,
                    transactionNumber,
                    dryRun,
                    actions,
                    flags,
                    manualReview,
                }),
            )
            results.push({
                transactionNumber,
                transactionId: transaction.id,
                runId,
                dryRun,
                actions,
                flags,
                manualReview,
                package: pkg
                    ? {
                          id: pkg.id,
                          number: pkg.packageNumber,
                          status: pkg.status,
                      }
                    : null,
                shipment: shipment
                    ? {
                          id: shipment.id,
                          reference: shipment.reference,
                          status: shipment.status,
                          consignmentStatus:
                              shipment.courierConsignment?.status ?? null,
                      }
                    : null,
            })
        }
        return { runId, dryRun, results }
    }

    /**
     * Reconciles an external order with the MM records that own its physical
     * work. Idempotent: existing tasks, packages, GIs and shipments are reused.
     */
    async reconcileMmFulfillment(id: string, userId?: string) {
        const tx = await this.prisma.sdExtPlatformTransaction.findUnique({
            where: { id },
            include: {
                lines: { orderBy: { lineNumber: 'asc' } },
                salesSource: true,
            },
        })
        if (!tx) throw new NotFoundException('Transaction not found.')
        const beforeTasks = tx.pickingTaskIds.length
            ? await this.prisma.wmPickingTask.findMany({
                  where: { id: { in: tx.pickingTaskIds } },
                  select: { id: true, status: true, pickedQty: true },
              })
            : []
        const stage = [
            'DRAFT',
            'CONFIRMED',
            'PICKING',
            'PICKED',
            'PACKING',
            'PACKED',
            'SHIPPED',
            'DELIVERED',
            'COMPLETED',
        ].indexOf(tx.status)

        await this.ensureMmReferences(tx)
        if (stage >= 3 && tx.isCompanyInventory)
            await this.syncMmPicking(tx, userId)
        let packageId = tx.packageId
        if (stage >= 5 && tx.isCompanyInventory) {
            packageId = (await this.syncMmPacking(tx)) ?? packageId
        }
        if (stage >= 6 && packageId) {
            if (this.shipments) {
                const packageRow = await this.prisma.wmPackage.findUnique({
                    where: { id: packageId },
                    select: {
                        status: true,
                        shipment: { select: { id: true } },
                    },
                })
                if (
                    packageRow &&
                    !packageRow.shipment &&
                    ['READY_FOR_DISPATCH', 'DISPATCHED'].includes(
                        packageRow.status,
                    )
                ) {
                    await this.shipments.createFromPackage(packageId)
                }
            }
            await this.syncMmShipment(tx, packageId)
        }

        if (stage >= 6 && tx.isCompanyInventory) {
            const issues = await this.postedGoodsIssuesForTransaction(
                id,
                packageId,
            )
            if (!issues.length) {
                throw new BadRequestException(
                    'A posted MM Goods Issue is required to reconcile a shipped order.',
                )
            }
            for (const line of tx.lines) {
                const issued = issues
                    .flatMap((issue) => issue.lines)
                    .filter(
                        (issueLine) => issueLine.materialId === line.materialId,
                    )
                    .reduce(
                        (sum, issueLine) => sum + Number(issueLine.quantity),
                        0,
                    )
                const shipped = tx.lines
                    .filter(
                        (orderLine) => orderLine.materialId === line.materialId,
                    )
                    .reduce(
                        (sum, orderLine) =>
                            sum + Number(orderLine.shippedQuantity),
                        0,
                    )
                if (Math.abs(issued - shipped) > 0.0001) {
                    throw new BadRequestException(
                        `Posted MM Goods Issue quantity for ${line.materialCode ?? line.materialId} does not match the shipped quantity. Manual inventory review is required.`,
                    )
                }
            }
        }

        const accountingChanged = await this.refreshAccountingStatus(id)
        const result = await this.findById(id)
        const beforeProgress = beforeTasks
            .map((task) => `${task.id}:${task.status}:${task.pickedQty}`)
            .sort()
            .join('|')
        const afterProgress = result.mmFulfillment.pickingTasks
            .map((task) => `${task.id}:${task.status}:${task.pickedQty}`)
            .sort()
            .join('|')
        const changed =
            accountingChanged ||
            tx.reservationHeaderId !== result.reservationHeaderId ||
            tx.packageId !== result.packageId ||
            tx.shipmentId !== result.shipmentId ||
            beforeProgress !== afterProgress
        if (changed) {
            await this.recordStatusHistory({
                transactionId: id,
                fromStatus: tx.status,
                toStatus: tx.status,
                fromFulfillmentStatus: tx.fulfillmentStatus,
                toFulfillmentStatus: tx.fulfillmentStatus,
                action: 'RECONCILE_MM',
                actorId: userId ?? null,
                notes: `MM fulfillment reconciled${packageId ? ` to package ${packageId}` : ''}`,
            })
            return this.findById(id)
        }
        return result
    }

    /**
     * Voids a confirmed or fulfilled sale: a reason is required and kept on the sale;
     * active reservations are released, posted MM goods issues are reversed, and
     * posted FICO revenue journals are reversed. The sale becomes CANCELLED.
     */
    async voidTransaction(
        id: string,
        dto: { reason: string },
        userId?: string,
    ) {
        const reason = dto.reason?.trim()
        if (!reason)
            throw new BadRequestException('Enter why the sale is voided.')
        if (reason.length > 500) {
            throw new BadRequestException(
                'The reason is too long (500 characters max).',
            )
        }

        const existing = await this.prisma.sdExtPlatformTransaction.findUnique({
            where: { id },
        })
        if (!existing) throw new NotFoundException('Transaction not found.')
        if (existing.status === 'CANCELLED') return this.findById(id)
        if (existing.status === 'DRAFT') {
            throw new BadRequestException(
                'Draft transactions cannot be voided. Delete a draft instead.',
            )
        }
        if (['PARTIALLY_SETTLED', 'SETTLED'].includes(existing.settlementStatus ?? '')) {
            throw new BadRequestException(
                'Reverse or reconcile the marketplace payout before voiding this sale.',
            )
        }
        const [postedPayoutAllocation, activeMarketplaceFee] = await Promise.all([
            this.prisma.ficoArPaymentAllocation.findFirst({
                where: {
                    status: 'CLEARED',
                    payment: { status: 'POSTED' },
                    openItem: { document: { sourceExtPlatformTransactionId: id } },
                },
                select: { id: true },
            }),
            this.prisma.ficoArMarketplaceFeeDeduction.findFirst({
                where: {
                    status: 'APPLIED',
                    arDocument: { sourceExtPlatformTransactionId: id },
                },
                select: { id: true },
            }),
        ])
        if (postedPayoutAllocation) {
            throw new BadRequestException(
                'Reverse the posted customer receipt or marketplace payout through FICO before voiding this sale.',
            )
        }
        if (activeMarketplaceFee) {
            throw new BadRequestException(
                'Reverse the posted marketplace fee deduction through FICO before voiding this sale.',
            )
        }
        if (
            existing.isCompanyInventory &&
            !this.reservations?.releaseBySourceDocument
        ) {
            throw new BadRequestException(
                'Inventory reservation service is unavailable; the order cannot be voided.',
            )
        }

        const actor = userId || null
        const hadAccounting = [
            'COGS_POSTED',
            'REVENUE_POSTED',
            'FULLY_POSTED',
        ].includes(existing.accountingStatus ?? '')
        const claimed = await this.prisma.sdExtPlatformTransaction.updateMany({
            where: { id, status: existing.status },
            data: {
                status: 'CANCELLED',
                fulfillmentStatus: 'CANCELLED',
                accountingStatus: hadAccounting
                    ? 'REVERSED'
                    : existing.accountingStatus,
                voidedAt: new Date(),
                voidedBy: actor,
                voidReason: reason,
            },
        })
        if (claimed.count === 0) {
            throw new ConflictException(
                'This transaction was just changed by someone else. Refresh and try again.',
            )
        }

        try {
            if (
                existing.isCompanyInventory &&
                this.reservations?.releaseBySourceDocument
            ) {
                await this.reservations.releaseBySourceDocument({
                    sourceModule: 'SD',
                    sourceDocumentType: EXT_GI_SOURCE,
                    sourceDocumentId: existing.id,
                    reason,
                })
            }
            if (
                ['SHIPPED', 'DELIVERED', 'COMPLETED', 'APPROVED'].includes(
                    existing.status,
                )
            ) {
                await this.reverseStock(existing.id, actor)
                await this.sdAccounting.reverseExtPlatformRevenueJournal(
                    existing.companyId,
                    existing.id,
                    reason,
                    `ext-platform-void:${existing.id}`,
                )
            }
            if (
                existing.shipmentId &&
                this.consignments?.releaseShipmentTracking
            ) {
                await this.consignments.releaseShipmentTracking(
                    existing.shipmentId,
                    `Tracking released because ${existing.transactionNumber} was voided. ${reason}`,
                )
            }
        } catch (err) {
            await this.prisma.sdExtPlatformTransaction.update({
                where: { id },
                data: {
                    status: existing.status,
                    fulfillmentStatus: existing.fulfillmentStatus,
                    accountingStatus: existing.accountingStatus,
                    voidedAt: null,
                    voidedBy: null,
                    voidReason: null,
                },
            })
            throw err
        }

        await this.recordStatusHistory({
            transactionId: id,
            fromStatus: existing.status,
            toStatus: 'CANCELLED',
            fromFulfillmentStatus: existing.fulfillmentStatus,
            toFulfillmentStatus: 'CANCELLED',
            action: 'VOID',
            actorId: actor,
            notes: reason,
        })

        return this.findById(id)
    }

    /** SD revenue + marketplace AR when the sale is approved (COGS remains on MM GI). */
    private async postRevenue(transactionId: string, _actor: string | null) {
        const tx = await this.prisma.sdExtPlatformTransaction.findUnique({
            where: { id: transactionId },
            include: {
                salesSource: { select: { code: true } },
            },
        })
        if (!tx) throw new NotFoundException('Transaction not found.')
        if (tx.grandTotal.lte(0)) return
        const postingDate = tx.approvedAt ?? new Date()
        await this.sdAccounting.recordAndDispatch({
            eventType: 'ExtPlatformSaleApproved',
            documentType: 'EXT_PLATFORM_SALE',
            documentId: tx.id,
            companyId: tx.companyId,
            postingDate,
            currencyCode: tx.currency ?? 'PHP',
            idempotencyKey: `ext-platform-revenue:${tx.id}`,
            totalValue: tx.grandTotal,
            payload: {
                transactionId: tx.id,
                transactionNumber: tx.transactionNumber,
                companyId: tx.companyId,
                branchId: tx.branchId,
                salesSourceCode: tx.salesSource.code,
                paymentEntitlementPolicy: tx.paymentEntitlementPolicy,
                totalAmount: tx.grandTotal.toString(),
                taxAmount: tx.taxTotal.toString(),
                platformFees: tx.platformFees.toString(),
            },
        })
        await this.postPlatformFeeAccounting(tx)
    }

    private async postPlatformFeeAccounting(tx: {
        id: string
        transactionNumber: string
        companyId: string
        currency: string | null
        approvedAt: Date | null
    }) {
        if (!this.prisma.sdExternalPlatformTransactionFee?.findMany) return
        const fees = await this.prisma.sdExternalPlatformTransactionFee.findMany({
            where: { transactionId: tx.id, recognitionPolicy: 'AT_CONFIRMATION' },
            orderBy: [{ classification: 'asc' }, { code: 'asc' }, { id: 'asc' }],
        })
        for (const recognitionMode of ['CONFIRMED', 'ESTIMATED']) {
            const selected = fees.filter((fee) => fee.recognitionMode === recognitionMode)
            if (!selected.length) continue
            const eventType = recognitionMode === 'ESTIMATED'
                ? 'ExtPlatformFeeAccrued'
                : 'ExtPlatformFeesIncurred'
            const total = selected.reduce((sum, fee) => sum.plus(fee.estimatedAmount), new Decimal(0))
            const arDeduction = selected.reduce((sum, fee) =>
                fee.settlementDeductible && fee.offsetDeterminationKey === 'CUSTOMER_RECON'
                    ? sum.plus(fee.estimatedAmount)
                    : sum, new Decimal(0))
            const idempotencyKey = `ext-platform-fees:${tx.id}:${recognitionMode.toLowerCase()}`
            await this.sdAccounting.recordAndDispatch({
                eventType,
                documentType: 'EXT_PLATFORM_PLATFORM_FEES',
                documentId: tx.id,
                companyId: tx.companyId,
                postingDate: tx.approvedAt ?? new Date(),
                currencyCode: tx.currency ?? 'PHP',
                idempotencyKey,
                totalValue: total,
                payload: {
                    transactionId: tx.id,
                    transactionNumber: tx.transactionNumber,
                    companyId: tx.companyId,
                    fees: selected.map((fee) => ({
                        snapshotId: fee.id,
                        sourceRuleId: fee.sourceRuleId,
                        configurationVersion: fee.configurationVersion,
                        code: fee.code,
                        classification: fee.classification,
                        amount: fee.estimatedAmount.toString(),
                        taxAmount: fee.taxAmount.toString(),
                        debitAccountId: fee.glAccountId,
                        offsetAccountId: fee.offsetAccountId,
                        offsetDeterminationKey: fee.offsetDeterminationKey,
                        taxCodeId: fee.taxCodeId,
                        settlementDeductible: fee.settlementDeductible,
                    })),
                    marketplaceReceivableDeduction: arDeduction.toString(),
                },
            })
            await this.prisma.sdExternalPlatformTransactionFee.updateMany({
                where: { transactionId: tx.id, id: { in: selected.map((fee) => fee.id) } },
                data: { accountingEventId: idempotencyKey, postingStatus: 'PENDING' },
            })
        }
    }

    // ─── MM stock (goods issue) ──────────────────────────────────

    /**
     * Posts the MM goods issue(s) of a packed company-owned sale through the
     * MM goods-issue flow (InventoryPostingService). Uses the picked/packed
     * warehouse, storage bin, and batch/lot, and links any active MM reservation
     * header so GoodsIssueService.post() consumes the reservation atomically
     * without duplicate inventory deductions.
     */
    private async issueStock(
        tx: {
            id: string
            transactionNumber: string
            companyId: string
            branchId: string | null
            warehouseId?: string | null
        },
        actor: string | null,
    ) {
        const existing = await this.prisma.mmGoodsIssue.findMany({
            where: {
                sourceDocumentType: EXT_GI_SOURCE,
                sourceDocumentId: tx.id,
                status: { in: ['POSTED', 'DRAFT'] },
            },
            select: { id: true, status: true },
        })
        if (existing.some((gi) => gi.status === 'POSTED')) return
        for (const draft of existing) {
            await this.prisma.$transaction([
                this.prisma.mmGoodsIssueLine.deleteMany({
                    where: { issueId: draft.id },
                }),
                this.prisma.mmGoodsIssue.delete({ where: { id: draft.id } }),
            ])
        }

        const lines = await this.prisma.sdExtPlatformTransactionLine.findMany({
            where: { transactionId: tx.id },
            orderBy: { lineNumber: 'asc' },
            select: {
                id: true,
                materialId: true,
                quantity: true,
                pickedQuantity: true,
                packedQuantity: true,
                warehouseId: true,
                storageBinId: true,
                batchId: true,
                productName: true,
                materialCode: true,
            },
        })
        const branchWarehouses = new Set(
            tx.branchId
                ? (
                      await this.prisma.warehouse.findMany({
                          where: { branchId: tx.branchId },
                          select: { id: true },
                      })
                  ).map((w) => w.id)
                : [],
        )

        const activeReservations = this.reservations?.findBySourceDocument
            ? await this.reservations.findBySourceDocument({
                  sourceModule: 'SD',
                  sourceDocumentType: EXT_GI_SOURCE,
                  sourceDocumentId: tx.id,
                  activeOnly: true,
              })
            : []
        const reservationByWarehouse = new Map(
            activeReservations.map((r) => [r.warehouseId, r.id]),
        )

        type IssueLine = {
            materialId: string
            quantity: number
            uomId: string
            storageBinId: string
            batchId?: string
        }
        const byWarehouse = new Map<string, IssueLine[]>()
        const takenFromBin = new Map<string, number>()
        for (const line of lines) {
            // Packing verification is the shipment source of truth. Never
            // fall back to ordered quantity: doing so can issue unpicked stock
            // for a line that was intentionally short-packed.
            const shipQty = Number(line.packedQuantity ?? 0)
            if (shipQty <= 0) continue

            const material = await this.prisma.mmMaterial.findUnique({
                where: { id: line.materialId },
                select: { baseUomId: true },
            })

            // If picking already locked warehouse + bin, use them directly.
            if (line.warehouseId && line.storageBinId) {
                let issueBatchId = line.batchId
                if (!issueBatchId) {
                    const atBin =
                        await this.prisma.mmInventoryBalance.findFirst({
                            where: {
                                companyId: tx.companyId,
                                warehouseId: line.warehouseId,
                                materialId: line.materialId,
                                storageBinId: line.storageBinId,
                                stockStatus: 'UNRESTRICTED',
                                quantity: { gt: 0 },
                            },
                            orderBy: { quantity: 'desc' },
                            select: { batchId: true },
                        })
                    issueBatchId = atBin?.batchId ?? null
                }
                const list = byWarehouse.get(line.warehouseId) ?? []
                list.push({
                    materialId: line.materialId,
                    quantity: shipQty,
                    uomId: material?.baseUomId ?? '',
                    storageBinId: line.storageBinId,
                    ...(issueBatchId ? { batchId: issueBatchId } : {}),
                })
                byWarehouse.set(line.warehouseId, list)
                continue
            }

            const preferredWh = line.warehouseId ?? tx.warehouseId ?? null
            const balances = await this.prisma.mmInventoryBalance.findMany({
                where: {
                    companyId: tx.companyId,
                    materialId: line.materialId,
                    stockStatus: 'UNRESTRICTED',
                    ...(preferredWh ? { warehouseId: preferredWh } : {}),
                    ...(line.batchId
                        ? { batchId: line.batchId }
                        : { batchId: null }),
                    serialNumberId: null,
                    storageBinId: { not: null },
                    quantity: { gt: 0 },
                },
                select: {
                    warehouseId: true,
                    storageBinId: true,
                    batchId: true,
                    quantity: true,
                    reservedQuantity: true,
                },
            })
            const hasReservation = activeReservations.length > 0
            const candidates = balances
                .map((b) => {
                    const key = `${b.warehouseId}:${b.storageBinId}:${line.materialId}:${b.batchId ?? ''}`
                    // If this order holds a reservation, on-hand in that warehouse is eligible; otherwise only free stock.
                    const usable =
                        hasReservation &&
                        reservationByWarehouse.has(b.warehouseId)
                            ? Number(b.quantity) - (takenFromBin.get(key) ?? 0)
                            : Number(b.quantity) -
                              Number(b.reservedQuantity ?? 0) -
                              (takenFromBin.get(key) ?? 0)
                    return { ...b, key, free: usable }
                })
                .filter((b) => b.free > 0)
                .sort(
                    (a, b) =>
                        Number(branchWarehouses.has(b.warehouseId)) -
                            Number(branchWarehouses.has(a.warehouseId)) ||
                        b.free - a.free,
                )

            let remaining = shipQty
            for (const bin of candidates) {
                if (remaining <= 0) break
                const take = Math.min(remaining, bin.free)
                const list = byWarehouse.get(bin.warehouseId) ?? []
                list.push({
                    materialId: line.materialId,
                    quantity: take,
                    uomId: material?.baseUomId ?? '',
                    storageBinId: bin.storageBinId!,
                    ...(bin.batchId ? { batchId: bin.batchId } : {}),
                })
                byWarehouse.set(bin.warehouseId, list)
                takenFromBin.set(
                    bin.key,
                    (takenFromBin.get(bin.key) ?? 0) + take,
                )
                remaining = Math.round((remaining - take) * 10000) / 10000
            }
            if (remaining > 0) {
                throw new BadRequestException(
                    `Not enough available stock for ${line.productName ?? line.materialCode}: ${remaining} short. Shipment was not confirmed.`,
                )
            }
        }

        const posted: string[] = []
        try {
            const now = new Date().toISOString()
            for (const [warehouseId, issueLines] of byWarehouse) {
                const reservationHeaderId =
                    reservationByWarehouse.get(warehouseId)
                const gi = await this.goodsIssue.create({
                    companyId: tx.companyId,
                    warehouseId,
                    ...(reservationHeaderId ? { reservationHeaderId } : {}),
                    postingDate: now,
                    documentDate: now,
                    issuePurpose: 'SALES',
                    sourceDocumentType: EXT_GI_SOURCE,
                    sourceDocumentId: tx.id,
                    createdBy: actor ?? undefined,
                    remarks: `External platform sale ${tx.transactionNumber}`,
                    lines: issueLines,
                })
                await this.goodsIssue.verifySupervisor(gi.id, {
                    verifiedBy: actor ?? 'EXT_PLATFORM_SHIPMENT',
                    sourceDocumentReference: tx.transactionNumber,
                    verificationNotes:
                        'Verified by confirming external platform shipment',
                })
                await this.goodsIssue.post(gi.id)
                posted.push(gi.id)
            }
        } catch (err) {
            for (const id of posted)
                await this.goodsIssue.reverse(id, actor ?? undefined)
            throw err
        }
    }

    /** Resolves fulfillment warehouse: explicit → branch warehouse → company default warehouse. */
    private async resolveWarehouseId(
        companyId: string,
        preferredWarehouseId: string | null | undefined,
        branchId: string | null | undefined,
    ): Promise<string> {
        if (preferredWarehouseId) {
            const wh = await this.prisma.warehouse.findFirst({
                where: { id: preferredWarehouseId, companyId },
                select: { id: true },
            })
            if (wh) return wh.id
            throw new BadRequestException(
                'Selected warehouse does not belong to this company.',
            )
        }
        if (branchId && this.prisma.warehouse?.findFirst) {
            const branchWh = await this.prisma.warehouse.findFirst({
                where: { companyId, branchId },
                orderBy: { createdAt: 'asc' },
                select: { id: true },
            })
            if (branchWh) return branchWh.id
        }
        if (this.prisma.warehouse?.findFirst) {
            const companyWh = await this.prisma.warehouse.findFirst({
                where: { companyId },
                orderBy: { createdAt: 'asc' },
                select: { id: true },
            })
            if (companyWh) return companyWh.id
        }
        throw new BadRequestException(
            'No fulfillment warehouse found for this company. Configure a warehouse before confirming.',
        )
    }

    /** Reserves available inventory in MM upon order confirmation. */
    private async reserveInventoryForOrder(
        tx: {
            id: string
            companyId: string
            lines: Array<{
                id: string
                materialId: string
                quantity: Prisma.Decimal
                uomId: string | null
                batchId: string | null
                productName: string | null
                materialCode: string | null
            }>
        },
        warehouseId: string,
        allowPartialReservation: boolean,
    ) {
        if (!this.reservations?.createIdempotent) {
            throw new BadRequestException(
                'Inventory reservation service is unavailable; the order cannot be confirmed.',
            )
        }
        let header
        try {
            header = await this.reservations.createIdempotent({
                companyId: tx.companyId,
                warehouseId,
                sourceModule: 'SD',
                sourceDocumentType: EXT_GI_SOURCE,
                sourceDocumentId: tx.id,
                demandReferenceType: EXT_GI_SOURCE,
                demandReferenceId: tx.id,
                // A failed confirmation releases its reservation. Reusing the
                // same key would replay that cancelled header on retry.
                idempotencyKey: `confirm:${tx.id}:${randomUUID()}`,
                allowPartialReservation,
                lines: tx.lines.map((line) => ({
                    materialId: line.materialId,
                    quantity: Number(line.quantity),
                    uomId: line.uomId ?? undefined,
                    // Batch/lot on EPT lines are operator hints until pick/GI;
                    // warehouse-level reservation keeps unbatched on-hand available.
                    demandReferenceLineId: line.id,
                })),
            })
        } catch (err) {
            if (err instanceof BadRequestException) {
                const materialId = err.message.match(/for ([^.]+)\./)?.[1]
                const line = tx.lines.find((l) => l.materialId === materialId)
                const label =
                    line?.productName ??
                    line?.materialCode ??
                    materialId ??
                    'an item'
                const detail = err.message.match(/Available: .*/)?.[0] ?? ''
                throw new BadRequestException(
                    `Insufficient available stock for ${label}. ${detail}`,
                )
            }
            throw err
        }
        const resLineByDemandLine = new Map(
            (header.lines ?? []).map((rl) => [rl.demandReferenceLineId, rl]),
        )
        for (const line of tx.lines) {
            const rl = resLineByDemandLine.get(line.id)
            await this.prisma.sdExtPlatformTransactionLine.update({
                where: { id: line.id },
                data: {
                    warehouseId,
                    // A partial reservation may legitimately have no line for
                    // a zero-availability item. Do not claim the ordered
                    // quantity was reserved in that case.
                    reservedQuantity: rl
                        ? new Decimal(rl.reservedQuantity)
                        : new Decimal(0),
                    reservationLineId: rl?.id ?? null,
                },
            })
        }
        return header
    }

    private async ensureMmReferences(tx: MmFulfillmentTx) {
        if (
            !this.reservations?.findBySourceDocument ||
            !this.allocations?.ensurePickTasksForHeader
        ) {
            return null
        }
        const headers = await this.reservations.findBySourceDocument({
            sourceModule: 'SD',
            sourceDocumentType: EXT_GI_SOURCE,
            sourceDocumentId: tx.id,
            activeOnly: false,
        })
        const header =
            headers.find((candidate) =>
                candidate.lines?.some((reservationLine) =>
                    tx.lines.some(
                        (line) => line.reservationLineId === reservationLine.id,
                    ),
                ),
            ) ??
            headers.find((h) => h.id === tx.reservationHeaderId) ??
            headers.find((h) => h.status !== 'CANCELLED')
        if (!header) return null
        let tasks
        if (['ISSUED', 'COMPLETED'].includes(header.status)) {
            // A posted GI already consumed this reservation; allocation engine
            // refuses to create new tasks, so reuse existing ones instead.
            tasks = await this.prisma.wmPickingTask.findMany({
                where: {
                    reservationHeaderId: header.id,
                    status: { not: 'CANCELLED' },
                },
                orderBy: { createdAt: 'asc' },
            })
            if (tasks.length === 0) {
                throw new BadRequestException(
                    'MM reservation was already issued but has no picking tasks. Manual inventory review is required before reconciliation.',
                )
            }
        } else {
            tasks = await this.allocations.ensurePickTasksForHeader(
                header.id,
                'FIFO',
            )
        }
        const taskIds = tasks.map((task) => task.id)
        if (
            tx.reservationHeaderId !== header.id ||
            taskIds.length !== tx.pickingTaskIds?.length ||
            taskIds.some((taskId) => !tx.pickingTaskIds?.includes(taskId))
        ) {
            await this.prisma.sdExtPlatformTransaction.update({
                where: { id: tx.id },
                data: {
                    reservationHeaderId: header.id,
                    pickingTaskIds: taskIds,
                },
            })
        }
        for (const line of tx.lines) {
            const task = tasks.find(
                (t) =>
                    t.reservationLineId === line.reservationLineId &&
                    t.materialId === line.materialId &&
                    t.status !== 'CANCELLED',
            )
            if (!task) continue
            if (line.pickingTaskId !== task.id) {
                await this.prisma.sdExtPlatformTransactionLine.update({
                    where: { id: line.id },
                    data: { pickingTaskId: task.id },
                })
            }
            line.pickingTaskId = task.id
        }
        return { header, tasks }
    }

    /** Confirms physical picks in MM; the SD line mirrors the MM task result. */
    private async syncMmPicking(tx: MmFulfillmentTx, actorId?: string) {
        if (!this.picking) return
        const refs = await this.ensureMmReferences(tx)
        if (!refs) {
            throw new BadRequestException(
                'MM reservation and picking tasks are required before picking.',
            )
        }
        for (const line of tx.lines) {
            const picked = Number(line.pickedQuantity ?? 0)
            if (picked <= 0) continue
            const tasks = refs.tasks.filter(
                (task) => task.reservationLineId === line.reservationLineId,
            )
            if (!tasks.length) {
                throw new BadRequestException(
                    `No MM picking task exists for order line ${line.id}.`,
                )
            }
            let remaining =
                picked -
                tasks.reduce((sum, task) => sum + Number(task.pickedQty), 0)
            for (const task of tasks) {
                if (remaining <= 0) break
                const quantity = Math.min(
                    remaining,
                    Number(task.requiredQty) - Number(task.pickedQty),
                )
                if (quantity <= 0) continue
                await this.picking.confirmPick(
                    task.id,
                    {
                        scannedBinId: task.sourceBinId,
                        scannedMaterialId: line.materialId,
                        ...(task.batchId
                            ? { scannedBatchId: task.batchId }
                            : {}),
                        ...(task.serialId
                            ? { scannedSerialId: task.serialId }
                            : {}),
                        pickedQty: quantity,
                        idempotencyKey: `ext-pick:${tx.id}:${task.id}:${Number(task.pickedQty) + quantity}`,
                    },
                    actorId,
                )
                remaining -= quantity
            }
            if (remaining > 0.0001) {
                throw new BadRequestException(
                    `Picked quantity exceeds MM picking tasks for order line ${line.id}.`,
                )
            }
        }
    }

    /** Creates and verifies the MM package that owns external-platform packing. */
    private async syncMmPacking(tx: MmFulfillmentTx) {
        if (!this.packing) return null
        const taskId = tx.lines.find((l) => l.pickingTaskId)?.pickingTaskId
        if (!taskId) return null
        const pkg = await this.packing.createFromPickingTask(taskId)
        const packageItems = await this.prisma.wmPackageItem.findMany({
            where: { packageId: pkg.id },
            select: { materialId: true, batchId: true, serialId: true },
        })
        if (pkg.status === 'OPEN' || pkg.status === 'PACKING') {
            for (const line of tx.lines) {
                const packed = Number(line.packedQuantity ?? 0)
                if (packed <= 0) continue
                const pkgLine = packageItems.find(
                    (item) => item.materialId === line.materialId,
                )
                await this.packing.scanItem(pkg.id, {
                    materialId: line.materialId,
                    ...(pkgLine?.batchId ? { batchId: pkgLine.batchId } : {}),
                    ...(pkgLine?.serialId ? { serialId: pkgLine.serialId } : {}),
                    quantity: packed,
                    scanType: 'manual',
                    idempotencyKey: `ext-pack:${tx.id}:${line.id}`,
                })
            }
            await this.packing.completePacking(pkg.id)
        }
        await this.prisma.sdExtPlatformTransaction.update({
            where: { id: tx.id },
            data: { packageId: pkg.id },
        })
        const postedIssue = await this.prisma.mmGoodsIssue.findFirst({
            where: {
                sourceDocumentType: EXT_GI_SOURCE,
                sourceDocumentId: tx.id,
                status: 'POSTED',
            },
            select: { id: true },
        })
        if (postedIssue) {
            await this.goodsIssue.linkPostedSourceToPackage(
                EXT_GI_SOURCE,
                tx.id,
                pkg.id,
            )
        }
        return pkg.id
    }

    /**
     * Completes MM packing, moves the package to READY_FOR_DISPATCH and releases
     * it to SCM on behalf of the External Platform Sales operator.
     *
     * Reuses the linked MM package, picking tasks and shipment whenever they
     * already exist; nothing here posts stock or recognizes revenue.
     */
    private async preparePackageForDispatch(
        tx: MmFulfillmentTx & {
            isCompanyInventory?: boolean
            fulfillmentMethod?: string | null
            shippingLabelRef?: string | null
            courierName?: string | null
            packingStartedAt?: Date | null
            packedAt?: Date | null
            packingVerifiedAt?: Date | null
            externalPlatformName?: string | null
            externalOrderRef?: string | null
            branchId?: string | null
            transactionNumber?: string
        },
        dto: ExtPlatformDispatchLogisticsDto,
    ): Promise<{
        packageId: string
        shipmentId: string | null
        fulfillmentMethod: string
    }> {
        if (!tx.isCompanyInventory) {
            throw new BadRequestException(
                'Warehouse fulfillment only applies to company-owned inventory orders.',
            )
        }
        const method = (
            dto.fulfillmentMethod ??
            tx.fulfillmentMethod ??
            'PLATFORM_MANAGED'
        )
            .trim()
            .toUpperCase()
        const packageSelect = {
            id: true,
            packageNumber: true,
            status: true,
            packingListNumber: true,
            shipment: { select: { id: true } },
        }

        // 1. Reuse the linked MM package; create/complete it only when MM has
        // not finished packing yet (same documents, never a second package).
        let packageId = tx.packageId ?? null
        let pkg = packageId
            ? await this.prisma.wmPackage.findUnique({
                  where: { id: packageId },
                  select: packageSelect,
              })
            : null
        if (!pkg || pkg.status === 'OPEN' || pkg.status === 'PACKING') {
            if (!this.packing) {
                throw new BadRequestException(
                    'Warehouse Management packing is unavailable for this order.',
                )
            }
            const packed = await this.syncMmPacking(
                tx.lines.some((line) => Number(line.packedQuantity ?? 0) > 0)
                    ? tx
                    : {
                          ...tx,
                          lines: tx.lines.map((line) => ({
                              ...line,
                              packedQuantity: line.pickedQuantity ?? 0,
                          })),
                      },
            )
            packageId = packed ?? packageId
            pkg = packageId
                ? await this.prisma.wmPackage.findUnique({
                      where: { id: packageId },
                      select: packageSelect,
                  })
                : null
        }
        if (!packageId || !pkg) {
            throw new BadRequestException(
                'No MM package exists for this order yet. Complete picking before marking it ready for dispatch.',
            )
        }

        // 2. READY_FOR_DISPATCH + SCM release, unless it already happened
        // (safe retry after a later step failed).
        let shipmentId = pkg.shipment?.id ?? null
        const alreadyReleased =
            ['READY_FOR_DISPATCH', 'DISPATCHED'].includes(pkg.status) &&
            Boolean(shipmentId)
        if (!alreadyReleased) {
            if (!this.packing) {
                throw new BadRequestException(
                    'Warehouse Management packing is unavailable for this order.',
                )
            }
            const fallbackShipTo =
                dto.shipToAddress?.trim() ||
                [
                    dto.shipToName?.trim() || tx.customerName?.trim() || null,
                    tx.transactionNumber ?? null,
                ]
                    .filter(Boolean)
                    .join(' · ') ||
                'Marketplace delivery'
            const ready = (await this.packing.markReadyForDispatch(packageId, {
                fulfillmentMethod: method,
                // Only overwrite what the operator actually supplied, so a
                // retry never erases logistics recorded in MM Packing.
                ...((dto.shipToName ?? tx.customerName)
                    ? { shipToName: dto.shipToName ?? tx.customerName }
                    : {}),
                shipToAddress: fallbackShipTo,
                ...((dto.courierName ?? tx.courierName)
                    ? { courierName: dto.courierName ?? tx.courierName }
                    : {}),
                ...((dto.trackingNumber ?? tx.trackingNumber)
                    ? {
                          trackingNumber:
                              dto.trackingNumber ?? tx.trackingNumber,
                      }
                    : {}),
                ...((dto.shippingLabelRef ?? tx.shippingLabelRef)
                    ? {
                          shippingLabelRef:
                              dto.shippingLabelRef ?? tx.shippingLabelRef,
                      }
                    : {}),
                ...(dto.weight !== undefined ? { weight: dto.weight } : {}),
                ...(dto.length !== undefined ? { length: dto.length } : {}),
                ...(dto.width !== undefined ? { width: dto.width } : {}),
                ...(dto.height !== undefined ? { height: dto.height } : {}),
                sourceContext: {
                    companyId: tx.companyId ?? null,
                    branchId: tx.branchId ?? null,
                    sourceModule: 'SD',
                    sourceDocumentType: EXT_GI_SOURCE,
                    sourceDocumentId: tx.id,
                    externalOrderId: tx.transactionNumber ?? null,
                    externalOrderRef:
                        (tx as { externalOrderRef?: string | null })
                            .externalOrderRef ?? null,
                    externalPlatformName: tx.externalPlatformName ?? null,
                    customerName:
                        (tx as { customerName?: string | null }).customerName ??
                        null,
                } satisfies PackageShipmentSourceContext,
            })) as {
                packageNumber?: string
                shipment?: { id: string } | null
                scmShipment?: { id: string } | null
                scmReleaseError?: string | null
            }
            if (ready.scmReleaseError) {
                throw new BadRequestException(
                    `Package ${ready.packageNumber ?? pkg.packageNumber} is ready for dispatch but the SCM release failed: ${ready.scmReleaseError}`,
                )
            }
            shipmentId =
                ready.scmShipment?.id ?? ready.shipment?.id ?? shipmentId
        }
        if (!shipmentId) {
            throw new BadRequestException(
                'The SCM shipment reference was not created for the released package. Retry the release before confirming the shipment.',
            )
        }

        const now = new Date()
        await this.prisma.sdExtPlatformTransaction.update({
            where: { id: tx.id },
            data: {
                packageId,
                shipmentId,
                fulfillmentMethod: method,
                ...((dto.courierName ?? tx.courierName)
                    ? { courierName: dto.courierName ?? tx.courierName }
                    : {}),
                ...((dto.trackingNumber ?? tx.trackingNumber)
                    ? {
                          trackingNumber:
                              dto.trackingNumber ?? tx.trackingNumber,
                      }
                    : {}),
                ...(dto.shippingLabelRef
                    ? { shippingLabelRef: dto.shippingLabelRef }
                    : {}),
                ...(pkg.packingListNumber
                    ? { packageReference: pkg.packingListNumber }
                    : {}),
                packingStartedAt: tx.packingStartedAt ?? now,
                packedAt: tx.packedAt ?? now,
                packingVerifiedAt: tx.packingVerifiedAt ?? now,
            },
        })

        return { packageId, shipmentId, fulfillmentMethod: method }
    }

    /** Marks the released MM package and its SCM shipment as actually dispatched. */
    private async dispatchPackage(tx: {
        packageId?: string | null
        shipmentId?: string | null
    }) {
        if (tx.packageId && this.packing) {
            await this.packing.dispatch(tx.packageId)
        }
        if (!tx.shipmentId || !this.shipments) return
        const shipment = await this.prisma.shipment.findUnique({
            where: { id: tx.shipmentId },
            select: { status: true },
        })
        // A courier or trip scanner may already have progressed the shipment.
        if (
            !shipment ||
            !['DRAFT', 'READY', 'ASSIGNED'].includes(shipment.status)
        ) {
            return
        }
        await this.shipments.update(tx.shipmentId, {
            status: ShipmentStatus.DISPATCHED,
        } as never)
    }

    /**
     * The MM package that owns this order's packing: the SD reference when it
     * exists, otherwise the package MM Packing created from its picking task.
     */
    private async mmPackageFor(tx: MmFulfillmentTx, taskIds: string[]) {
        const select = {
            id: true,
            packageNumber: true,
            status: true,
            packingListNumber: true,
            shipment: { select: { id: true } },
            items: { select: { materialId: true, scannedQty: true } },
        }
        if (tx.packageId) {
            const linked = await this.prisma.wmPackage?.findUnique({
                where: { id: tx.packageId },
                select,
            })
            if (linked) return linked
        }
        if (!taskIds.length) return null
        return (
            (await this.prisma.wmPackage?.findFirst?.({
                where: {
                    pickingTaskId: { in: taskIds },
                    status: { not: 'CANCELLED' },
                },
                orderBy: { createdAt: 'desc' },
                select,
            })) ?? null
        )
    }

    /**
     * Mirrors confirmed MM warehouse work onto the SD order.
     *
     * MM owns the physical pick and pack; the SD order only reflects the same
     * stage, so the SD list, the SD detail and Warehouse Management always
     * agree. Forward-only and idempotent: it never posts stock, never reverses
     * a stage and never overrides posted shipment or delivery.
     */
    private async pullWarehouseProgress(
        tx: MmFulfillmentTx & {
            isCompanyInventory?: boolean
            fulfillmentStatus?: string | null
            pickingStartedAt?: Date | null
            pickedAt?: Date | null
            packingStartedAt?: Date | null
            packingVerifiedAt?: Date | null
            packageReference?: string | null
        },
    ): Promise<boolean> {
        if (!tx.isCompanyInventory) return false
        const stage = FULFILLMENT_LADDER.indexOf(tx.status)
        if (stage < 1 || stage > 5) return false

        const taskIds = tx.pickingTaskIds ?? []
        const tasks = taskIds.length
            ? await this.prisma.wmPickingTask.findMany({
                  where: { id: { in: taskIds } },
                  select: {
                      id: true,
                      status: true,
                      pickedQty: true,
                      reservationLineId: true,
                  },
              })
            : []
        const activeTasks = tasks.filter((task) => task.status !== 'CANCELLED')
        const picked =
            activeTasks.length > 0 &&
            activeTasks.every((task) => task.status === 'COMPLETED')
        const box = await this.mmPackageFor(
            tx,
            activeTasks.map((task) => task.id),
        )
        const packed = Boolean(
            box && MM_PACKED_PACKAGE_STATUSES.includes(box.status),
        )
        if (!picked && !packed) return false

        // Warehouse progress is a forward-only mirror.  A completed pick is
        // enough to advance an order from PICKING to PICKED, but it must not
        // undo SD's explicit PICKED -> PACKING transition while the MM package
        // is still OPEN.  Only a packed MM package may advance PACKING onward.
        const nextStatus = packed
            ? 'PACKED'
            : picked && stage < 3
              ? 'PICKED'
              : tx.status
        const linkShipment = Boolean(box?.shipment && !tx.shipmentId)
        const lineUpdates = new Map<
            string,
            { picked?: number; packed?: number }
        >()
        if (picked) {
            for (const line of tx.lines) {
                const linePicked = activeTasks
                    .filter(
                        (task) =>
                            line.reservationLineId &&
                            task.reservationLineId === line.reservationLineId,
                    )
                    .reduce((sum, task) => sum + Number(task.pickedQty ?? 0), 0)
                if (
                    linePicked > 0 &&
                    Math.abs(linePicked - Number(line.pickedQuantity ?? 0)) >
                        0.0001
                ) {
                    lineUpdates.set(line.id, { picked: linePicked })
                }
            }
        }
        if (packed && box) {
            const packedByMaterial = new Map<string, number>()
            for (const item of box.items ?? []) {
                packedByMaterial.set(
                    item.materialId,
                    (packedByMaterial.get(item.materialId) ?? 0) +
                        Number(item.scannedQty ?? 0),
                )
            }
            for (const line of tx.lines) {
                const available = packedByMaterial.get(line.materialId) ?? 0
                if (available <= 0) continue
                const linePicked =
                    lineUpdates.get(line.id)?.picked ??
                    Number(line.pickedQuantity ?? line.quantity ?? 0)
                const quantity = Math.min(available, linePicked)
                packedByMaterial.set(line.materialId, available - quantity)
                if (
                    Math.abs(quantity - Number(line.packedQuantity ?? 0)) >
                    0.0001
                ) {
                    lineUpdates.set(line.id, {
                        ...lineUpdates.get(line.id),
                        packed: quantity,
                    })
                }
            }
        }
        if (
            nextStatus === tx.status &&
            lineUpdates.size === 0 &&
            !linkShipment
        ) {
            return false
        }

        const now = new Date()
        await this.prisma.sdExtPlatformTransaction.update({
            where: { id: tx.id },
            data: {
                status: nextStatus,
                fulfillmentStatus: nextStatus,
                ...(picked && stage < 3
                    ? {
                          pickingStartedAt: tx.pickingStartedAt ?? now,
                          pickedAt: tx.pickedAt ?? now,
                      }
                    : {}),
                ...(packed && stage < 5 && box
                    ? {
                          packingStartedAt: tx.packingStartedAt ?? now,
                          packedAt: now,
                          packingVerifiedAt: tx.packingVerifiedAt ?? now,
                          packageId: box.id,
                          packageReference:
                              tx.packageReference ??
                              box.packingListNumber ??
                              box.packageNumber,
                      }
                    : {}),
                ...(linkShipment && box?.shipment
                    ? { shipmentId: box.shipment.id }
                    : {}),
            },
        })
        for (const [lineId, update] of lineUpdates) {
            await this.prisma.sdExtPlatformTransactionLine.update({
                where: { id: lineId },
                data: {
                    ...(update.picked != null
                        ? { pickedQuantity: new Decimal(update.picked) }
                        : {}),
                    ...(update.packed != null
                        ? { packedQuantity: new Decimal(update.packed) }
                        : {}),
                },
            })
        }
        await this.recordStatusHistory({
            transactionId: tx.id,
            fromStatus: tx.status,
            toStatus: nextStatus,
            fromFulfillmentStatus: tx.fulfillmentStatus ?? null,
            toFulfillmentStatus: nextStatus,
            action: 'MM_WAREHOUSE_PROGRESS',
            notes: box
                ? `Mirrored MM package ${box.packageNumber} (${box.status})`
                : 'Mirrored completed MM picking tasks',
        })
        return true
    }

    private async postedGoodsIssuesForTransaction(
        transactionId: string,
        packageId?: string | null,
    ) {
        return this.prisma.mmGoodsIssue.findMany({
            where: {
                status: 'POSTED',
                OR: [
                    {
                        sourceDocumentType: EXT_GI_SOURCE,
                        sourceDocumentId: transactionId,
                    },
                    ...(packageId ? [{ packageId }] : []),
                ],
            },
            include: { lines: true },
        })
    }

    /** SD mirrors the shipment created by MM packing/SCM release. */
    private async syncMmShipment(
        tx: MmFulfillmentTx,
        packageId: string | null,
        required = false,
    ) {
        if (!packageId) {
            if (required)
                throw new BadRequestException(
                    'Verify MM packing before shipping the order.',
                )
            return null
        }
        const pkg = await this.prisma.wmPackage.findUnique({
            where: { id: packageId },
            select: { status: true, shipment: { select: { id: true } } },
        })
        if (
            !pkg ||
            !['READY_FOR_DISPATCH', 'DISPATCHED'].includes(pkg.status) ||
            !pkg.shipment
        ) {
            if (required) {
                throw new BadRequestException(
                    'The MM package is not released to SCM yet. Mark it ready for dispatch to complete packing, dimensions, tracking and the SCM shipment, then confirm the shipment again.',
                )
            }
            return null
        }
        if (
            (tx as { shipmentId?: string | null }).shipmentId !==
            pkg.shipment.id
        ) {
            await this.prisma.sdExtPlatformTransaction.update({
                where: { id: tx.id },
                data: { shipmentId: pkg.shipment.id },
            })
        }
        return pkg.shipment.id
    }

    /** Resolves and validates storage bin & batch/lot during warehouse picking. */
    private async resolveBinAndBatchForPick(args: {
        companyId: string
        warehouseId: string
        materialId: string
        requestedQty: number
        storageBinId: string | null
        batchId: string | null
        batchNumber: string | null
        lotNumber: string | null
        productLabel: string
    }): Promise<{ storageBinId: string; batchId: string | null }> {
        const explicitBatchId = args.batchId
        let batchId = explicitBatchId
        if (
            !batchId &&
            (args.batchNumber || args.lotNumber) &&
            this.prisma.mmBatch?.findFirst
        ) {
            const batch = await this.prisma.mmBatch.findFirst({
                where: {
                    materialId: args.materialId,
                    ...(args.batchNumber
                        ? { batchNumber: args.batchNumber }
                        : {}),
                    ...(args.lotNumber ? { lotNumber: args.lotNumber } : {}),
                },
                select: { id: true },
            })
            if (!batch) {
                throw new BadRequestException(
                    `Batch/lot ${args.batchNumber ?? args.lotNumber} was not found for ${args.productLabel}.`,
                )
            }
            batchId = batch.id
        } else if (batchId && this.prisma.mmBatch?.findFirst) {
            const batch = await this.prisma.mmBatch.findFirst({
                where: { id: batchId, materialId: args.materialId },
                select: { id: true },
            })
            if (!batch) {
                throw new BadRequestException(
                    `Batch ${batchId} does not belong to ${args.productLabel}.`,
                )
            }
        }

        if (args.storageBinId) {
            if (this.prisma.wmStorageBin?.findFirst) {
                const bin = await this.prisma.wmStorageBin.findFirst({
                    where: {
                        id: args.storageBinId,
                        status: 'ACTIVE',
                        pickingAllowed: true,
                        deletedAt: null,
                        storageSection: {
                            storageType: { warehouseId: args.warehouseId },
                        },
                    },
                    select: { id: true },
                })
                if (!bin) {
                    throw new BadRequestException(
                        `Storage bin ${args.storageBinId} does not exist.`,
                    )
                }
            }
            const balances = await this.prisma.mmInventoryBalance.findMany({
                where: {
                    companyId: args.companyId,
                    warehouseId: args.warehouseId,
                    materialId: args.materialId,
                    stockStatus: 'UNRESTRICTED',
                    storageBinId: args.storageBinId,
                    ...(batchId ? { batchId } : {}),
                    serialNumberId: null,
                    quantity: { gt: 0 },
                },
                select: { storageBinId: true, batchId: true, quantity: true },
            })
            const matchingBalance = balances.find(
                (balance) => Number(balance.quantity) >= args.requestedQty,
            )
            if (!matchingBalance) {
                throw new BadRequestException(
                    `Storage bin ${args.storageBinId} does not have enough pickable stock for ${args.productLabel}.`,
                )
            }
            return { storageBinId: args.storageBinId, batchId }
        }

        if (this.prisma.mmInventoryBalance?.findMany) {
            const findAutoBin = async (filterBatchId: string | null) => {
                const balances = await this.prisma.mmInventoryBalance.findMany({
                    where: {
                        companyId: args.companyId,
                        warehouseId: args.warehouseId,
                        materialId: args.materialId,
                        stockStatus: 'UNRESTRICTED',
                        storageBinId: { not: null },
                        ...(filterBatchId ? { batchId: filterBatchId } : {}),
                        serialNumberId: null,
                        quantity: { gt: 0 },
                    },
                    orderBy: { quantity: 'desc' },
                    select: {
                        storageBinId: true,
                        batchId: true,
                        quantity: true,
                    },
                })
                return balances.find(
                    (b) =>
                        b.storageBinId &&
                        Number(b.quantity) >= args.requestedQty,
                )
            }

            let match = await findAutoBin(batchId ?? null)
            if (!match && batchId && !explicitBatchId) {
                // Catalog batch/lot hints must not hide unbatched on-hand.
                match = await findAutoBin(null)
            }
            if (!match?.storageBinId) {
                throw new BadRequestException(
                    `No pickable storage bin with ${args.requestedQty} unit(s) found for ${args.productLabel} in warehouse ${args.warehouseId}.`,
                )
            }
            return {
                storageBinId: match.storageBinId,
                batchId: explicitBatchId
                    ? (batchId ?? match.batchId ?? null)
                    : (match.batchId ?? null),
            }
        }

        throw new BadRequestException(
            `Storage bin is required for picking ${args.productLabel}.`,
        )
    }

    /** Appends an immutable status transition entry to the audit trail. */
    private async recordStatusHistory(entry: {
        transactionId: string
        fromStatus: string | null
        toStatus: string
        fromFulfillmentStatus?: string | null
        toFulfillmentStatus?: string | null
        action: string
        actorId?: string | null
        actorName?: string | null
        notes?: string | null
        metadata?: Prisma.InputJsonValue
    }) {
        if (!this.prisma.sdExtPlatformStatusHistory?.create) return
        await this.prisma.sdExtPlatformStatusHistory.create({
            data: {
                transactionId: entry.transactionId,
                fromStatus: entry.fromStatus,
                toStatus: entry.toStatus,
                fromFulfillmentStatus: entry.fromFulfillmentStatus ?? null,
                toFulfillmentStatus: entry.toFulfillmentStatus ?? null,
                action: entry.action,
                actorId: entry.actorId ?? null,
                actorName: entry.actorName ?? null,
                notes: entry.notes ?? null,
                ...(entry.metadata !== undefined
                    ? { metadata: entry.metadata }
                    : {}),
            },
        })
    }

    /** Returns the stock of a cancelled approved sale (reverses its posted goods issues). */
    private async reverseStock(transactionId: string, actor: string | null) {
        const issues = await this.prisma.mmGoodsIssue.findMany({
            where: {
                sourceDocumentType: EXT_GI_SOURCE,
                sourceDocumentId: transactionId,
                status: 'POSTED',
            },
            select: { id: true },
        })
        for (const gi of issues)
            await this.goodsIssue.reverse(gi.id, actor ?? undefined)
    }

    private async accountingStatusesFor(transactionIds: string[]) {
        const statuses = new Map<string, string>()
        if (
            !transactionIds.length ||
            !this.prisma.mmAccountingEvent?.findMany
        ) {
            return statuses
        }
        const transactionRefs = this.prisma.sdExtPlatformTransaction?.findMany
            ? await this.prisma.sdExtPlatformTransaction.findMany({
                  where: { id: { in: transactionIds } },
                  select: {
                      id: true,
                      packageId: true,
                      companyId: true,
                      isCompanyInventory: true,
                      status: true,
                      accountingStatus: true,
                      settlementStatus: true,
                      paymentMethod: true,
                      paymentEntitlementPolicy: true,
                      settlementJournalEntryId: true,
                      ficoArDocument: { select: { id: true } },
                      salesSource: { select: { code: true, revenueRecognitionPolicy: true, paymentEntitlementPolicy: true } },
                      feeSnapshots: { select: { estimatedAmount: true, recognitionPolicy: true, postingStatus: true, accountingEventId: true } },
                  },
              })
            : []
        const refsById = new Map(transactionRefs.map((row) => [row.id, row]))
        const transactionByPackage = new Map(
            transactionRefs
                .filter((transaction) => transaction.packageId)
                .map((transaction) => [transaction.packageId!, transaction.id]),
        )
        const packageIds = [...transactionByPackage.keys()]
        const issues = await this.prisma.mmGoodsIssue.findMany({
            where: {
                OR: [
                    {
                        sourceDocumentType: EXT_GI_SOURCE,
                        sourceDocumentId: { in: transactionIds },
                    },
                    ...(packageIds.length
                        ? [{ packageId: { in: packageIds } }]
                        : []),
                ],
            },
            select: {
                id: true,
                sourceDocumentType: true,
                sourceDocumentId: true,
                packageId: true,
            },
        })
        const issueToOrder = new Map(
            issues
                .map((issue) => {
                    const orderId =
                        issue.sourceDocumentType === EXT_GI_SOURCE
                            ? issue.sourceDocumentId
                            : issue.packageId
                              ? transactionByPackage.get(issue.packageId)
                              : null
                    return orderId ? ([issue.id, orderId] as const) : null
                })
                .filter((entry): entry is readonly [string, string] =>
                    Boolean(entry),
                ),
        )
        const rawEvents = await this.prisma.mmAccountingEvent.findMany({
            where: {
                documentId: { in: [...transactionIds, ...issueToOrder.keys()] },
                eventType: {
                    in: ['GoodsIssuePosted', 'ExtPlatformSaleApproved', 'ExtPlatformFeesIncurred', 'ExtPlatformFeeAccrued'],
                },
            },
            select: {
                id: true,
                documentId: true,
                eventType: true,
                status: true,
                journalEntryId: true,
            },
        })
        const journalIds = [...new Set([
            ...rawEvents.flatMap((event) => event.journalEntryId ? [event.journalEntryId] : []),
            ...transactionRefs.flatMap((row) => row.settlementJournalEntryId ? [row.settlementJournalEntryId] : []),
        ])]
        const journals = journalIds.length
            ? await this.prisma.ficoJournalEntry?.findMany({
                  where: { id: { in: journalIds }, companyId: { in: [...new Set(transactionRefs.map((row) => row.companyId).filter(Boolean))] } },
                  select: { id: true, status: true },
              }) ?? []
            : []
        const journalStatus = new Map(journals.map((journal) => [journal.id, journal.status]))
        const events = rawEvents.map((event) => ({
            ...event,
            journalStatus: event.journalEntryId ? journalStatus.get(event.journalEntryId) ?? null : null,
        }))
        const byOrder = new Map<string, typeof events>()
        for (const event of events) {
            const orderId =
                issueToOrder.get(event.documentId) ?? event.documentId
            const group = byOrder.get(orderId) ?? []
            group.push(event)
            byOrder.set(orderId, group)
        }
        for (const transaction of transactionRefs) {
            const group = byOrder.get(transaction.id) ?? []
            const confirmationFeeEventIds = new Set((transaction.feeSnapshots ?? [])
                .filter((fee) => fee.recognitionPolicy === 'AT_CONFIRMATION')
                .map((fee) => fee.accountingEventId)
                .filter((id): id is string => Boolean(id)))
            const requiredEvents = group.filter((event) =>
                !['ExtPlatformFeesIncurred', 'ExtPlatformFeeAccrued'].includes(event.eventType) || confirmationFeeEventIds.has(event.id),
            )
            const stage = ['SHIPPED', 'DELIVERED', 'COMPLETED'].includes(transaction.status)
            const policy = transaction.salesSource?.revenueRecognitionPolicy ?? 'ON_DELIVERY'
            const revenue =
                (policy === 'ON_SHIPMENT' && stage) ||
                (policy === 'ON_DELIVERY' && ['DELIVERED', 'COMPLETED'].includes(transaction.status)) ||
                (policy === 'ON_COMPLETION' && transaction.status === 'COMPLETED')
            const resolvedStatus = extPlatformAccountingStatus('NOT_POSTED', requiredEvents, {
                revenue,
                cogs: transaction.isCompanyInventory && stage,
                fees: revenue && (transaction.feeSnapshots ?? []).some((fee) => fee.estimatedAmount.gt(0) && fee.recognitionPolicy === 'AT_CONFIRMATION'),
            })
            statuses.set(transaction.id, resolvedStatus)
            if (transaction.accountingStatus && transaction.companyId && transaction.accountingStatus !== resolvedStatus && this.prisma.sdExtPlatformTransaction?.updateMany) {
                await this.prisma.sdExtPlatformTransaction.updateMany({
                    where: { id: transaction.id, companyId: transaction.companyId, accountingStatus: transaction.accountingStatus },
                    data: { accountingStatus: resolvedStatus },
                })
            }
        }
        return statuses
    }

    private async refreshAccountingStatus(transactionId: string) {
        const tx = await this.prisma.sdExtPlatformTransaction.findUnique({
            where: { id: transactionId },
            select: { accountingStatus: true },
        })
        if (!tx) return false
        const statuses = await this.accountingStatusesFor([transactionId])
        const actual = statuses.get(transactionId)
        if (!actual || actual === tx.accountingStatus) return false
        await this.prisma.sdExtPlatformTransaction.update({
            where: { id: transactionId },
            data: { accountingStatus: actual },
        })
        return true
    }

    @OnEvent('accounting.event.status.changed')
    async onAccountingEventStatusChanged(event: {
        documentType: string
        documentId: string
    }) {
        let transactionId: string | null = null
        if (event.documentType === EXT_GI_SOURCE || event.documentType === 'EXT_PLATFORM_SALE') {
            transactionId = event.documentId
        } else if (event.documentType === 'GOODS_ISSUE') {
            const issue = await this.prisma.mmGoodsIssue.findUnique({
                where: { id: event.documentId },
                select: {
                    sourceDocumentType: true,
                    sourceDocumentId: true,
                    packageId: true,
                },
            })
            if (issue?.sourceDocumentType === EXT_GI_SOURCE) {
                transactionId = issue.sourceDocumentId
            } else if (issue?.packageId) {
                const transaction =
                    await this.prisma.sdExtPlatformTransaction.findFirst({
                        where: { packageId: issue.packageId },
                        select: { id: true },
                    })
                transactionId = transaction?.id ?? null
            }
        }
        if (transactionId) await this.refreshAccountingStatus(transactionId)
    }

    /** MM goods issues per transaction, for display. */
    private async goodsIssuesFor(transactionIds: string[]) {
        if (!transactionIds.length)
            return new Map<
                string,
                Array<{ documentNumber: string; status: string }>
            >()
        const transactionRefs = this.prisma.sdExtPlatformTransaction?.findMany
            ? await this.prisma.sdExtPlatformTransaction.findMany({
                  where: { id: { in: transactionIds } },
                  select: { id: true, packageId: true },
              })
            : []
        const transactionByPackage = new Map(
            transactionRefs
                .filter((transaction) => transaction.packageId)
                .map((transaction) => [transaction.packageId!, transaction.id]),
        )
        const packageIds = [...transactionByPackage.keys()]
        const issues = await this.prisma.mmGoodsIssue.findMany({
            where: {
                OR: [
                    {
                        sourceDocumentType: EXT_GI_SOURCE,
                        sourceDocumentId: { in: transactionIds },
                    },
                    ...(packageIds.length
                        ? [{ packageId: { in: packageIds } }]
                        : []),
                ],
            },
            orderBy: { createdAt: 'asc' },
            select: {
                sourceDocumentType: true,
                sourceDocumentId: true,
                packageId: true,
                documentNumber: true,
                status: true,
            },
        })
        const map = new Map<
            string,
            Array<{ documentNumber: string; status: string }>
        >()
        for (const gi of issues) {
            const transactionId =
                gi.sourceDocumentType === EXT_GI_SOURCE
                    ? gi.sourceDocumentId
                    : gi.packageId
                      ? transactionByPackage.get(gi.packageId)
                      : null
            if (!transactionId) continue
            const list = map.get(transactionId) ?? []
            list.push({ documentNumber: gi.documentNumber, status: gi.status })
            map.set(transactionId, list)
        }
        return map
    }

    async delete(id: string) {
        const existing = await this.prisma.sdExtPlatformTransaction.findUnique({
            where: { id },
        })
        if (!existing) throw new NotFoundException('Transaction not found.')
        if (existing.status !== 'DRAFT') {
            throw new BadRequestException(
                'Only DRAFT transactions can be deleted.',
            )
        }
        await this.prisma.sdExtPlatformTransaction.delete({ where: { id } })
        return { deleted: true }
    }

    // ─── Reporting aggregate ─────────────────────────────────────

    async reportSummary(query: ListExtPlatformTransactionsQueryDto) {
        const where: Prisma.SdExtPlatformTransactionWhereInput = {}
        if (query.companyId) where.companyId = query.companyId
        if (query.salesSourceId) where.salesSourceId = query.salesSourceId
        if (query.branchId) where.branchId = query.branchId
        if (query.status) where.status = query.status
        if (query.fulfillmentStatus)
            where.fulfillmentStatus = query.fulfillmentStatus
        if (query.from || query.to) {
            where.transactionDate = {}
            if (query.from) where.transactionDate.gte = new Date(query.from)
            if (query.to) where.transactionDate.lte = new Date(query.to)
        }
        // Exclude cancelled from totals
        if (!query.status) {
            where.status = { not: 'CANCELLED' }
        }

        const agg = await this.prisma.sdExtPlatformTransaction.aggregate({
            where,
            _sum: {
                subtotal: true,
                discountTotal: true,
                taxTotal: true,
                grandTotal: true,
                platformFees: true,
            },
            _count: true,
        })

        // Per-source breakdown
        const bySource = await this.prisma.sdExtPlatformTransaction.groupBy({
            by: ['salesSourceId'],
            where,
            _sum: {
                grandTotal: true,
                taxTotal: true,
                discountTotal: true,
                platformFees: true,
            },
            _count: true,
        })

        // Enrich source names
        const sources = await this.prisma.sdSalesSource.findMany()
        const sourceMap = Object.fromEntries(sources.map((s) => [s.id, s]))

        // Tax breakdown from lines
        const taxBreakdown = await this.prisma.$queryRaw<
            Array<{
                tax_classification: string | null
                taxable_amount: Prisma.Decimal | null
                tax_amount: Prisma.Decimal | null
                exempt_amount: Prisma.Decimal | null
                zero_rated_amount: Prisma.Decimal | null
            }>
        >(Prisma.sql`
            SELECT
                l."taxClassification" AS tax_classification,
                SUM(l."taxableAmount") AS taxable_amount,
                SUM(l."taxAmount") AS tax_amount,
                SUM(l."exemptAmount") AS exempt_amount,
                SUM(l."zeroRatedAmount") AS zero_rated_amount
            FROM "sd_ext_platform_transaction_lines" l
            JOIN "sd_ext_platform_transactions" t ON t."id" = l."transactionId"
            WHERE t."status" != 'CANCELLED'
                ${query.companyId ? Prisma.sql`AND t."companyId" = ${query.companyId}` : Prisma.empty}
                ${query.salesSourceId ? Prisma.sql`AND t."salesSourceId" = ${query.salesSourceId}` : Prisma.empty}
                ${query.from ? Prisma.sql`AND t."transactionDate" >= ${new Date(query.from)}` : Prisma.empty}
                ${query.to ? Prisma.sql`AND t."transactionDate" <= ${new Date(query.to)}` : Prisma.empty}
            GROUP BY l."taxClassification"
        `)

        return {
            totalTransactions: agg._count,
            totalSales: Number(agg._sum.grandTotal ?? 0),
            totalSubtotal: Number(agg._sum.subtotal ?? 0),
            totalDiscount: Number(agg._sum.discountTotal ?? 0),
            totalTax: Number(agg._sum.taxTotal ?? 0),
            totalPlatformFees: Number(agg._sum.platformFees ?? 0),
            netSettlement:
                Number(agg._sum.grandTotal ?? 0) -
                Number(agg._sum.platformFees ?? 0),
            bySource: bySource.map((row) => ({
                salesSourceId: row.salesSourceId,
                salesSourceCode: sourceMap[row.salesSourceId]?.code ?? '',
                salesSourceName: sourceMap[row.salesSourceId]?.name ?? '',
                transactions: row._count,
                totalSales: Number(row._sum.grandTotal ?? 0),
                totalTax: Number(row._sum.taxTotal ?? 0),
                totalDiscount: Number(row._sum.discountTotal ?? 0),
                platformFees: Number(row._sum.platformFees ?? 0),
            })),
            taxBreakdown: taxBreakdown.map((row) => ({
                taxClassification: row.tax_classification ?? 'UNKNOWN',
                taxableAmount: Number(row.taxable_amount ?? 0),
                taxAmount: Number(row.tax_amount ?? 0),
                exemptAmount: Number(row.exempt_amount ?? 0),
                zeroRatedAmount: Number(row.zero_rated_amount ?? 0),
            })),
        }
    }

    /** Runs SD tax determination for the entry form without saving anything. */
    async preview(
        dto: PreviewExtPlatformTransactionDto,
        user?: AuthRequestUser | string,
    ) {
        let links = await this.linkCatalogLines(dto.lines, dto.companyId)
        const toLinked = () =>
            dto.lines.flatMap((line, i) => {
                const result = links[i]
                return 'link' in result
                    ? [
                          {
                              ...line,
                              ...result.link,
                              lineNumber: result.lineNumber,
                          },
                      ]
                    : []
            })
        if (dto.isCompanyInventory ?? true) {
            const stockErrors = await this.stockErrors(toLinked(), {
                companyId: dto.companyId,
                branchId: dto.branchId,
                warehouseId: dto.warehouseId,
            })
            links = links.map((result) => {
                const error = stockErrors.get(result.lineNumber)
                return error ? { lineNumber: result.lineNumber, error } : result
            })
        }
        const linked = await this.applyExternalPlatformPricing(
            toLinked(),
            dto.salesSourceId,
            dto.shopId,
            dto.companyId,
            dto.transactionDate,
            user,
        )
        const lines = await this.computeLines(
            linked,
            dto.companyId,
            dto.transactionDate,
            dto.salesSourceId,
        )
        const byNumber = new Map(lines.map((l) => [l.lineNumber, l]))
        const sum = (pick: (l: (typeof lines)[number]) => Prisma.Decimal) =>
            lines.reduce((s, l) => s.plus(pick(l)), new Decimal(0))
        const grandTotal = sum((l) => l.grossAmount)
        const feeResolution = await this.resolveTransactionFees(
            dto.salesSourceId,
            dto.shopId,
            dto.transactionDate,
            lines,
            dto.platformFees,
            dto.companyId,
        )
        const platformFees = feeResolution.amount

        return {
            // One entry per requested line, in order; unlinked lines carry `error` and no amounts.
            lines: links.map((result) => {
                const l = byNumber.get(result.lineNumber)
                if ('error' in result || !l) {
                    return {
                        lineNumber: result.lineNumber,
                        error:
                            'error' in result
                                ? result.error
                                : 'Unable to resolve line.',
                    }
                }
                return {
                    lineNumber: l.lineNumber,
                    materialId: l.materialId,
                    materialCode: l.materialCode,
                    unitPrice: l.unitPrice.toNumber(),
                    originalSrp: l.originalSrp?.toNumber() ?? null,
                    configuredPlatformPrice:
                        l.configuredPlatformPrice?.toNumber() ?? null,
                    pricingSource: l.pricingSource ?? 'DEFAULT_SRP',
                    manualOverrideReason: l.manualOverrideReason ?? null,
                    taxClassification: l.taxClassification,
                    taxCode: l.taxCode,
                    taxRate: l.taxRate.toNumber(),
                    calculationMethod: l.taxCode ? l.calculationMethod : null,
                    lineSubtotal: l.lineSubtotal.toNumber(),
                    taxableAmount: l.taxableAmount.toNumber(),
                    taxAmount: l.taxAmount.toNumber(),
                    exemptAmount: l.exemptAmount.toNumber(),
                    zeroRatedAmount: l.zeroRatedAmount.toNumber(),
                    netAmount: l.netAmount.toNumber(),
                    grossAmount: l.grossAmount.toNumber(),
                }
            }),
            totals: {
                grossSales: sum((l) => l.quantity.mul(l.unitPrice)).toNumber(),
                discount: sum((l) => l.discount).toNumber(),
                taxableSales: sum((l) => l.taxableAmount).toNumber(),
                vatAmount: sum((l) => l.taxAmount).toNumber(),
                exemptSales: sum((l) => l.exemptAmount).toNumber(),
                zeroRatedSales: sum((l) => l.zeroRatedAmount).toNumber(),
                taxUnconfiguredSales: sum((l) =>
                    !l.taxClassification ||
                    (l.taxClassification !== 'NON_VAT' && !l.taxCodeId)
                        ? l.netAmount
                        : new Decimal(0),
                ).toNumber(),
                nonTaxableSales: sum((l) =>
                    l.taxClassification === 'NON_VAT'
                        ? l.netAmount
                        : new Decimal(0),
                ).toNumber(),
                netAmount: sum((l) => l.netAmount).toNumber(),
                grandTotal: grandTotal.toNumber(),
                platformFees: platformFees.toNumber(),
                netSettlement: grandTotal.minus(platformFees).toNumber(),
                ...(feeResolution.breakdown.length
                    ? {
                          platformFeesSource: feeResolution.source,
                          feeBreakdown: feeResolution.breakdown.map((fee) => ({
                              ...fee,
                              rate: fee.rate.toNumber(),
                              fixedAmount: fee.fixedAmount.toNumber(),
                              estimatedAmount: fee.estimatedAmount.toNumber(),
                              taxAmount: fee.taxAmount.toNumber(),
                              taxRate: fee.taxRate.toNumber(),
                          })),
                      }
                    : {}),
            },
            profitability: await this.buildProfitabilityPreview(
                lines,
                grandTotal,
                platformFees,
            ),
        }
    }

    private async buildProfitabilityPreview(
        lines: Array<{ materialId: string; quantity: Prisma.Decimal }>,
        grandTotal: Prisma.Decimal,
        platformFees: Prisma.Decimal,
    ) {
        const materialIds = [...new Set(lines.map((l) => l.materialId))]
        const materials = materialIds.length
            ? await this.prisma.mmMaterial.findMany({
                  where: { id: { in: materialIds } },
                  select: { id: true, standardCost: true },
              })
            : []
        const costByMaterial = new Map(
            materials.map((m) => [m.id, new Decimal(m.standardCost ?? 0)]),
        )
        const inventoryCost = lines.reduce(
            (sum, line) =>
                sum.plus(
                    (costByMaterial.get(line.materialId) ?? new Decimal(0)).mul(
                        line.quantity,
                    ),
                ),
            new Decimal(0),
        )
        const grossProfit = grandTotal.minus(inventoryCost)
        const expectedPayout = grandTotal.minus(platformFees)
        const contributionAfterFees = grossProfit.minus(platformFees)
        const contributionMarginPct = grandTotal.gt(0)
            ? contributionAfterFees.div(grandTotal).mul(100)
            : new Decimal(0)
        return {
            inventoryCost: inventoryCost.toNumber(),
            grossProfit: grossProfit.toNumber(),
            platformFees: platformFees.toNumber(),
            expectedPayout: expectedPayout.toNumber(),
            contributionAfterFees: contributionAfterFees.toNumber(),
            contributionMarginPct: contributionMarginPct.toNumber(),
            negativeProfitWarning: contributionAfterFees.lt(0),
        }
    }

    /** Re-snapshot line tax from current MM material + FICO before confirm/approve. */
    private async refreshTransactionLinesTaxFromMaterial(
        transactionId: string,
    ): Promise<void> {
        const tx = await this.prisma.sdExtPlatformTransaction.findUnique({
            where: { id: transactionId },
            include: {
                lines: { orderBy: { lineNumber: 'asc' } },
            },
        })
        if (!tx?.lines.length) return

        const txDate = tx.transactionDate.toISOString().slice(0, 10)
        const catalogLines: CatalogLine[] = tx.lines.map((line) => ({
            lineNumber: line.lineNumber,
            productId: line.productId ?? line.materialId,
            variantId: line.variantId ?? null,
            quantity: Number(line.quantity),
            unitPrice: Number(line.unitPrice),
            originalSrp: line.originalSrp ?? undefined,
            configuredPlatformPrice: line.configuredPlatformPrice ?? undefined,
            pricingSource: line.pricingSource,
            manualOverrideReason: line.manualOverrideReason ?? undefined,
            discount: Number(line.discount),
            uomId: line.uomId ?? undefined,
            description: line.description ?? undefined,
            batchNumber: line.batchNumber ?? undefined,
            lotNumber: line.lotNumber ?? undefined,
            expiryDate: line.expiryDate
                ? line.expiryDate.toISOString().slice(0, 10)
                : undefined,
            productName: line.productName ?? line.materialName ?? 'Item',
            variantName: line.variantName,
            productSku: line.sku ?? line.materialCode ?? '',
            materialId: line.materialId,
            variantBarcode: line.barcode,
        }))

        const lines = await this.computeLines(
            catalogLines,
            tx.companyId,
            txDate,
            tx.salesSourceId,
            true,
        )
        const totals = headerTotals(lines)

        await this.prisma.$transaction(async (db) => {
            await db.sdExtPlatformTransactionLine.deleteMany({
                where: { transactionId },
            })
            await db.sdExtPlatformTransaction.update({
                where: { id: transactionId },
                data: {
                    subtotal: totals.subtotal,
                    discountTotal: totals.discountTotal,
                    taxTotal: totals.taxTotal,
                    grandTotal: totals.grandTotal,
                    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- computeLines → Prisma create shape
                    lines: { create: lines as any },
                },
            })
        })
    }

    private async assertTaxConfiguredForApproval(transactionId: string) {
        const tx = await this.prisma.sdExtPlatformTransaction.findUnique({
            where: { id: transactionId },
            select: { salesSourceId: true },
        })
        if (!tx) return
        const channelTax = await this.saleTax.resolveExtPlatformPolicy(
            tx.salesSourceId,
        )
        if (!channelTax.requireMaterialTax) return

        const lines = await this.prisma.sdExtPlatformTransactionLine.findMany({
            where: { transactionId },
            select: {
                lineNumber: true,
                materialCode: true,
                productName: true,
                taxClassification: true,
                taxCodeId: true,
            },
        })
        const unconfigured = lines.filter(
            (line) => !line.taxClassification || !line.taxCodeId,
        )
        if (!unconfigured.length) return
        const refs = unconfigured
            .map(
                (line) =>
                    `line ${line.lineNumber} (${line.productName ?? line.materialCode ?? 'item'})`,
            )
            .join(', ')
        throw new BadRequestException(
            `Tax is not configured for: ${refs}. Set tax classification and FICO tax code on the MM material before approval.`,
        )
    }

    private async assertUniqueRef(
        salesSourceId: string,
        companyId: string,
        shopId: string | null | undefined,
        externalOrderRef: string | null | undefined,
        excludeId?: string,
    ) {
        const ref = externalOrderRef?.trim()
        if (!ref) return
        const dup = await this.prisma.sdExtPlatformTransaction.findFirst({
            where: shopId
                ? { shopId, companyId, externalOrderRef: ref }
                : { shopId: null, salesSourceId, companyId, externalOrderRef: ref },
            select: { id: true, transactionNumber: true },
        })
        if (dup && dup.id !== excludeId) {
            throw new ConflictException(
                `External reference "${ref}" is already recorded as ${dup.transactionNumber} for this source and company.`,
            )
        }
    }

    // ─── Stock (MM availability via the POS / storefront ATP path) ───

    /** Live availability per requested catalog item, in request order. */
    async stockFor(
        items: Array<{ productId: string; variantId?: string | null }>,
        scope?: ExtStockScope,
    ) {
        const products = await this.prisma.sdProduct.findMany({
            where: { id: { in: [...new Set(items.map((i) => i.productId))] } },
            select: { id: true, sku: true, divisionId: true },
        })
        const productById = new Map(products.map((p) => [p.id, p]))
        const result: StockRow[] = items.map((i) => ({
            productId: i.productId,
            variantId: i.variantId ?? null,
            materialId: null,
            availableQuantity: 0,
            state: 'OUT_OF_STOCK',
            primaryBatchNumber: null,
            primaryLotNumber: null,
            primaryProductExpiry: null,
            barcode: null,
        }))

        const indexesByDivision = new Map<string, number[]>()
        items.forEach((item, index) => {
            const product = productById.get(item.productId)
            if (!product) return
            const list = indexesByDivision.get(product.divisionId) ?? []
            list.push(index)
            indexesByDivision.set(product.divisionId, list)
        })
        for (const [divisionId, indexes] of indexesByDivision) {
            for (
                let start = 0;
                start < indexes.length;
                start += STOCK_BATCH_SIZE
            ) {
                const chunk = indexes.slice(start, start + STOCK_BATCH_SIZE)
                const rows = await this.products.getStorefrontAvailabilityBatch(
                    divisionId,
                    chunk.map((index) => ({
                        sku: productById.get(items[index].productId)!.sku,
                        variantId: items[index].variantId ?? null,
                    })),
                    this.availability,
                )
                rows.forEach((row, k) => {
                    result[chunk[k]].materialId = row.materialId ?? null
                    result[chunk[k]].availableQuantity = row.availableQuantity
                    result[chunk[k]].state = row.state
                    result[chunk[k]].primaryBatchNumber =
                        row.primaryBatchNumber ?? null
                    result[chunk[k]].primaryLotNumber =
                        row.primaryLotNumber ?? null
                    result[chunk[k]].primaryProductExpiry =
                        row.primaryProductExpiry ?? null
                    result[chunk[k]].barcode = row.barcode ?? null
                })
            }
        }

        if (scope?.companyId) {
            try {
                const warehouseId = await this.resolveWarehouseId(
                    scope.companyId,
                    scope.warehouseId,
                    scope.branchId,
                )
                const materialIds = [
                    ...new Set(
                        result
                            .map((row) => row.materialId)
                            .filter((id): id is string => Boolean(id)),
                    ),
                ]
                if (materialIds.length) {
                    const ledgers =
                        await this.availability.getWarehouseMaterialLedgerBatch(
                            scope.companyId,
                            warehouseId,
                            materialIds,
                        )
                    for (const row of result) {
                        if (!row.materialId) continue
                        const ledger = ledgers.get(row.materialId)
                        const available = ledger?.availableQty ?? 0
                        row.availableQuantity = available
                        if (row.state !== 'NON_INVENTORY' && row.state !== 'NOT_MAPPED') {
                            row.state = available > 0 ? 'IN_STOCK' : 'OUT_OF_STOCK'
                        }
                    }
                }
            } catch {
                // Keep company-wide figures when fulfillment warehouse is unknown.
            }
        }

        return result
    }

    /**
     * Company-owned sales cannot exceed MM availability. Quantities of the same
     * item on several lines are summed. Returns an error per offending line.
     */
    private async stockErrors(
        lines: Array<{
            lineNumber: number
            productId: string
            variantId: string | null
            quantity: number
            productName: string
            materialId?: string | null
            batchNumber?: string | null
            lotNumber?: string | null
        }>,
        scope?: ExtStockScope,
    ): Promise<Map<number, string>> {
        const errors = new Map<number, string>()
        if (!lines.length) return errors

        if (scope?.companyId) {
            const warehouseId = await this.resolveWarehouseId(
                scope.companyId,
                scope.warehouseId,
                scope.branchId,
            )
            for (const line of lines) {
                if (!line.materialId) continue
                const check =
                    await this.availability.assertWarehouseMaterialAvailable({
                        companyId: scope.companyId,
                        warehouseId,
                        materialId: line.materialId,
                        quantity: line.quantity,
                    })
                if (!check.ok) {
                    errors.set(
                        line.lineNumber,
                        check.available <= 0
                            ? `${line.productName} is out of stock in the fulfillment warehouse. Choose third-party inventory if applicable.`
                            : `Only ${check.available} of ${line.productName} available in the fulfillment warehouse (${line.quantity} entered).`,
                    )
                }
            }
            return errors
        }

        const stock = await this.stockFor(lines)
        const requested = new Map<string, number>()
        lines.forEach((l) => {
            const key = `${l.productId}:${l.variantId ?? ''}`
            requested.set(key, (requested.get(key) ?? 0) + l.quantity)
        })
        lines.forEach((l, i) => {
            const { state, availableQuantity } = stock[i]
            if (state === 'NON_INVENTORY' || state === 'NOT_MAPPED') return
            const total =
                requested.get(`${l.productId}:${l.variantId ?? ''}`) ??
                l.quantity
            if (total > availableQuantity) {
                errors.set(
                    l.lineNumber,
                    availableQuantity <= 0
                        ? `${l.productName} is out of stock. Choose third-party stock if someone else's inventory was sold.`
                        : `Only ${availableQuantity} of ${l.productName} in stock (${total} entered).`,
                )
            }
        })
        return errors
    }

    // ─── Catalog → material link ─────────────────────────────────

    /**
     * Each line is an SD Product Catalog item. Its MM material comes from the
     * sold variant, else the product–material assignment (same order as POS).
     * Failures are returned per line so the entry form can flag the row.
     */
    private async linkCatalogLines(
        dtoLines: ExtPlatformTransactionLineDto[],
        companyId: string,
    ): Promise<LinkResult[]> {
        const products = await this.prisma.sdProduct.findMany({
            where: {
                id: { in: [...new Set(dtoLines.map((l) => l.productId))] },
            },
            select: {
                id: true,
                sku: true,
                name: true,
                category: true,
                divisionId: true,
                status: true,
                productConfig: true,
                defaultVariantId: true,
                price: true,
            },
        })
        const productById = new Map(products.map((p) => [p.id, p]))
        const variantIds = [
            ...new Set([
                ...dtoLines.flatMap((l) => (l.variantId ? [l.variantId] : [])),
                ...products.flatMap((p) =>
                    p.defaultVariantId ? [p.defaultVariantId] : [],
                ),
            ]),
        ]
        const variants = variantIds.length
            ? await this.prisma.sdProductVariant.findMany({
                  where: { id: { in: variantIds } },
                  select: {
                      id: true,
                      productId: true,
                      variantName: true,
                      sku: true,
                      price: true,
                      materialId: true,
                      barcode: true,
                  },
              })
            : []
        const variantById = new Map(variants.map((v) => [v.id, v]))

        return Promise.all(
            dtoLines.map(async (line, idx): Promise<LinkResult> => {
                const lineNumber = idx + 1
                const fail = (error: string): LinkResult => ({
                    lineNumber,
                    error,
                })
                const product = productById.get(line.productId)
                if (!product)
                    return fail(
                        `Line ${lineNumber}: product not found in Product Catalog.`,
                    )
                if (product.status !== 'ACTIVE') {
                    return fail(
                        `${product.name} is ${product.status.toLowerCase()} in Product Catalog.`,
                    )
                }
                const variant = line.variantId
                    ? variantById.get(line.variantId)
                    : undefined
                if (line.variantId && variant?.productId !== product.id) {
                    return fail(
                        `${product.name}: the selected variant does not belong to this product.`,
                    )
                }
                if (!variant && product.productConfig === 'VARIABLE') {
                    return fail(`Select a variant for ${product.name}.`)
                }
                const defaultVariant =
                    !variant && product.defaultVariantId
                        ? variantById.get(product.defaultVariantId)
                        : undefined

                let materialId =
                    variant?.materialId ?? defaultVariant?.materialId ?? null
                if (!materialId) {
                    try {
                        const resolved =
                            await this.materialResolution.resolveMaterialForProduct(
                                {
                                    productId: product.id,
                                    companyId,
                                    channel: 'EXT_PLATFORM',
                                    divisionId: product.divisionId,
                                },
                            )
                        materialId = resolved.materialId
                    } catch (err) {
                        if (!(err instanceof SdMmIntegrationException))
                            throw err
                        if (
                            err.code ===
                            SD_MM_ERROR.PRODUCT_MATERIAL_MAPPING_MISSING
                        ) {
                            return fail(
                                `${product.name} has no MM material assigned. Link it in Product Catalog first.`,
                            )
                        }
                        if (err.code === SD_MM_ERROR.NON_INVENTORY_PRODUCT) {
                            return fail(
                                `${product.name} is a service / non-stock product with no MM material, so its tax cannot be determined.`,
                            )
                        }
                        return fail(`${product.name}: ${err.message}`)
                    }
                }

                return {
                    lineNumber,
                    link: {
                        productId: product.id,
                        variantId: variant?.id ?? null,
                        productSku: variant?.sku ?? product.sku,
                        productName: product.name,
                        productCategory: product.category,
                        variantName: variant?.variantName ?? null,
                        originalSrp:
                            variant?.price ??
                            defaultVariant?.price ??
                            product.price,
                        materialId,
                        variantBarcode:
                            variant?.barcode?.trim() ||
                            defaultVariant?.barcode?.trim() ||
                            null,
                    },
                }
            }),
        )
    }

    /** Strict path for saving: every line must link to a material. */
    private async resolveLines(
        dtoLines: ExtPlatformTransactionLineDto[],
        companyId: string,
        transactionDate: string,
        checkStock: boolean,
        salesSourceId?: string,
        shopId?: string,
        user?: AuthRequestUser | string,
        stockScope?: ExtStockScope,
    ) {
        const links = await this.linkCatalogLines(dtoLines, companyId)
        const failed = links.find((l): l is LinkFailure => 'error' in l)
        if (failed) throw new BadRequestException(failed.error)
        const linked = dtoLines.map((line, i) => ({
            ...line,
            ...(links[i] as LinkSuccess).link,
            lineNumber: i + 1,
        }))
        const priced = await this.applyExternalPlatformPricing(
            linked,
            salesSourceId,
            shopId,
            companyId,
            transactionDate,
            user,
        )
        if (checkStock) {
            const scope = stockScope?.companyId
                ? stockScope
                : { companyId, branchId: stockScope?.branchId, warehouseId: stockScope?.warehouseId }
            const [stockError] = (
                await this.stockErrors(priced, scope)
            ).values()
            if (stockError) throw new BadRequestException(stockError)
        }
        return this.computeLines(
            priced,
            companyId,
            transactionDate,
            salesSourceId,
            true,
        )
    }

    // ─── Tax determination for lines ─────────────────────────────

    /**
     * Snapshot each line's tax config from its MM material, run FICO tax
     * calculation, and return the full line data ready for Prisma create.
     */
    /**
     * External-platform price priority is local to this flow:
     * manual override → shop product price → shop default → catalog SRP. POS and normal
     * SD pricing never call this resolver.
     */
    private async applyExternalPlatformPricing(
        lines: Array<CatalogLine>,
        salesSourceId: string | undefined,
        shopId: string | undefined,
        companyId: string,
        transactionDate: string,
        user?: AuthRequestUser | string,
    ) {
        const configured = this.externalPlatformPricing
            ? await this.externalPlatformPricing.resolveForLines(
                  salesSourceId,
                  shopId,
                  companyId,
                  transactionDate,
                  lines.map((line) => ({
                      productId: line.productId,
                      variantId: line.variantId,
                      originalSrp: line.originalSrp ?? new Decimal(0),
                  })),
              )
            : new Map<
                  string,
                  {
                      price: Prisma.Decimal
                      configured: Prisma.Decimal | null
                      source: string
                      ruleId: string | null
                      templateId: string | null
                      templateVersion: number | null
                      templateName: string | null
                  }
              >()
        const hasManualOverride = lines.some(
            (line) => line.unitPrice !== undefined && line.unitPrice !== null,
        )
        const actorId = typeof user === 'string' ? user : user?.id
        if (hasManualOverride && this.permissions && actorId) {
            await this.permissions.assertPermission(
                { userId: actorId },
                'sd.ext-platform-sales',
                'update',
            )
        }

        return lines.map((line) => {
            const manualPrice = line.unitPrice
            const manual = manualPrice !== undefined && manualPrice !== null
            const configuredRow = configured.get(
                ExternalPlatformPricingService.lineKey(line.productId, line.variantId),
            )
            const configuredPrice = configuredRow?.configured ?? null
            const finalPrice = manual
                ? manualPrice
                : (configuredRow?.price ?? line.originalSrp ?? new Decimal(0))
            const price = new Decimal(finalPrice)
            if (!price.isFinite() || price.lt(0)) {
                throw new BadRequestException(
                    `Line ${line.lineNumber} (${line.productName}): selling price must be zero or greater.`,
                )
            }
            const manualOverrideReason = line.manualOverrideReason?.trim() || ''
            return {
                ...line,
                unitPrice: price,
                originalSrp: line.originalSrp,
                configuredPlatformPrice: configuredPrice,
                pricingRuleId: manual ? null : (configuredRow?.ruleId ?? null),
                pricingTemplateId: manual ? null : (configuredRow?.templateId ?? null),
                pricingTemplateVersion: manual ? null : (configuredRow?.templateVersion ?? null),
                pricingTemplateName: manual ? null : (configuredRow?.templateName ?? null),
                pricingSource: manual
                    ? 'MANUAL_OVERRIDE'
                    : (configuredRow?.source ?? 'DEFAULT_SRP'),
                manualOverrideReason: manual
                    ? manualOverrideReason || null
                    : null,
            }
        })
    }

    private async resolveTransactionFees(
        salesSourceId: string | undefined,
        shopId: string | undefined,
        transactionDate: string,
        lines: Array<{
            lineNumber: number
            productId: string | null
            productCategory?: string | null
            quantity: Prisma.Decimal | number
            unitPrice: Prisma.Decimal | number
            lineSubtotal: Prisma.Decimal | number
            grossAmount: Prisma.Decimal | number
        }>,
        explicitAmount?: number,
        companyId?: string,
    ) {
        const inputLines = lines.map((line) => ({
            lineNumber: line.lineNumber,
            productId: line.productId ?? '',
            productCategory: line.productCategory ?? null,
            quantity: new Decimal(line.quantity),
            unitPrice: new Decimal(line.unitPrice),
            lineSubtotal: new Decimal(line.lineSubtotal),
            grossAmount: new Decimal(line.grossAmount),
        }))
        const configured: ResolvedExternalPlatformFees = this
            .externalPlatformConfiguration
            ? await this.externalPlatformConfiguration.resolveFees(
                  salesSourceId,
                  shopId,
                  transactionDate,
                  inputLines,
                  companyId,
              )
            : { total: new Decimal(0), breakdown: [] }
        if (explicitAmount !== undefined) {
            const amount = new Decimal(explicitAmount)
            if (!amount.isFinite() || amount.lt(0)) {
                throw new BadRequestException(
                    'Platform fees must be zero or greater.',
                )
            }
            return {
                amount,
                source: 'MANUAL',
                breakdown: this.externalPlatformConfiguration
                    ? [
                          {
                              sourceRuleId: null,
                              sourceTemplateId: null,
                              sourceTemplateVersion: null,
                              sourceTemplateName: null,
                              lineNumber: null,
                              productId: null,
                              code: 'MANUAL_TOTAL',
                              name: 'Manual platform deductions',
                              classification: 'OTHER',
                              calculationMethod: 'FIXED_AMOUNT',
                              calculationBasis: 'ORDER_SUBTOTAL',
                              applicationScope: 'PER_ORDER',
                              rate: new Decimal(0),
                              fixedAmount: amount,
                              estimatedAmount: amount,
                              taxAmount: new Decimal(0),
                              taxTreatment: 'NONE',
                              taxRate: new Decimal(0),
                              glAccountId: null,
                              glAccountCode: null,
                              configurationVersion: 1,
                              companyId: companyId ?? null,
                              calculationBase: new Decimal(0),
                              offsetDeterminationKey: 'CUSTOMER_RECON',
                              offsetAccountId: null,
                              offsetAccountCode: null,
                              taxCodeId: null,
                              taxCalculationMethod: 'TAX_EXCLUSIVE',
                              recognitionPolicy: 'AT_SETTLEMENT',
                              recognitionMode: 'CONFIRMED',
                              settlementDeductible: true,
                          },
                      ]
                    : [],
            }
        }
        return {
            amount: configured.total,
            source: configured.breakdown.length ? 'CONFIGURED' : 'NONE',
            breakdown: configured.breakdown,
        }
    }

    /** Freeze the effective fee configuration and calculations at confirmation. */
    private async refreshTransactionFeeSnapshots(transactionId: string) {
        const tx = await this.prisma.sdExtPlatformTransaction.findUnique({
            where: { id: transactionId },
            select: {
                id: true,
                companyId: true,
                salesSourceId: true,
                shopId: true,
                transactionDate: true,
                platformFees: true,
                platformFeesSource: true,
                lines: {
                    select: {
                        lineNumber: true,
                        productId: true,
                        quantity: true,
                        unitPrice: true,
                        lineSubtotal: true,
                        grossAmount: true,
                    },
                },
            },
        })
        if (!tx) throw new NotFoundException('Transaction not found.')
        if (!Array.isArray(tx.lines)) return
        const date = tx.transactionDate.toISOString().slice(0, 10)
        const resolution = await this.resolveTransactionFees(
            tx.salesSourceId,
            tx.shopId ?? undefined,
            date,
            tx.lines.map((line) => ({
                ...line,
                productId: line.productId ?? '',
            })),
            tx.platformFeesSource === 'MANUAL'
                ? Number(tx.platformFees)
                : undefined,
            tx.companyId,
        )
        await this.prisma.sdExtPlatformTransaction.update({
            where: { id: transactionId },
            data: {
                platformFees: resolution.amount,
                platformFeesSource: resolution.source,
                feeSnapshots: {
                    deleteMany: {},
                    create: resolution.breakdown.map((fee) =>
                        this.feeSnapshotCreate(fee),
                    ),
                },
            },
        })
    }

    private feeSnapshotCreate(
        fee: ResolvedExternalPlatformFees['breakdown'][number],
    ) {
        return {
            sourceRuleId: fee.sourceRuleId,
            sourceTemplateId: fee.sourceTemplateId,
            sourceTemplateVersion: fee.sourceTemplateVersion,
            sourceTemplateName: fee.sourceTemplateName,
            lineNumber: fee.lineNumber,
            productId: fee.productId,
            code: fee.code,
            name: fee.name,
            classification: fee.classification,
            calculationMethod: fee.calculationMethod,
            calculationBasis: fee.calculationBasis,
            applicationScope: fee.applicationScope,
            rate: fee.rate,
            fixedAmount: fee.fixedAmount,
            estimatedAmount: fee.estimatedAmount,
            taxAmount: fee.taxAmount,
            taxTreatment: fee.taxTreatment,
            taxRate: fee.taxRate,
            glAccountId: fee.glAccountId,
            glAccountCode: fee.glAccountCode,
            configurationVersion: fee.configurationVersion,
            companyId: fee.companyId,
            calculationBase: fee.calculationBase,
            offsetDeterminationKey: fee.offsetDeterminationKey,
            offsetAccountId: fee.offsetAccountId,
            offsetAccountCode: fee.offsetAccountCode,
            taxCodeId: fee.taxCodeId,
            taxCalculationMethod: fee.taxCalculationMethod,
            recognitionPolicy: fee.recognitionPolicy,
            recognitionMode: fee.recognitionMode,
            settlementDeductible: fee.settlementDeductible,
        }
    }

    private async computeLines(
        dtoLines: CatalogLine[],
        companyId: string,
        transactionDate: string,
        salesSourceId?: string,
        createMissingBatches = false,
    ) {
        const channelTax = salesSourceId
            ? await this.saleTax.resolveExtPlatformPolicy(salesSourceId)
            : { policy: 'FOLLOW_MATERIAL' as const, requireMaterialTax: true }
        const materialIds = dtoLines.map((l) => l.materialId)
        const materials = await this.prisma.mmMaterial.findMany({
            where: { id: { in: materialIds }, deletedAt: null },
            include: {
                taxCode: { include: { taxRates: true } },
                baseUom: { select: { id: true, code: true, name: true } },
                salesUom: { select: { id: true, code: true, name: true } },
            },
        })
        const materialMap = Object.fromEntries(materials.map((m) => [m.id, m]))
        // Barcode snapshot: the sold variant's barcode, else the material's primary MM barcode.
        const mmBarcodes = await this.products.primaryMaterialBarcodes(
            dtoLines.filter((l) => !l.variantBarcode).map((l) => l.materialId),
            companyId,
        )

        // The FICO rate in force on the sale date applies, so backdated entries keep historical rates.
        const rateDate = taxDateOnly(transactionDate) ?? taxTodayUtc()

        return Promise.all(
            dtoLines.map(async (line) => {
                const mat = materialMap[line.materialId]
                if (!mat) {
                    throw new BadRequestException(
                        `${line.productName}: its MM material is missing or deleted.`,
                    )
                }

                const qty = new Decimal(line.quantity)
                if (line.unitPrice === undefined) {
                    throw new BadRequestException(
                        `Line ${line.lineNumber} (${line.productName}): selling price could not be resolved.`,
                    )
                }
                const price = new Decimal(line.unitPrice)
                const discount = new Decimal(line.discount ?? 0)
                const lineSubtotal = qty.mul(price).minus(discount)
                if (lineSubtotal.lt(0)) {
                    throw new BadRequestException(
                        `Line ${line.lineNumber} (${line.productName}): discount exceeds the line amount.`,
                    )
                }

                // Tax determination from material's FICO tax code
                type FullTaxCode = TaxCodeLike & {
                    taxCategory?: string | null
                    calculationMethod?: string | null
                    rateUnit?: string | null
                    roundingMethod?: string | null
                    roundingLevel?: string | null
                    decimalPrecision?: number | null
                    isRecoverable?: boolean | null
                    taxRates?: Array<{
                        rate: unknown
                        rateUnit?: string | null
                        effectiveFrom: Date | string
                        effectiveTo?: Date | string | null
                        status?: string | null
                    }>
                }
                const taxCode = mat.taxCode as FullTaxCode | null

                let taxClassification = mat.taxClassification || null
                const taxCodeStr = taxCode?.code ?? null
                const taxCodeId = mat.taxCodeId ?? null
                let taxRate = new Decimal(0)
                let calculationMethod =
                    mat.priceTaxTreatment === 'VAT_INCLUSIVE'
                        ? 'TAX_INCLUSIVE'
                        : 'TAX_EXCLUSIVE'
                let taxableAmount = new Decimal(0)
                let taxAmount = new Decimal(0)
                let exemptAmount = new Decimal(0)
                let zeroRatedAmount = new Decimal(0)
                let netAmount = lineSubtotal
                let grossAmount = lineSubtotal

                if (
                    channelTax.requireMaterialTax &&
                    (!taxCode || !taxClassification)
                ) {
                    throw new BadRequestException(
                        `${line.productName}: tax classification and an active FICO tax code are required for this sales channel. Configure the MM material tax data before continuing.`,
                    )
                }
                if (
                    taxClassification &&
                    !['VATABLE', 'VAT_EXEMPT', 'ZERO_RATED', 'NON_VAT'].includes(taxClassification)
                ) {
                    throw new BadRequestException(
                        `${line.productName}: unsupported tax classification ${taxClassification}.`,
                    )
                }

                if (channelTax.policy === 'NON_VAT_OUTPUT') {
                    taxClassification = 'NON_VAT'
                    // NON_VAT is a separate channel classification. Keep it
                    // out of the VAT-exempt bucket so tax reports cannot count
                    // the same sale in both categories.
                    netAmount = lineSubtotal
                    grossAmount = lineSubtotal
                } else if (taxCode && taxClassification) {
                    const rate = resolveCurrentTaxRate(taxCode, rateDate)
                    if (taxClassification === 'VATABLE' && !rate) {
                        throw new BadRequestException(
                            `${line.productName}: no active tax rate is configured for ${taxCode.code} on ${rateDate.toISOString().slice(0, 10)}.`,
                        )
                    }
                    const rateValue = rate
                        ? new Decimal(String(rate.rate))
                        : new Decimal(0)

                    const calcInput: TaxCalculationInput = {
                        taxCodeId: taxCode.id,
                        taxCode: taxCode.code,
                        companyId,
                        taxType: taxCode.taxType,
                        calculationMethod:
                            taxCode.calculationMethod ?? calculationMethod,
                        roundingMethod: taxCode.roundingMethod ?? 'HALF_UP',
                        roundingLevel: taxCode.roundingLevel ?? 'PER_LINE_ITEM',
                        decimalPrecision: taxCode.decimalPrecision ?? 2,
                        isRecoverable: taxCode.isRecoverable ?? true,
                        rate: rate
                            ? {
                                  rate: rateValue,
                                  rateUnit: rate.rateUnit ?? 'PERCENTAGE',
                              }
                            : null,
                        amount: lineSubtotal,
                        transactionDate,
                        transactionType: 'EXT_PLATFORM_SALE',
                    }

                    const result = this.taxCalc.calculate(calcInput)
                    taxRate = new Decimal(result.taxRate)
                    calculationMethod = result.calculationMethod
                    taxAmount = new Decimal(result.taxAmount)
                    netAmount = new Decimal(result.netAmount)
                    grossAmount = new Decimal(result.grossAmount)

                    if (
                        taxClassification === 'VATABLE' ||
                        result.classification === 'STANDARD'
                    ) {
                        taxableAmount = netAmount
                    } else if (
                        taxClassification === 'VAT_EXEMPT' ||
                        result.classification === 'EXEMPT'
                    ) {
                        exemptAmount = netAmount
                    } else if (
                        taxClassification === 'ZERO_RATED' ||
                        result.classification === 'ZERO_RATED'
                    ) {
                        zeroRatedAmount = netAmount
                    }
                } else {
                    throw new BadRequestException(
                        `${line.productName}: tax treatment could not be determined. Configure a valid transaction or material tax treatment.`,
                    )
                }

                const uomId = line.uomId || mat.salesUom?.id || mat.baseUomId

                // A blank choice stays blank so reservation and picking can
                // allocate unbatched on-hand. An entered batch/lot is matched
                // to the material, and on save a missing one is created there.
                // The sale line keeps batchId empty so ATP is not pinned to a
                // batch that may not hold the physical stock.
                const tracking = await this.resolveExternalLineTracking(
                    mat.id,
                    line.batchNumber,
                    line.lotNumber,
                    createMissingBatches,
                )
                const enteredExpiry = line.expiryDate?.trim()
                    ? parseCalendarDateString(line.expiryDate.trim())
                    : null
                if (
                    createMissingBatches &&
                    tracking.batchId &&
                    enteredExpiry &&
                    !tracking.expiryDate
                ) {
                    await this.prisma.mmBatch.update({
                        where: { id: tracking.batchId },
                        data: { expiryDate: enteredExpiry },
                    })
                }

                const expiryDate = await resolveSellableProductExpiry(
                    this.prisma,
                    {
                        materialId: mat.id,
                        companyId,
                        variantId: line.variantId ?? null,
                        lineOverride: line.expiryDate?.trim() || null,
                    },
                )

                return {
                    lineNumber: line.lineNumber,
                    productId: line.productId,
                    variantId: line.variantId,
                    productName: line.productName,
                    variantName: line.variantName,
                    materialId: mat.id,
                    materialCode: mat.materialCode,
                    materialName: mat.materialName,
                    sku: line.productSku,
                    description:
                        line.description ||
                        (line.variantName
                            ? `${line.productName} — ${line.variantName}`
                            : line.productName),
                    quantity: qty,
                    uomId,
                    unitPrice: price,
                    originalSrp: line.originalSrp ?? null,
                    configuredPlatformPrice:
                        line.configuredPlatformPrice ?? null,
                    pricingRuleId: line.pricingRuleId ?? null,
                    pricingTemplateId: line.pricingTemplateId ?? null,
                    pricingTemplateVersion: line.pricingTemplateVersion ?? null,
                    pricingTemplateName: line.pricingTemplateName ?? null,
                    pricingSource: line.pricingSource ?? 'DEFAULT_SRP',
                    manualOverrideReason: line.manualOverrideReason ?? null,
                    discount,
                    lineSubtotal,
                    taxClassification,
                    taxCodeId,
                    taxCode: taxCodeStr,
                    taxRate,
                    calculationMethod,
                    taxableAmount,
                    taxAmount,
                    exemptAmount,
                    zeroRatedAmount,
                    netAmount,
                    grossAmount,
                    batchId: null,
                    batchNumber: tracking.batchNumber,
                    lotNumber: tracking.lotNumber,
                    expiryDate,
                    barcode:
                        line.variantBarcode ?? mmBarcodes.get(mat.id) ?? null,
                }
            }),
        )
    }

    /**
     * Match an entered batch or lot to the material. Saving creates the MM
     * batch when the material does not have it yet. Preview only looks up,
     * so typing a new number does not block tax and price.
     */
    private async resolveExternalLineTracking(
        materialId: string,
        rawBatch?: string | null,
        rawLot?: string | null,
        createIfMissing = false,
    ) {
        const rawBatchValue = rawBatch?.trim() || null
        const rawLotValue = rawLot?.trim() || null
        if (!rawBatchValue && !rawLotValue) {
            return {
                batchId: null,
                batchNumber: null,
                lotNumber: null,
                expiryDate: null,
            }
        }

        const found = await ensureMaterialBatch(
            this.prisma,
            materialId,
            rawBatchValue,
            rawLotValue,
            { create: createIfMissing },
        )
        if (found) return found

        const batchNumber = rawBatchValue
            ? formatTrackingNumber(rawBatchValue)
            : null
        const lotNumber = rawLotValue
            ? formatTrackingNumber(rawLotValue)
            : null
        return {
            batchId: null,
            batchNumber: batchNumber ?? lotNumber,
            lotNumber,
            expiryDate: null,
        }
    }

    private async nextTransactionNumber(): Promise<string> {
        const result = await this.prisma.$queryRaw<[{ nextval: bigint }]>(
            Prisma.sql`SELECT nextval('sd_ext_platform_tx_number_seq')`,
        )
        const seq = Number(result[0].nextval)
        return `EPT-${String(seq).padStart(6, '0')}`
    }
}
