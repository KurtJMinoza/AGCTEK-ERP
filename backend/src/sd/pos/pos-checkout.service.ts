import {
    BadRequestException,
    ConflictException,
    Injectable,
    Logger,
    NotFoundException,
    Optional,
} from '@nestjs/common'
import { FicoArCreditCheckService } from '../../fico/fico-ar-credit-check.service'
import { FicoAccountsReceivableService } from '../../fico/fico-accounts-receivable.service'
import { Prisma } from '@prisma/client'
import { Decimal } from '@prisma/client/runtime/library'
import { PrismaService } from '../../prisma/prisma.service'
import { GoodsIssueService } from '../../mm/stock-ops/goods-issue.service'
import { AllocationEngineService } from '../../mm/inventory/reservation-allocation/allocation-engine.service'
import { buildMaterialTaxProjection } from '../../mm/materials/material-tax'
import { SalesOrderService } from '../sales-order.service'
import { DiscountResolutionService } from '../discount/discount-resolution.service'
import { MaterialResolutionService } from '../material-resolution.service'
import { SdEventEmitterService } from '../sd-event-emitter.service'
import { SD_EVENTS } from '../sd-event.types'
import { PosSessionService } from './pos-session.service'
import { PosCustomerService } from './pos-customer.service'
import { PosPaymentMethodService } from './pos-payment-method.service'
import {
    POS_CHARGE_PAYMENT_METHOD,
    assertChargeAllowed,
    resolveChargeDueDate,
} from './pos-charge'
import { isValidCapturedTender, setDynamicMethodCodes } from './pos-tender'
import {
    allocateTenders,
    allocatePartialTenders,
    resolvePosOrderPaymentStatus,
    type PosTender,
    type PosTenderInput,
} from './pos-tender'
import { POS_TENDER_SETTLEMENT_STATUS } from './pos.constants'
import type { PosCheckoutDto, PosQuoteDto } from './dto/pos.dto'
import {
    SdSaleTaxResolutionService,
    applyNonVatOutputToPosLine,
} from '../sd-sale-tax-resolution.service'
import {
    assertPosBusinessDateNotFuture,
    parsePosBusinessDate,
    resolvePosTransactionDate,
} from './pos-business-date'

const round2 = (value: number) =>
    Math.round((value + Number.EPSILON) * 100) / 100

/** Barcode, brand, category and cost of the MM material behind an order line. */
const MATERIAL_BARCODE_INCLUDE = {
    select: {
        brand: true,
        standardCost: true,
        materialCategory: { select: { name: true } },
        barcodes: { select: { barcodeValue: true, isPrimary: true } },
    },
} as const

type ResolvedLine = {
    sku: string
    variantId?: string
    variantName?: string
    description?: string
    quantity: number
    unitPrice: number
    lineTotal: number
    listUnitPrice: number
    discountAmount: number
    discountCode: string | null
    discountName: string | null
    materialId: string | null
    taxClassification: string | null
    taxCode: string | null
    taxRate: number
    taxTreatment: string | null
    taxIncluded: number
    taxAdded: number
    taxWarning: string | null
}

export type PosReceipt = {
    receiptNumber: string
    salesOrderId: string
    orderNumber: string
    status: string
    completedAt: string
    /** Commercial / business date of the sale (may differ from completedAt when backdated). */
    transactionDate?: string | null
    branchId: string
    posSessionId: string | null
    cashierUserId: string | null
    /** Full name of the cashier (receipt "Prepared By"); null when unknown. */
    cashierName?: string | null
    customerId: string
    customerName: string | null
    /** Set when the sale was voided. */
    voidedAt?: string | null
    voidReason?: string | null
    voidedBy?: string | null
    /** SALE for a completed sale, VOID for the reversal transaction that follows it. */
    transactionType?: 'SALE' | 'VOID'
    /** Number of the void transaction that reversed this sale. */
    voidTransactionNumber?: string | null
    /** Receipt number of the sale that a void transaction reversed. */
    originalReceiptNumber?: string | null
    lines: Array<{
        sku: string
        description: string | null
        variantName: string | null
        /** Scannable barcode of the line (variant, else MM material). */
        barcode: string | null
        /** MM material category name (receipt Category column). */
        category: string | null
        /** MM material brand (receipt Brand column). */
        brand: string | null
        /** Product image snapshot of the sold line. */
        imageUrl: string | null
        quantity: number
        unitPrice: number
        lineTotal: number
        /** MM material standard cost (display / margin); 0 when unmapped. */
        unitCost: number
        /** Catalog unit price before the automatic template discount. */
        listUnitPrice: number
        /** Absolute discount per unit at sale time. */
        discountAmount: number
        discountCode: string | null
        discountName: string | null
        /** VATABLE | VAT_EXEMPT | ZERO_RATED; null when the material has no tax setup. */
        taxClassification: string | null
        taxCode: string | null
        taxRate: number
        taxIncluded: number
        taxAdded: number
    }>
    subtotal: number
    /** Total product/category template reduction across all receipt lines. */
    lineDiscountAmount: number
    /** Cashier-entered transaction-level reduction. */
    discountAmount: number
    /** VAT added on top of VAT-exclusive prices (part of the total). */
    taxAmount: number
    /** VAT already inside VAT-inclusive prices. */
    taxIncludedAmount: number
    /** BIR receipt breakdown, from the VAT frozen on the order lines. */
    vatableSales: number
    vatAmount: number
    vatExemptSales: number
    zeroRatedSales: number
    /** Items whose material has no tax setup (no VAT computed). */
    nonVatSales: number
    total: number
    tendered: number
    change: number
    tenders: Array<{
        method: string
        amount: number
        tenderAmount: number
        changeAmount: number
        referenceNumber: string | null
        employeeName?: string | null
        status: string
        verificationStatus: string
    }>
    warnings: string[]
    /** Partial payment fields (null for full-payment sales). */
    paymentMode: string | null
    downPaymentType: string | null
    downPaymentPct: number | null
    downPaymentAmount: number | null
    outstandingBalance: number
    dueDate: string | null
    /** Paid | Partially Paid | Unpaid | PARTIALLY_PAID (legacy) — never blank. */
    paymentStatus: string
    /** Payment remarks entered at Take Payment. */
    remarks: string | null
    /** Selling company printed in the receipt header (null when unknown). */
    business: PosReceiptBusiness | null
}

/** Legal entity of the sale, shown in the receipt header. */
export type PosReceiptBusiness = {
    name: string
    address: string
    tin: string
    logoUrl: string | null
}

const RECEIPT_COMPANY_SELECT = {
    name: true,
    address: true,
    tin: true,
    logoUrl: true,
    receiptLogoUrl: true,
} as const

export function toReceiptBusiness(
    company:
        | {
              name?: string | null
              address?: string | null
              tin?: string | null
              logoUrl?: string | null
              receiptLogoUrl?: string | null
          }
        | null
        | undefined,
): PosReceiptBusiness | null {
    const name = company?.name?.trim()
    if (!company || !name) return null
    return {
        name,
        address: company.address?.trim() ?? '',
        tin: company.tin?.trim() ?? '',
        // The receipt has its own logo; the company logo is the fallback.
        logoUrl:
            company.receiptLogoUrl?.trim() || company.logoUrl?.trim() || null,
    }
}

/**
 * Retail POS checkout completion.
 *
 * One sale moves through: server-side price/total verification and ATP
 * (SD), tender capture (SD), the MM goods issue (MM inventory engine) and
 * the cashier shift. Every step is idempotent, so a repeated checkout of the
 * same cart never posts inventory twice.
 */
@Injectable()
export class PosCheckoutService {
    private readonly logger = new Logger(PosCheckoutService.name)

    constructor(
        private readonly prisma: PrismaService,
        private readonly salesOrders: SalesOrderService,
        private readonly sessions: PosSessionService,
        private readonly materials: MaterialResolutionService,
        private readonly discounts: DiscountResolutionService,
        private readonly goodsIssue: GoodsIssueService,
        private readonly sdEvents: SdEventEmitterService,
        private readonly customers: PosCustomerService,
        private readonly paymentMethods: PosPaymentMethodService,
        @Optional() private readonly arCreditCheck?: FicoArCreditCheckService,
        @Optional() private readonly saleTax?: SdSaleTaxResolutionService,
        @Optional() private readonly accountsReceivable?: FicoAccountsReceivableService,
        @Optional() private readonly allocations?: AllocationEngineService,
    ) {}

    /** Ensure allocateTenders knows about admin-added payment methods. */
    private async syncMethodCodes() {
        const methods = await this.paymentMethods.list(true)
        setDynamicMethodCodes(methods.map((m) => m.code))
    }

    /**
     * Amount due of a running cart: the server prices the lines, applies the
     * transaction discount and the MM tax configuration. The terminal quotes
     * the cart before the tender screen so the cashier collects the amount the
     * checkout will ask for.
     */
    async quote(dto: PosQuoteDto, actor?: { role: string } | null) {
        await this.discounts.assertResellerHeaderDiscount({
            companyId: dto.companyId,
            customerId: dto.customerId,
            discountAmount: dto.discountAmount,
            actor: actor ?? null,
        })
        const lines = await this.resolveLines(
            dto.divisionId,
            dto.lines,
            dto.companyId,
            dto.branchId,
            dto.customerId,
        )
        const subtotal = round2(
            lines.reduce((sum, line) => sum + line.lineTotal, 0),
        )
        const lineDiscountAmount = round2(
            lines.reduce(
                (sum, line) => sum + line.discountAmount * line.quantity,
                0,
            ),
        )
        const discountAmount = round2(dto.discountAmount ?? 0)
        if (discountAmount > subtotal) {
            throw new BadRequestException(
                'The discount cannot exceed the cart subtotal.',
            )
        }
        const taxIncludedAmount = round2(
            lines.reduce((sum, line) => sum + line.taxIncluded, 0),
        )
        const taxAmount = round2(
            lines.reduce((sum, line) => sum + line.taxAdded, 0),
        )
        const total = round2(subtotal - discountAmount + taxAmount)

        return {
            subtotal,
            lineDiscountAmount,
            discountAmount,
            taxAmount,
            taxIncludedAmount,
            total,
            lines: lines.map((line) => ({
                sku: line.sku,
                variantId: line.variantId ?? null,
                description: line.description ?? line.sku,
                variantName: line.variantName ?? null,
                quantity: line.quantity,
                unitPrice: line.unitPrice,
                lineTotal: line.lineTotal,
                listUnitPrice: line.listUnitPrice,
                discountAmount: line.discountAmount,
                discountCode: line.discountCode,
                discountName: line.discountName,
                taxRate: line.taxRate,
                taxTreatment: line.taxTreatment,
                taxIncluded: line.taxIncluded,
                taxAdded: line.taxAdded,
            })),
            warnings: lines
                .map((line) => line.taxWarning)
                .filter((warning): warning is string => Boolean(warning)),
        }
    }

    /** The receipt of an existing POS sale (reprint, transaction history). */
    async receiptFor(orderId: string): Promise<PosReceipt> {
        const order = await this.prisma.sdSalesOrder.findFirst({
            where: { id: orderId, channel: 'POS' },
            include: {
                lines: { include: { material: MATERIAL_BARCODE_INCLUDE } },
                payments: true,
                company: { select: RECEIPT_COMPANY_SELECT },
            },
        })
        if (!order) throw new NotFoundException('Sale not found')
        return this.withCashierName(
            this.receipt(order as never, order.payments),
        )
    }

    /**
     * Full names ("First Last", else the login name) of the users that served
     * the given sales, by user id. A failed lookup never blocks the receipt:
     * the "Prepared By" line is simply left without a name.
     */
    private async cashierNames(
        ids: Array<string | null | undefined>,
    ): Promise<Map<string, string>> {
        const unique = [
            ...new Set(ids.filter((id): id is string => Boolean(id))),
        ]
        const names = new Map<string, string>()
        if (!unique.length) return names
        try {
            const users = await this.prisma.user.findMany({
                where: { id: { in: unique } },
                select: {
                    id: true,
                    firstName: true,
                    lastName: true,
                    userName: true,
                },
            })
            for (const user of users) {
                const fullName = [user.firstName, user.lastName]
                    .map((part) => part.trim())
                    .filter(Boolean)
                    .join(' ')
                names.set(user.id, fullName || user.userName)
            }
        } catch (error) {
            this.logger.warn(
                `Cashier name lookup failed: ${error instanceof Error ? error.message : String(error)}`,
            )
        }
        return names
    }

    private async withCashierName(receipt: PosReceipt): Promise<PosReceipt> {
        const names = await this.cashierNames([receipt.cashierUserId])
        return {
            ...receipt,
            cashierName: names.get(receipt.cashierUserId ?? '') ?? null,
        }
    }

    /**
     * Adds the selling company and the cashier's full name to a receipt built
     * from an order that was not loaded with them.
     */
    private async withBusiness(receipt: PosReceipt): Promise<PosReceipt> {
        return this.withCashierName(await this.withCompany(receipt))
    }

    /**
     * Adds the selling company to a receipt built from an order that was not
     * loaded with it. A failed lookup never blocks the receipt: the print
     * layout falls back to the brand name.
     */
    private async withCompany(receipt: PosReceipt): Promise<PosReceipt> {
        if (receipt.business) return receipt
        try {
            const row = await this.prisma.sdSalesOrder.findUnique({
                where: { id: receipt.salesOrderId },
                select: { company: { select: RECEIPT_COMPANY_SELECT } },
            })
            return { ...receipt, business: toReceiptBusiness(row?.company) }
        } catch (error) {
            this.logger.warn(
                `Receipt header lookup failed for ${receipt.receiptNumber}: ${error instanceof Error ? error.message : String(error)}`,
            )
            return receipt
        }
    }

    /** The POS sales of a branch, newest first (transaction history). */
    async listReceipts(args: {
        companyId?: string | null
        branchId?: string | null
        limit?: number
    }): Promise<PosReceipt[]> {
        const orders = await this.prisma.sdSalesOrder.findMany({
            where: {
                channel: 'POS',
                ...(args.companyId ? { companyId: args.companyId } : {}),
                ...(args.branchId ? { branchId: args.branchId } : {}),
            },
            include: {
                lines: { include: { material: MATERIAL_BARCODE_INCLUDE } },
                payments: true,
                voidTransaction: true,
                company: { select: RECEIPT_COMPANY_SELECT },
            },
            orderBy: { createdAt: 'desc' },
            take: Math.min(args.limit ?? 50, 200),
        })
        // The history is a ledger: a void is its own transaction, so it follows
        // the completed sale it reversed. The sale keeps its void stamp.
        const names = await this.cashierNames(
            orders.map((order) => order.cashierUserId),
        )
        return orders.flatMap((order) => {
            const sale = {
                ...this.receipt(order as never, order.payments),
                cashierName: names.get(order.cashierUserId ?? '') ?? null,
            }
            if (!order.voidTransaction) return [sale]
            return [
                {
                    ...sale,
                    transactionType: 'SALE' as const,
                    voidTransactionNumber: order.voidTransaction.voidNumber,
                },
                {
                    ...sale,
                    receiptNumber: order.voidTransaction.voidNumber,
                    originalReceiptNumber: sale.receiptNumber,
                    transactionType: 'VOID' as const,
                    voidTransactionNumber: order.voidTransaction.voidNumber,
                    status: 'VOID',
                    completedAt: order.voidTransaction.createdAt.toISOString(),
                    total: Number(order.voidTransaction.amount),
                    tendered: 0,
                    change: 0,
                    tenders: [],
                    lines: [],
                    warnings: [],
                },
            ]
        })
    }

    async complete(
        dto: PosCheckoutDto,
        actor?: { role: string } | null,
    ): Promise<PosReceipt> {
        const companyId = dto.companyId?.trim() || null
        if (!companyId) {
            throw new BadRequestException(
                'The terminal needs a company scope (the branch of the register).',
            )
        }
        // The terminal sells without a shift ceremony: the register shift is
        // opened on demand with a 0 float and can be closed at the end of the day.
        const session = dto.posSessionId
            ? await this.sessions.requireOpen(dto.posSessionId)
            : await this.sessions.ensureOpen({
                  companyId,
                  branchId: dto.branchId,
                  terminalCode: dto.terminalCode?.trim() || 'POS-01',
                  cashierUserId:
                      dto.cashierUserId?.trim() ||
                      dto.createdBy?.trim() ||
                      'POS',
              })
        const sellingCompanyId = session.companyId?.trim() || ''
        const sellingBranchId = session.branchId?.trim() || ''
        if (!sellingCompanyId || !sellingBranchId) {
            throw new BadRequestException(
                'The open register shift needs a company and a branch before the sale can be completed.',
            )
        }

        // A repeated checkout of the same cart returns the sale that exists.
        const existing = await this.prisma.sdSalesOrder.findUnique({
            where: { idempotencyKey: dto.idempotencyKey },
            include: {
                lines: { include: { material: MATERIAL_BARCODE_INCLUDE } },
                payments: true,
            },
        })
        if (existing) {
            // A checkout that failed after the order existed is resumed, not
            // returned as a half-finished sale.
            if (existing.status === 'COMPLETED') {
                return this.withBusiness(
                    this.receipt(existing, existing.payments ?? []),
                )
            }
            if (existing.status === 'CONFIRMED') {
                return this.finalizeStagedOrder(
                    existing.id,
                    dto.cashierUserId ?? dto.createdBy ?? null,
                )
            }
            throw new ConflictException(
                `This sale is ${existing.status} and cannot be completed.`,
            )
        }

        await this.discounts.assertResellerHeaderDiscount({
            companyId: sellingCompanyId,
            customerId: dto.customerId,
            discountAmount: dto.discountAmount,
            actor: actor ?? null,
        })
        const lines = await this.resolveLines(
            dto.divisionId,
            dto.lines,
            sellingCompanyId,
            sellingBranchId,
            dto.customerId,
        )
        const subtotal = round2(
            lines.reduce((sum, line) => sum + line.lineTotal, 0),
        )
        const discountAmount = round2(dto.discountAmount ?? 0)
        if (discountAmount > subtotal) {
            throw new BadRequestException(
                'The discount cannot exceed the cart subtotal.',
            )
        }
        const taxAmount = round2(
            lines.reduce((sum, line) => sum + line.taxAdded, 0),
        )
        const total = round2(subtotal - discountAmount + taxAmount)

        await this.syncMethodCodes()
        const enrichedTenders = await this.enrichSalaryTenders(
            dto.tenders ?? [],
        )

        // Determine payment mode
        if (dto.paymentMode === 'DEPOSIT') {
            throw new BadRequestException(
                'Use POST /sd/pos/deposits for customer deposits — no sale revenue is posted.',
            )
        }
        const isCharge = dto.paymentMode === 'CHARGE'
        const isDownPayment = dto.paymentMode === 'DOWN_PAYMENT'
        const wantsSplit =
            !isCharge &&
            (dto.paymentMode === 'SPLIT' ||
                (!isDownPayment && (dto.tenders?.length ?? 0) > 1))
        if (wantsSplit && (dto.tenders?.length ?? 0) < 2) {
            throw new BadRequestException(
                'Split payment requires at least two payment methods (for example Cash + GCash).',
            )
        }
        let tenders: PosTender[]
        let change: number
        let outstandingBalance = 0
        // Charge (pay later): validated before anything is created.
        let chargeDueDate: Date | null = null

        if (isCharge) {
            if (enrichedTenders.length > 0) {
                throw new BadRequestException(
                    'A charge sale takes no payment now. Use a down payment to pay part of the total at the register.',
                )
            }
            if (total <= 0) {
                throw new BadRequestException(
                    'The sale has no payable amount to charge.',
                )
            }
            chargeDueDate = resolveChargeDueDate(dto.dueDate)
            tenders = []
            change = 0
            outstandingBalance = total
        } else if (isDownPayment) {
            // Compute effective down-payment amount
            let dpAmount = round2(dto.downPaymentAmount ?? 0)
            if (dto.downPaymentType === 'PERCENTAGE' && dto.downPaymentPct) {
                dpAmount = round2((total * dto.downPaymentPct) / 100)
            }
            if (dpAmount <= 0 || dpAmount > total + 0.005) {
                throw new BadRequestException(
                    'The down payment must be between ₱0.01 and the order total.',
                )
            }
            if (
                dto.downPaymentType !== 'PERCENTAGE' &&
                dpAmount >= total - 0.005
            ) {
                throw new BadRequestException(
                    `The down payment (₱${dpAmount.toFixed(2)}) must be less than the order total (₱${total.toFixed(2)}). Use Full Payment to settle the whole amount.`,
                )
            }
            const result = allocatePartialTenders(
                total,
                dpAmount,
                enrichedTenders,
            )
            tenders = result.tenders
            change = result.change
            outstandingBalance = result.outstandingBalance
        } else {
            const result = allocateTenders(total, enrichedTenders)
            tenders = result.tenders
            change = result.change
        }

        // Only verified paid tenders are received for accounting. Pending
        // e-wallet/bank/cheque evidence and salary deductions remain an
        // outstanding customer balance until an authorized collection event.
        const capturedInitialPayment = round2(
            tenders
                .filter((tender) => isValidCapturedTender(tender))
                .reduce((sum, tender) => sum + tender.amount, 0),
        )
        const pendingTenderAmount = round2(
            tenders
                .filter((tender) => !isValidCapturedTender(tender))
                .reduce((sum, tender) => sum + tender.amount, 0),
        )
        if (!isCharge) {
            outstandingBalance = round2(total - capturedInitialPayment)
        }

        const warnings = lines
            .map((line) => line.taxWarning)
            .filter((warning): warning is string => Boolean(warning))

        // A customer typed at the register: the master record is created for a
        // first-time buyer so the next sale finds them in the customer list.
        const walkIn = !dto.customerId || dto.customerId === 'WALK-IN'
        const customer =
            walkIn && dto.customerName?.trim()
                ? await this.customers.resolveByName(
                      dto.customerName,
                      dto.createdBy,
                  )
                : null
        const customerId = customer?.id ?? dto.customerId
        const customerName = customer?.companyName ?? dto.customerName

        // Existing customer advances are liabilities until this sale is
        // recognized. Apply them automatically only when there is no pending
        // tender competing for the same amount; FICO validates and clears the
        // exact advance open item when the sale journal is posted.
        let advanceAppliedAmount = 0
        if (
            customerId &&
            customerId !== 'WALK-IN' &&
            pendingTenderAmount <= 0.005 &&
            outstandingBalance > 0.005 &&
            this.accountsReceivable
        ) {
            const availableAdvance =
                await this.accountsReceivable.getAvailableCustomerAdvance(
                    companyId,
                    customerId,
                )
            advanceAppliedAmount = round2(
                Math.min(outstandingBalance, availableAdvance),
            )
            outstandingBalance = round2(
                outstandingBalance - advanceAppliedAmount,
            )
        }

        // A charge sale needs a Customer Master customer; a CREDIT account is
        // held to its limit (open POS receivables + this sale).
        if (isCharge) {
            const chargeCustomer =
                customerId && customerId !== 'WALK-IN'
                    ? await this.prisma.sdCustomer.findUnique({
                          where: { id: customerId },
                          select: {
                              id: true,
                              customerAccountType: true,
                              creditLimit: true,
                          },
                      })
                    : null
            const exposure = chargeCustomer
                ? await this.prisma.sdPosReceivable.aggregate({
                      where: { customerId, status: 'OPEN' },
                      _sum: { balance: true },
                  })
                : null
            assertChargeAllowed({
                customer: chargeCustomer,
                total,
                openExposure: Number(exposure?._sum.balance ?? 0),
            })
            if (
                chargeCustomer?.customerAccountType === 'CREDIT' &&
                chargeCustomer.id &&
                companyId &&
                this.arCreditCheck
            ) {
                await this.arCreditCheck.assertWithinCreditLimit({
                    companyId,
                    customerId: chargeCustomer.id,
                    additionalExposure: total,
                    context: `POS charge sale`,
                })
            }
        }

        // Any amount not backed by a verified paid tender is a receivable. It
        // therefore needs an identifiable customer regardless of the selected
        // checkout mode.
        if (outstandingBalance > 0.005) {
            if (!customerId || customerId === 'WALK-IN') {
                throw new BadRequestException(
                    'An outstanding POS balance requires an identified customer. Select or create a customer before completing the sale.',
                )
            }
            const balanceCustomer = await this.prisma.sdCustomer.findUnique(
                {
                    where: { id: customerId },
                    select: { customerAccountType: true },
                },
            )
            if (
                companyId &&
                this.arCreditCheck &&
                balanceCustomer?.customerAccountType === 'CREDIT'
            ) {
                await this.arCreditCheck.assertWithinCreditLimit({
                    companyId,
                    customerId,
                    additionalExposure: outstandingBalance,
                    context: 'POS outstanding balance',
                })
            }
        }

        const salaryLoan = tenders.find(
            (tender) => tender.method === 'SALARY_LOAN',
        )
        const salaryLoanAmount = round2(
            tenders
                .filter((t) => t.method === 'SALARY_LOAN')
                .reduce((sum, t) => sum + t.amount, 0),
        )
        if (salaryLoan) {
            await this.assertEmployeeCredit(customerId, salaryLoanAmount)
        }

        const initialPayment = capturedInitialPayment

        const order = await this.salesOrders.createRetail({
            channel: 'POS',
            idempotencyKey: dto.idempotencyKey,
            divisionId: dto.divisionId,
            companyId: sellingCompanyId,
            branchId: sellingBranchId,
            customerId,
            customerName: customerName ?? 'Walk-in customer',
            lines: lines.map((line) => ({
                sku: line.sku,
                variantId: line.variantId,
                variantName: line.variantName,
                description: line.description ?? line.sku,
                quantity: line.quantity,
                unitPrice: line.unitPrice,
                lineTotal: line.lineTotal,
            })),
            subtotal,
            discountAmount,
            shippingAmount: 0,
            taxAmount,
            totalAmount: total,
            paymentReceived: round2(initialPayment + change),
            deferCompletion: true,
            // Let createRetail accept paymentReceived < totalAmount when this
            // checkout is a down payment with an outstanding balance.
            allowPartialPayment: outstandingBalance > 0.005,
            // Charge sale: nothing is collected now; the total is the receivable.
            chargeSale: isCharge,
            createdBy: dto.createdBy,
        }, null, actor ?? null)

        await this.saveLineTaxSnapshot(order.id, lines)

        // Mark a staged charge sale right away: a checkout that stops before
        // completion can then be resumed as a charge sale (it has no tender to
        // recognise it by).
        if (isCharge) {
            await this.prisma.sdSalesOrder.update({
                where: { id: order.id },
                data: {
                    paymentMethod: POS_CHARGE_PAYMENT_METHOD,
                    paymentStatus: 'Unpaid',
                    outstandingBalance: total,
                    dueDate: chargeDueDate,
                },
            })
        }

        const orderCompanyId = sellingCompanyId
        await this.recordTenders({
            orderId: order.id,
            companyId: orderCompanyId,
            customerId,
            sessionId: session.id,
            cashierUserId: dto.cashierUserId ?? null,
            tenders,
            idempotencyKey: dto.idempotencyKey,
        })

        const transactionDate = resolvePosTransactionDate(session.businessDate)

        // The money is captured; now deduct the stock through the MM engine.
        // Products are released immediately, even on partial payment.
        await this.postGoodsIssue(order, session, transactionDate)

        // Paid only when the sale is fully covered and every tender has settled.
        // Partially Paid = balance still due; Unpaid / Pending Verification otherwise.
        // A charge sale has collected nothing yet: Unpaid, not Partially Paid.
        const paymentStatus =
            advanceAppliedAmount > 0.005 && outstandingBalance <= 0.005
            ? 'Paid'
            : isCharge
              ? 'Unpaid'
              : outstandingBalance > 0.005
              ? pendingTenderAmount > 0.005
                  ? POS_TENDER_SETTLEMENT_STATUS.PENDING_VERIFICATION
                  : initialPayment > 0.005
                    ? 'Partially Paid'
                    : 'Unpaid'
              : resolvePosOrderPaymentStatus(tenders)

        const receiptNumber = await this.nextReceiptNumber(orderCompanyId)
        const dueDate = isCharge
            ? chargeDueDate
            : dto.dueDate
              ? new Date(dto.dueDate)
              : null
        const completed = await this.prisma.sdSalesOrder.update({
            where: { id: order.id },
            data: {
                status: 'COMPLETED',
                paymentMethod: isCharge
                    ? POS_CHARGE_PAYMENT_METHOD
                    : tenders.length > 1 || wantsSplit
                      ? 'SPLIT'
                      : tenders[0].method,
                paymentStatus,
                paymentReference: tenders[0]?.referenceNumber ?? null,
                paymentProvider: tenders[0]?.provider ?? null,
                changeAmount: change,
                taxAmount,
                posSessionId: session.id,
                cashierUserId: dto.cashierUserId ?? null,
                receiptNumber,
                outstandingBalance,
                dueDate,
                transactionDate,
                downPaymentType: isDownPayment
                    ? (dto.downPaymentType ?? null)
                    : null,
                downPaymentPct: isDownPayment
                    ? (dto.downPaymentPct ?? null)
                    : null,
                downPaymentAmount: isDownPayment
                    ? round2(initialPayment)
                    : null,
                notes: dto.remarks?.trim() || null,
            },
            include: {
                lines: { include: { material: MATERIAL_BARCODE_INCLUDE } },
                payments: true,
            },
        })

        // Create the receivable for a partial payment
        if (outstandingBalance > 0.005) {
            await this.prisma.sdPosReceivable.upsert({
                where: { salesOrderId: order.id },
                create: {
                    companyId: orderCompanyId,
                    salesOrderId: order.id,
                    customerId,
                    employeeId: salaryLoan?.employeeNumber ?? null,
                    originalAmount: outstandingBalance,
                    pendingAmount: pendingTenderAmount,
                    balance: outstandingBalance,
                    dueDate,
                },
                update: {},
            })
        }

        // Employee item-level loan tracking
        if (salaryLoanAmount > 0 && salaryLoan) {
            await this.consumeEmployeeCredit(customerId, salaryLoanAmount)
            await this.createEmployeeLoanItems({
                companyId: orderCompanyId,
                salesOrderId: order.id,
                customerId,
                employeeNumber: salaryLoan.employeeNumber ?? '',
                receiptNumber,
                loanAmount: salaryLoanAmount,
                lines,
            })
        }

        await this.sdEvents.emit(SD_EVENTS.POS_SALE_COMPLETED, {
            salesOrderId: completed.id,
            orderNumber: completed.orderNumber,
            receiptNumber,
            companyId: orderCompanyId,
            branchId: sellingBranchId,
            posSessionId: session.id,
            cashierUserId: dto.cashierUserId ?? null,
            customerId,
            currency: 'PHP',
            postingDate: transactionDate.toISOString(),
            transactionDate: transactionDate.toISOString(),
            subtotal: subtotal.toFixed(2),
            discountAmount: discountAmount.toFixed(2),
            taxAmount: taxAmount.toFixed(2),
            totalAmount: total.toFixed(2),
            outstandingBalance: outstandingBalance.toFixed(2),
            paymentStatus,
            advanceAppliedAmount: advanceAppliedAmount.toFixed(2),
            tenders: tenders.map((tender) => ({
                method: tender.method,
                amount: tender.amount.toFixed(2),
                tenderAmount: tender.tenderAmount.toFixed(2),
                changeAmount: tender.changeAmount.toFixed(2),
                status: tender.status,
                verificationStatus: tender.verificationStatus,
                referenceNumber: tender.referenceNumber,
            })),
            idempotencyKey: dto.idempotencyKey,
        })

        return this.withBusiness(
            this.receipt(completed, completed.payments ?? [], warnings),
        )
    }

    /**
     * Supervisor-only correction of a completed POS sale's commercial date.
     * Cascades documentDate (and draft GI postingDate) to linked MM/FICO docs.
     * Posted journal postingDate stays immutable — returned in linkedUpdates.
     */
    async correctTransactionDate(
        salesOrderId: string,
        dto: {
            transactionDate: string
            reason: string
            supervisorUserId: string
        },
    ) {
        const order = await this.prisma.sdSalesOrder.findUnique({
            where: { id: salesOrderId },
            select: {
                id: true,
                channel: true,
                status: true,
                voidedAt: true,
                transactionDate: true,
                originalTransactionDate: true,
                createdAt: true,
                orderNumber: true,
                receiptNumber: true,
                companyId: true,
            },
        })
        if (!order || order.channel !== 'POS') {
            throw new NotFoundException('POS sale not found.')
        }
        if (order.status !== 'COMPLETED' || order.voidedAt) {
            throw new BadRequestException(
                'Only completed, non-voided POS sales can have their transaction date corrected.',
            )
        }
        const reason = dto.reason?.trim()
        if (!reason) {
            throw new BadRequestException(
                'A supervisor reason is required to correct the transaction date.',
            )
        }
        if (!dto.supervisorUserId?.trim()) {
            throw new BadRequestException('Supervisor user id is required.')
        }
        const nextDate = parsePosBusinessDate(dto.transactionDate)
        if (!nextDate)
            throw new BadRequestException('Invalid transaction date.')
        assertPosBusinessDateNotFuture(nextDate)

        const previous =
            order.transactionDate ?? resolvePosTransactionDate(order.createdAt)

        const linkedUpdates: Array<{
            documentType: string
            documentId: string
            field: string
            status: 'UPDATED' | 'SKIPPED'
            detail: string
        }> = []

        await this.prisma.$transaction(async (tx) => {
            await tx.sdSalesOrder.update({
                where: { id: order.id },
                data: {
                    originalTransactionDate:
                        order.originalTransactionDate ?? previous,
                    transactionDate: nextDate,
                    transactionDateCorrectedAt: new Date(),
                    transactionDateCorrectedBy: dto.supervisorUserId.trim(),
                    transactionDateCorrectionReason: reason,
                },
            })
            linkedUpdates.push({
                documentType: 'SALES_ORDER',
                documentId: order.id,
                field: 'transactionDate',
                status: 'UPDATED',
                detail: `POS sale ${order.receiptNumber ?? order.orderNumber}`,
            })

            await tx.sdSalesOrderPayment.updateMany({
                where: {
                    salesOrderId: order.id,
                    transactionDate: { not: null },
                },
                data: { transactionDate: nextDate },
            })

            const issues = await tx.mmGoodsIssue.findMany({
                where: {
                    sourceDocumentType: 'SALES_ORDER',
                    sourceDocumentId: order.id,
                },
                select: { id: true, status: true, documentNumber: true },
            })
            for (const issue of issues) {
                if (issue.status === 'DRAFT') {
                    await tx.mmGoodsIssue.update({
                        where: { id: issue.id },
                        data: {
                            documentDate: nextDate,
                            postingDate: nextDate,
                        },
                    })
                    linkedUpdates.push({
                        documentType: 'GOODS_ISSUE',
                        documentId: issue.id,
                        field: 'postingDate+documentDate',
                        status: 'UPDATED',
                        detail: issue.documentNumber ?? issue.id,
                    })
                } else if (issue.status === 'POSTED') {
                    await tx.mmGoodsIssue.update({
                        where: { id: issue.id },
                        data: { documentDate: nextDate },
                    })
                    linkedUpdates.push({
                        documentType: 'GOODS_ISSUE',
                        documentId: issue.id,
                        field: 'documentDate',
                        status: 'UPDATED',
                        detail: `${issue.documentNumber ?? issue.id} (postingDate kept; already posted)`,
                    })
                } else {
                    linkedUpdates.push({
                        documentType: 'GOODS_ISSUE',
                        documentId: issue.id,
                        field: 'postingDate',
                        status: 'SKIPPED',
                        detail: `Status ${issue.status}`,
                    })
                }
            }

            const journals = await tx.ficoJournalEntry.findMany({
                where: {
                    sourceDocumentId: order.id,
                    OR: [
                        { sourceDocumentType: 'SALES_ORDER' },
                        { sourceModule: { in: ['SD', 'POS'] } },
                    ],
                },
                select: {
                    id: true,
                    status: true,
                    documentNumber: true,
                    postingDate: true,
                },
            })
            for (const journal of journals) {
                if (journal.status === 'DRAFT') {
                    await tx.ficoJournalEntry.update({
                        where: { id: journal.id },
                        data: {
                            documentDate: nextDate,
                            postingDate: nextDate,
                        },
                    })
                    linkedUpdates.push({
                        documentType: 'JOURNAL',
                        documentId: journal.id,
                        field: 'postingDate+documentDate',
                        status: 'UPDATED',
                        detail: journal.documentNumber ?? journal.id,
                    })
                } else if (journal.status === 'POSTED') {
                    // Posted GL postingDate is immutable for fiscal integrity.
                    await tx.ficoJournalEntry.update({
                        where: { id: journal.id },
                        data: { documentDate: nextDate },
                    })
                    linkedUpdates.push({
                        documentType: 'JOURNAL',
                        documentId: journal.id,
                        field: 'documentDate',
                        status: 'UPDATED',
                        detail: `${journal.documentNumber ?? journal.id} (postingDate ${journal.postingDate.toISOString().slice(0, 10)} kept)`,
                    })
                    linkedUpdates.push({
                        documentType: 'JOURNAL',
                        documentId: journal.id,
                        field: 'postingDate',
                        status: 'SKIPPED',
                        detail: 'Posted journal postingDate is immutable; reverse/repost if fiscal date must move.',
                    })
                }
            }

            if (order.companyId) {
                await tx.ficoAccountingAuditLog.create({
                    data: {
                        companyId: order.companyId,
                        actorId: dto.supervisorUserId.trim(),
                        action: 'POS_TRANSACTION_DATE_CORRECT',
                        entityType: 'SdSalesOrder',
                        entityId: order.id,
                        reason,
                        previousValues: {
                            transactionDate: previous.toISOString(),
                        },
                        newValues: {
                            transactionDate: nextDate.toISOString(),
                            linkedUpdates,
                        },
                    },
                })
            }
        })

        return {
            salesOrderId: order.id,
            receiptNumber: order.receiptNumber,
            previousTransactionDate: previous.toISOString(),
            transactionDate: nextDate.toISOString(),
            linkedUpdates,
        }
    }

    /**
     * Finishes a POS sale whose checkout stopped after the order and its
     * tenders were recorded (order left CONFIRMED, goods issue not posted).
     * Safe to repeat: the tender rows, the goods issue and the receipt number
     * are reused, never duplicated.
     */
    async finalizeStagedOrder(
        orderId: string,
        actor?: string | null,
    ): Promise<PosReceipt> {
        const order = await this.prisma.sdSalesOrder.findFirst({
            where: { id: orderId, channel: 'POS' },
            include: {
                lines: { include: { material: MATERIAL_BARCODE_INCLUDE } },
                payments: true,
            },
        })
        if (!order) throw new NotFoundException('Sale not found')
        if (order.status === 'COMPLETED') {
            return this.withBusiness(
                this.receipt(order as never, order.payments),
            )
        }
        if (order.status !== 'CONFIRMED') {
            throw new ConflictException(
                `Only a pending sale can be completed (this sale is ${order.status}).`,
            )
        }
        // A staged charge sale (pay later) carries no tender by design; it is
        // recognised by the marker written when the order was created.
        const isCharge =
            order.paymentMethod === POS_CHARGE_PAYMENT_METHOD &&
            Number(order.outstandingBalance ?? 0) > 0.005
        if (!order.payments.length && !isCharge) {
            throw new ConflictException(
                'The pending sale has no tender; take the payment again at the register.',
            )
        }

        if (!order.posSessionId && !order.branchId) {
            throw new BadRequestException(
                'The sale has no branch; the stock cannot be deducted.',
            )
        }
        const session = order.posSessionId
            ? await this.sessions.requireOpen(order.posSessionId)
            : await this.sessions.ensureOpen({
                  companyId: order.companyId ?? '',
                  branchId: order.branchId as string,
                  terminalCode: 'POS-01',
                  cashierUserId: actor ?? order.cashierUserId ?? 'POS',
              })
        const sellingCompanyId = session.companyId?.trim() || ''
        const sellingBranchId = session.branchId?.trim() || ''
        if (!sellingCompanyId || !sellingBranchId) {
            throw new BadRequestException(
                'The open register shift needs a company and a branch before the sale can be completed.',
            )
        }

        const transactionDate =
            order.transactionDate ??
            resolvePosTransactionDate(session.businessDate)

        // The stock still has to leave the shelf: reuse the draft goods issue.
        await this.postGoodsIssue(order, session, transactionDate)

        const payments = order.payments
        const capturedPayment = round2(
            payments
                .filter((payment) => isValidCapturedTender(payment))
                .reduce((sum, payment) => sum + Number(payment.amount), 0),
        )
        const pendingPayment = round2(
            payments
                .filter((payment) => !isValidCapturedTender(payment))
                .reduce((sum, payment) => sum + Number(payment.amount), 0),
        )
        const stagedOutstanding = isCharge
            ? Number(order.outstandingBalance ?? order.totalAmount ?? 0)
            : round2(Math.max(0, Number(order.totalAmount ?? 0) - capturedPayment))
        const stagedPaymentStatus = isCharge
            ? 'Unpaid'
            : stagedOutstanding > 0.005
              ? pendingPayment > 0.005
                  ? POS_TENDER_SETTLEMENT_STATUS.PENDING_VERIFICATION
                  : capturedPayment > 0.005
                    ? 'Partially Paid'
                    : 'Unpaid'
              : resolvePosOrderPaymentStatus(payments)
        const receiptNumber =
            order.receiptNumber ??
            (await this.nextReceiptNumber(sellingCompanyId))
        const changeAmount = round2(
            Math.max(
                0,
                Number(order.paymentReceived ?? 0) -
                    Number(order.totalAmount ?? 0),
            ),
        )

        const completed = await this.prisma.sdSalesOrder.update({
            where: { id: order.id },
            data: {
                status: 'COMPLETED',
                companyId: sellingCompanyId,
                branchId: sellingBranchId,
                paymentMethod: isCharge
                    ? POS_CHARGE_PAYMENT_METHOD
                    : payments.length > 1
                      ? 'SPLIT'
                      : payments[0].paymentMethod,
                paymentStatus: stagedPaymentStatus,
                paymentReference: payments[0]?.referenceNumber ?? null,
                paymentProvider: payments[0]?.paymentProvider ?? null,
                changeAmount: order.changeAmount ?? changeAmount,
                posSessionId: session.id,
                cashierUserId: actor ?? order.cashierUserId,
                receiptNumber,
                outstandingBalance: stagedOutstanding,
                transactionDate,
            },
            include: {
                lines: { include: { material: MATERIAL_BARCODE_INCLUDE } },
                payments: true,
            },
        })

        // A charge sale owes its whole total: book the receivable (the same
        // one a completed checkout creates; safe to repeat).
        if (stagedOutstanding > 0.005) {
            await this.prisma.sdPosReceivable.upsert({
                where: { salesOrderId: order.id },
                create: {
                    companyId: sellingCompanyId,
                    salesOrderId: order.id,
                    customerId: order.customerId,
                    originalAmount: stagedOutstanding,
                    pendingAmount: pendingPayment,
                    balance: stagedOutstanding,
                    dueDate: order.dueDate ?? null,
                },
                update: {},
            })
        }

        await this.sdEvents.emit(SD_EVENTS.POS_SALE_COMPLETED, {
            salesOrderId: completed.id,
            orderNumber: completed.orderNumber,
            receiptNumber,
            companyId: sellingCompanyId,
            branchId: sellingBranchId,
            posSessionId: session.id,
            cashierUserId: actor ?? order.cashierUserId,
            customerId: order.customerId,
            currency: order.currency ?? 'PHP',
            postingDate: transactionDate.toISOString(),
            transactionDate: transactionDate.toISOString(),
            totalAmount: (order.totalAmount ?? 0).toString(),
            outstandingBalance: stagedOutstanding.toString(),
            paymentStatus: stagedPaymentStatus,
            tenders: payments.map((payment) => ({
                method: payment.paymentMethod,
                amount: payment.amount.toString(),
                status: payment.status,
                verificationStatus: payment.verificationStatus,
                referenceNumber: payment.referenceNumber,
            })),
            resumed: true,
            idempotencyKey: order.idempotencyKey ?? `pos:${order.id}`,
        })

        return this.withBusiness(
            this.receipt(completed as never, completed.payments),
        )
    }

    /** Cart lines → discount, material, MM tax classification and the line tax split. */
    private async resolveLines(
        divisionId: string,
        lines: ReadonlyArray<{
            sku: string
            variantId?: string
            variantName?: string
            description?: string
            quantity: number
            unitPrice: number
        }>,
        companyId: string,
        branchId?: string | null,
        customerId?: string | null,
    ): Promise<ResolvedLine[]> {
        const resolved: ResolvedLine[] = []

        for (const line of lines) {
            const product = await this.materials.findProductByDivisionSku(
                divisionId,
                line.sku,
            )
            if (!product) {
                throw new BadRequestException(
                    `Product ${line.sku} is not an active ${divisionId} product.`,
                )
            }

            let materialId: string | null = null
            if (line.variantId) {
                const variant = await this.prisma.sdProductVariant.findUnique({
                    where: { id: line.variantId },
                    select: { materialId: true },
                })
                materialId = variant?.materialId ?? null
            }
            if (!materialId) {
                const assignment =
                    await this.materials.resolveMaterialForProduct({
                        productId: product.id,
                        companyId,
                        channel: 'POS',
                        divisionId,
                    })
                materialId = assignment.materialId
            }

            const discount = await this.discounts.resolveForProduct({
                companyId,
                branchId,
                productId: product.id,
                customerId,
                listUnitPrice: product.price,
            })
            const unitPrice = round2(Number(discount.unitPrice))
            const lineTotal = round2(unitPrice * line.quantity)
            resolved.push({
                sku: line.sku,
                variantId: line.variantId,
                variantName: line.variantName,
                description: line.description,
                quantity: line.quantity,
                unitPrice,
                lineTotal,
                listUnitPrice: round2(Number(discount.listUnitPrice)),
                discountAmount: round2(Number(discount.discountPerUnit)),
                discountCode: discount.discountCode,
                discountName: discount.discountName,
                materialId,
                taxClassification: null,
                taxCode: null,
                taxRate: 0,
                taxTreatment: null,
                taxIncluded: 0,
                taxAdded: 0,
                taxWarning: null,
            })
        }

        const materialIds = [
            ...new Set(
                resolved
                    .map((line) => line.materialId)
                    .filter((id): id is string => Boolean(id)),
            ),
        ]
        if (!materialIds.length) return resolved

        const materials = await this.prisma.mmMaterial.findMany({
            where: { id: { in: materialIds } },
            include: { taxCode: { include: { taxRates: true } } },
        })
        const projections = new Map(
            materials.map((material) => [
                material.id,
                buildMaterialTaxProjection({
                    taxClassification: material.taxClassification,
                    taxCodeId: material.taxCodeId,
                    priceTaxTreatment: material.priceTaxTreatment,
                    taxStatus: material.taxStatus,
                    taxEffectiveFrom: material.taxEffectiveFrom,
                    taxEffectiveTo: material.taxEffectiveTo,
                    taxDescription: material.taxDescription,
                    taxCode: material.taxCode,
                }),
            ]),
        )

        for (const line of resolved) {
            if (!line.materialId) continue
            const projection = projections.get(line.materialId)
            // No tax setup on the material = a non-VAT sale, not a warning.
            if (!projection?.configured) continue
            if (!projection.readyForSale) {
                line.taxWarning = `Tax configuration for ${line.sku} is ${projection.effectiveStatus}.`
            }
            const rate = projection.taxRate ?? 0
            line.taxClassification = projection.classification
            line.taxCode = projection.taxCode
            line.taxRate = rate
            line.taxTreatment = projection.priceTaxTreatment
            if (!rate) continue
            if (projection.priceTaxTreatment === 'VAT_EXCLUSIVE') {
                line.taxAdded = round2((line.lineTotal * rate) / 100)
            } else {
                line.taxIncluded = round2(
                    line.lineTotal - line.lineTotal / (1 + rate / 100),
                )
            }
        }

        const posTax = (await this.saleTax?.resolvePosPolicy(companyId)) ?? {
            policy: 'FOLLOW_MATERIAL' as const,
            requireMaterialTax: true,
        }
        if (posTax.policy === 'NON_VAT_OUTPUT') {
            for (let i = 0; i < resolved.length; i += 1) {
                resolved[i] = applyNonVatOutputToPosLine(resolved[i])
            }
        }

        return resolved
    }

    /**
     * Freezes each line's VAT on the sales order so receipts, reprints and the
     * sales order keep the tax that applied at sale time. Order lines are
     * created in cart order (lineNumber = index + 1).
     */
    private async saveLineTaxSnapshot(orderId: string, lines: ResolvedLine[]) {
        await this.prisma.$transaction(
            lines.map((line, index) =>
                this.prisma.sdSalesOrderLine.updateMany({
                    where: { salesOrderId: orderId, lineNumber: index + 1 },
                    data: {
                        taxClassification: line.taxClassification,
                        taxCode: line.taxCode,
                        taxRate: line.taxClassification ? line.taxRate : null,
                        taxTreatment: line.taxTreatment,
                        taxAmount: round2(line.taxIncluded + line.taxAdded),
                        taxableAmount: line.taxClassification
                            ? round2(line.lineTotal - line.taxIncluded)
                            : null,
                    },
                }),
            ),
        )
    }

    /** One tender row per payment method (a sale may be split). */
    private async recordTenders(args: {
        orderId: string
        companyId: string
        customerId: string
        sessionId: string
        cashierUserId: string | null
        tenders: PosTender[]
        idempotencyKey: string
    }) {
        for (const [index, tender] of args.tenders.entries()) {
            const key = `${args.idempotencyKey}:${index}`
            await this.prisma.sdSalesOrderPayment.upsert({
                where: { idempotencyKey: key },
                create: {
                    companyId: args.companyId,
                    salesOrderId: args.orderId,
                    customerId: args.customerId,
                    paymentMethod: tender.method,
                    paymentProvider: tender.provider,
                    amount: new Decimal(tender.amount),
                    tenderAmount: new Decimal(tender.tenderAmount),
                    changeAmount: new Decimal(tender.changeAmount),
                    currency: 'PHP',
                    status: tender.status,
                    verificationStatus: tender.verificationStatus,
                    referenceNumber: tender.referenceNumber,
                    posSessionId: args.sessionId,
                    idempotencyKey: key,
                    bankName: tender.bankName,
                    transactionDate: tender.transactionDate,
                    employeeNumber: tender.employeeNumber,
                    employeeName: tender.employeeName,
                    payrollReference: tender.payrollReference,
                    collectedBy: args.cashierUserId,
                    isDemo: false,
                    paidAt: tender.paidAt,
                    createdBy: args.cashierUserId,
                },
                update: {},
            })
        }
    }

    /**
     * Post the sale through the MM goods issue engine. The stock comes out of
     * the bins that actually hold it, and the reservation taken at confirmation
     * is consumed.
     */
    private async postGoodsIssue(
        order: {
            id: string
            orderNumber: string
            companyId: string | null
            createdBy?: string | null
        },
        session: { companyId: string },
        transactionDate?: Date,
    ) {
        const existingIssue = await this.prisma.mmGoodsIssue.findFirst({
            where: {
                sourceDocumentType: 'SALES_ORDER',
                sourceDocumentId: order.id,
                status: { in: ['POSTED', 'DRAFT'] },
            },
            orderBy: { createdAt: 'desc' },
        })
        if (existingIssue?.status === 'POSTED') return existingIssue
        if (existingIssue) {
            // An unposted draft can point at bins that no longer hold the
            // quantity (a checkout that stopped mid-way). A draft has no
            // ledger effect, so drop it and rebuild a valid allocation.
            await this.prisma.$transaction([
                this.prisma.mmGoodsIssueLine.deleteMany({
                    where: { issueId: existingIssue.id },
                }),
                this.prisma.mmGoodsIssue.delete({
                    where: { id: existingIssue.id },
                }),
            ])
        }

        const lines = await this.prisma.sdSalesOrderLine.findMany({
            where: { salesOrderId: order.id },
            orderBy: { lineNumber: 'asc' },
        })
        const header = await this.prisma.mmInventoryReservationHeader.findFirst(
            {
                where: {
                    demandReferenceType: 'SALES_ORDER',
                    demandReferenceId: order.id,
                    status: { not: 'CANCELLED' },
                },
                orderBy: { createdAt: 'desc' },
                select: {
                    id: true,
                    companyId: true,
                    warehouseId: true,
                    createdBy: true,
                    lines: true,
                },
            },
        )
        if (!header) {
            throw new BadRequestException(
                'No stock reservation was found for this sale; the stock was not deducted.',
            )
        }

        // Reservation company/warehouse are authoritative: enrichment may have
        // moved the order onto AWIC stock while a stale in-memory order still
        // carried the AGCTEK checkout default.
        const companyId =
            header.companyId || order.companyId || session.companyId
        if (!this.allocations) {
            throw new BadRequestException(
                'POS inventory allocation is unavailable; stock was not deducted.',
            )
        }

        const openReservation = header.lines.some((line) =>
            new Decimal(line.reservedQuantity).gt(line.allocatedQuantity),
        )
        if (openReservation) {
            await this.allocations.allocateHeader(header.id, {
                strategy: 'FEFO',
                generatePickTasks: false,
                createdBy: header.createdBy ?? undefined,
            })
        }

        const allocationLines = await this.prisma.mmInventoryAllocationLine.findMany({
            where: {
                reservationLineId: { in: header.lines.map((line) => line.id) },
                status: 'ACTIVE',
                allocation: { status: { not: 'RELEASED' } },
            },
            orderBy: { createdAt: 'asc' },
        })
        const giLines: Array<{
            materialId: string
            quantity: number
            uomId: string
            storageBinId: string
            batchId?: string
            serialNumberId?: string
            unitCost: number
            totalCost: number
        }> = []

        for (const line of lines) {
            if (!line.materialId) {
                throw new BadRequestException(
                    `Line ${line.lineNumber} has no material; stock cannot be deducted.`,
                )
            }
            const material = await this.prisma.mmMaterial.findUnique({
                where: { id: line.materialId },
                select: {
                    baseUomId: true,
                    standardCost: true,
                },
            })
            const valuation = await this.prisma.mmMaterialValuation.findFirst({
                where: {
                    companyId,
                    materialId: line.materialId,
                    warehouseId: header.warehouseId,
                    isActive: true,
                },
                select: { movingAverageCost: true, standardCost: true },
            })
            // COGS needs a non-zero valued GI line. Prefer moving average, then
            // valuation standard, then material master standard cost.
            const map = Number(valuation?.movingAverageCost ?? 0)
            const std = Number(
                valuation?.standardCost ?? material?.standardCost ?? 0,
            )
            const unitCost = map > 0 ? map : std > 0 ? std : 0
            // Prefer quantity in base UOM when enrichment stamped it.
            const requiredQty = Number(
                line.baseQuantity != null ? line.baseQuantity : line.quantity,
            )
            const reservationLine = header.lines.find(
                (reservedLine) =>
                    reservedLine.demandReferenceLineId === line.id &&
                    reservedLine.materialId === line.materialId,
            )
            if (!reservationLine) {
                throw new BadRequestException(
                    `No stock reservation line was found for ${line.sku}; the stock was not deducted.`,
                )
            }
            const picks = allocationLines.filter(
                (allocationLine) =>
                    allocationLine.reservationLineId === reservationLine.id &&
                    allocationLine.materialId === line.materialId,
            )
            let remaining = requiredQty
            for (const pick of picks) {
                if (remaining <= 0) continue
                const openPickQty = Math.max(
                    0,
                    Number(pick.quantity) - Number(pick.issuedQuantity),
                )
                const take = Math.min(remaining, openPickQty)
                if (take <= 0) continue
                giLines.push({
                    materialId: line.materialId,
                    quantity: take,
                    uomId: material?.baseUomId ?? '',
                    storageBinId: pick.storageBinId,
                    ...(pick.batchId ? { batchId: pick.batchId } : {}),
                    ...(pick.serialNumberId
                        ? { serialNumberId: pick.serialNumberId }
                        : {}),
                    unitCost,
                    totalCost: round2(unitCost * take),
                })
                remaining = round2(remaining - take)
            }
            if (remaining > 0) {
                throw new BadRequestException(
                    `The MM allocation does not cover ${line.sku}; the stock was not deducted.`,
                )
            }
        }

        const businessInstant = (
            transactionDate ?? resolvePosTransactionDate(null)
        ).toISOString()
        const gi = await this.goodsIssue.create({
            companyId,
            warehouseId: header.warehouseId,
            postingDate: businessInstant,
            documentDate: businessInstant,
            issuePurpose: 'SALES',
            sourceDocumentType: 'SALES_ORDER',
            sourceDocumentId: order.id,
            reservationHeaderId: header.id,
            createdBy: header.createdBy ?? undefined,
            remarks: `POS sale ${order.orderNumber}`,
            lines: giLines,
        })

        // The cashier verified the sale at the register; the source reference
        // must match the sales order number.
        await this.goodsIssue.verifySupervisor(gi.id, {
            verifiedBy: order.createdBy ?? 'POS_CASHIER',
            sourceDocumentReference: order.orderNumber,
            verificationNotes: 'POS counter sale verified at checkout',
        })

        return this.goodsIssue.post(gi.id)
    }

    /** Mark payroll-collected salary deductions as Paid (POS only). */
    async markSalaryDeductionPaid(orderId: string, actor?: string | null) {
        const order = await this.prisma.sdSalesOrder.findFirst({
            where: { id: orderId, channel: 'POS' },
            include: { payments: true },
        })
        if (!order) throw new NotFoundException('Sale not found')
        if (order.status !== 'COMPLETED') {
            throw new ConflictException(
                'Only a completed sale can be marked paid.',
            )
        }
        const unpaid = order.payments.filter(
            (payment) =>
                payment.paymentMethod === 'SALARY_LOAN' &&
                payment.status === POS_TENDER_SETTLEMENT_STATUS.UNPAID,
        )
        if (!unpaid.length) {
            throw new BadRequestException(
                'This sale has no unpaid salary deduction to collect.',
            )
        }

        await this.prisma.$transaction(async (tx) => {
            const now = new Date()
            for (const payment of unpaid) {
                const claimed = await tx.sdSalesOrderPayment.updateMany({
                    where: {
                        id: payment.id,
                        status: POS_TENDER_SETTLEMENT_STATUS.UNPAID,
                    },
                    data: {
                        status: POS_TENDER_SETTLEMENT_STATUS.PAID,
                        verificationStatus: 'VERIFIED',
                        paidAt: now,
                        collectedBy: actor ?? payment.collectedBy,
                    },
                })
                if (claimed.count === 0) {
                    throw new ConflictException(
                        'The salary deduction was already updated.',
                    )
                }
            }
            const active = await tx.sdSalesOrderPayment.findMany({
                where: {
                    salesOrderId: order.id,
                    status: { notIn: ['Cancelled', 'Refunded', 'Corrected'] },
                },
            })
            await tx.sdSalesOrder.update({
                where: { id: order.id },
                data: {
                    paymentStatus: resolvePosOrderPaymentStatus(active),
                },
            })
        })

        return this.receiptFor(orderId)
    }

    /** Snapshot free-text employee name on salary-deduction tenders (no HR lookup). */
    private async enrichSalaryTenders(
        inputs: PosTenderInput[],
    ): Promise<PosTenderInput[]> {
        return inputs.map((input) => {
            if (input.method !== 'SALARY_LOAN') return input
            const name = input.employeeName?.trim()
            if (!name) {
                throw new BadRequestException(
                    'Enter the employee full name for the salary deduction.',
                )
            }
            return {
                ...input,
                employeeName: name,
                employeeNumber: null,
                employeeUserId: null,
                payrollReference: null,
            }
        })
    }

    private async assertEmployeeCredit(customerId: string, amount: number) {
        // Salary deduction is keyed by employee name on the tender; a CREDIT
        // account is optional. When the customer does have a credit limit,
        // enforce available credit so the receivable stays within policy.
        if (!customerId || customerId === 'WALK-IN') {
            throw new BadRequestException(
                'Select or create a customer before using salary deduction.',
            )
        }
        const customer = await this.prisma.sdCustomer.findUnique({
            where: { id: customerId },
            select: {
                id: true,
                customerAccountType: true,
                creditLimit: true,
                availableCredit: true,
            },
        })
        if (!customer) {
            throw new BadRequestException(
                'The customer of a salary deduction must exist in the Customer Master.',
            )
        }
        if (customer.customerAccountType !== 'CREDIT') {
            return
        }
        const available = Number(customer.availableCredit ?? 0)
        if (available < amount) {
            throw new BadRequestException(
                `Employee credit limit exceeded: ${available.toFixed(2)} available, ${amount.toFixed(2)} required.`,
            )
        }
    }

    /** Book the receivable against the customer's credit limit. */
    private async consumeEmployeeCredit(customerId: string, amount: number) {
        const claimed = await this.prisma.sdCustomer.updateMany({
            where: {
                id: customerId,
                availableCredit: { gte: new Decimal(amount) },
            },
            data: { availableCredit: { decrement: new Decimal(amount) } },
        })
        if (claimed.count === 0) {
            this.logger.warn(
                `Employee credit could not be consumed for customer ${customerId}`,
            )
        }
    }

    /**
     * Create item-level loan records for a SALARY_LOAN tender.
     * Allocates the loan amount proportionally across the order lines.
     */
    private async createEmployeeLoanItems(args: {
        companyId: string
        salesOrderId: string
        customerId: string
        employeeNumber: string
        receiptNumber: string
        loanAmount: number
        lines: ResolvedLine[]
    }) {
        const orderLines = await this.prisma.sdSalesOrderLine.findMany({
            where: { salesOrderId: args.salesOrderId },
            orderBy: { lineNumber: 'asc' },
            include: {
                material: {
                    select: {
                        barcodes: {
                            where: { isPrimary: true },
                            select: { barcodeValue: true },
                            take: 1,
                        },
                    },
                },
            },
        })
        const totalLineValue = round2(
            orderLines.reduce((sum, l) => sum + Number(l.lineTotal ?? 0), 0),
        )
        if (totalLineValue <= 0) return

        let remaining = args.loanAmount
        for (const [index, line] of orderLines.entries()) {
            const lineTotal = Number(line.lineTotal ?? 0)
            if (lineTotal <= 0) continue
            // Last line gets the remainder to avoid rounding drift
            const proportion =
                index === orderLines.length - 1
                    ? remaining
                    : round2((lineTotal / totalLineValue) * args.loanAmount)
            const amount = round2(Math.min(proportion, remaining))
            if (amount <= 0) continue
            remaining = round2(remaining - amount)

            await this.prisma.sdEmployeeLoanItem.create({
                data: {
                    companyId: args.companyId,
                    salesOrderId: args.salesOrderId,
                    salesOrderLineId: line.id,
                    customerId: args.customerId,
                    employeeNumber: args.employeeNumber,
                    receiptNumber: args.receiptNumber,
                    sku: line.sku,
                    productName: line.description ?? line.productNameSnapshot,
                    variantName: line.variantName,
                    barcode:
                        line.variantBarcode ??
                        line.material?.barcodes?.[0]?.barcodeValue ??
                        null,
                    quantity: Number(line.quantity),
                    unitPrice: Number(line.unitPrice ?? 0),
                    loanAmount: amount,
                    balance: amount,
                },
            })
        }
    }

    private async nextReceiptNumber(companyId: string) {
        for (let attempt = 0; attempt < 5; attempt++) {
            const count = await this.prisma.sdSalesOrder.count({
                where: { companyId, channel: 'POS' },
            })
            const candidate = `RCP-${String(count + 1 + attempt).padStart(6, '0')}`
            const taken = await this.prisma.sdSalesOrder.findFirst({
                where: { companyId, receiptNumber: candidate },
                select: { id: true },
            })
            if (!taken) return candidate
        }
        throw new ConflictException(
            'Could not allocate a receipt number; retry the checkout.',
        )
    }

    private receipt(
        order: {
            id: string
            orderNumber: string
            receiptNumber: string | null
            status: string
            branchId: string | null
            posSessionId: string | null
            cashierUserId: string | null
            customerId: string
            customerName: string | null
            voidedAt?: Date | null
            voidedBy?: string | null
            voidReason?: string | null
            /** Selling company, when the order was loaded with it. */
            company?: {
                name?: string | null
                address?: string | null
                tin?: string | null
                logoUrl?: string | null
                receiptLogoUrl?: string | null
            } | null
            subtotal: Prisma.Decimal | null
            discountAmount: Prisma.Decimal | null
            taxAmount: Prisma.Decimal | null
            totalAmount: Prisma.Decimal | null
            paymentReceived: Prisma.Decimal | null
            changeAmount: Prisma.Decimal | null
            paymentMethod?: string | null
            paymentStatus?: string | null
            notes?: string | null
            outstandingBalance?: Prisma.Decimal | null
            dueDate?: Date | null
            transactionDate?: Date | null
            downPaymentType?: string | null
            downPaymentPct?: Prisma.Decimal | null
            downPaymentAmount?: Prisma.Decimal | null
            updatedAt: Date
            lines: Array<{
                sku: string | null
                description: string | null
                variantName: string | null
                productImageSnapshot?: string | null
                variantBarcode?: string | null
                material?: {
                    brand?: string | null
                    standardCost?: Prisma.Decimal | number | null
                    materialCategory?: { name: string } | null
                    barcodes?: Array<{
                        barcodeValue: string
                        isPrimary: boolean
                    }>
                } | null
                quantity: Prisma.Decimal
                unitPrice: Prisma.Decimal | null
                lineTotal: Prisma.Decimal | null
                listUnitPrice?: Prisma.Decimal | null
                discountAmount?: Prisma.Decimal | null
                discountCode?: string | null
                discountName?: string | null
                taxClassification?: string | null
                taxCode?: string | null
                taxRate?: Prisma.Decimal | null
                taxTreatment?: string | null
                taxAmount?: Prisma.Decimal | null
                taxableAmount?: Prisma.Decimal | null
            }>
        },
        payments: Array<{
            id?: string
            paymentMethod: string
            amount: Prisma.Decimal
            tenderAmount: Prisma.Decimal
            changeAmount: Prisma.Decimal
            referenceNumber: string | null
            employeeName?: string | null
            status: string
            verificationStatus: string
        }>,
        warnings: string[] = [],
    ): PosReceipt {
        const lines = order.lines.map((line) => {
            const lineTotal = Number(line.lineTotal ?? 0)
            const tax = Number(line.taxAmount ?? 0)
            const inclusive = line.taxTreatment !== 'VAT_EXCLUSIVE'
            return {
                line,
                lineTotal,
                classification: line.taxClassification ?? null,
                taxIncluded: inclusive ? tax : 0,
                taxAdded: inclusive ? 0 : tax,
                taxable: Number(
                    line.taxableAmount ?? lineTotal - (inclusive ? tax : 0),
                ),
            }
        })
        const sumWhere = (
            classification: string,
            pick: (l: (typeof lines)[number]) => number,
        ) =>
            round2(
                lines
                    .filter((l) => l.classification === classification)
                    .reduce((s, l) => s + pick(l), 0),
            )
        const lineDiscountAmount = round2(
            lines.reduce(
                (sum, { line }) =>
                    sum +
                    Number(line.discountAmount ?? 0) * Number(line.quantity),
                0,
            ),
        )
        return {
            receiptNumber: order.receiptNumber ?? order.orderNumber,
            salesOrderId: order.id,
            orderNumber: order.orderNumber,
            status: order.status,
            completedAt: order.updatedAt.toISOString(),
            transactionDate: order.transactionDate
                ? order.transactionDate.toISOString().slice(0, 10)
                : null,
            branchId: order.branchId ?? '',
            posSessionId: order.posSessionId,
            cashierUserId: order.cashierUserId,
            customerId: order.customerId,
            customerName: order.customerName,
            voidedAt: order.voidedAt?.toISOString() ?? null,
            voidedBy: order.voidedBy ?? null,
            voidReason: order.voidReason ?? null,
            lines: lines.map(
                ({
                    line,
                    lineTotal,
                    classification,
                    taxIncluded,
                    taxAdded,
                }) => {
                    return {
                        sku: line.sku ?? '',
                        description: line.description,
                        variantName: line.variantName,
                        barcode:
                            line.variantBarcode ??
                            line.material?.barcodes?.find(
                                (code) => code.isPrimary,
                            )?.barcodeValue ??
                            line.material?.barcodes?.[0]?.barcodeValue ??
                            null,
                        category:
                            line.material?.materialCategory?.name?.trim() ||
                            null,
                        brand: line.material?.brand?.trim() || null,
                        imageUrl: line.productImageSnapshot?.trim() || null,
                        quantity: Number(line.quantity),
                        unitPrice: Number(line.unitPrice ?? 0),
                        lineTotal,
                        unitCost: Number(line.material?.standardCost ?? 0),
                        listUnitPrice: Number(
                            line.listUnitPrice ?? line.unitPrice ?? 0,
                        ),
                        discountAmount: Number(line.discountAmount ?? 0),
                        discountCode: line.discountCode ?? null,
                        discountName: line.discountName ?? null,
                        taxClassification: classification,
                        taxCode: line.taxCode ?? null,
                        taxRate: Number(line.taxRate ?? 0),
                        taxIncluded,
                        taxAdded,
                    }
                },
            ),
            subtotal: Number(order.subtotal ?? 0),
            lineDiscountAmount,
            discountAmount: Number(order.discountAmount ?? 0),
            taxAmount: Number(order.taxAmount ?? 0),
            taxIncludedAmount: round2(
                lines.reduce((s, l) => s + l.taxIncluded, 0),
            ),
            vatableSales: sumWhere('VATABLE', (l) => l.taxable),
            vatAmount: round2(
                lines.reduce((s, l) => s + l.taxIncluded + l.taxAdded, 0),
            ),
            vatExemptSales: sumWhere('VAT_EXEMPT', (l) => l.lineTotal),
            zeroRatedSales: sumWhere('ZERO_RATED', (l) => l.lineTotal),
            nonVatSales: round2(
                lines
                    .filter((l) => !l.classification)
                    .reduce((s, l) => s + l.lineTotal, 0),
            ),
            total: Number(order.totalAmount ?? 0),
            tendered: Number(order.paymentReceived ?? 0),
            change: Number(order.changeAmount ?? 0),
            tenders: payments.map((payment) => ({
                id: payment.id,
                method: payment.paymentMethod,
                amount: Number(payment.amount),
                tenderAmount: Number(payment.tenderAmount),
                changeAmount: Number(payment.changeAmount),
                referenceNumber: payment.referenceNumber,
                employeeName: payment.employeeName ?? null,
                status: payment.status,
                verificationStatus: payment.verificationStatus,
            })),
            warnings,
            paymentMode:
                order.paymentMethod === POS_CHARGE_PAYMENT_METHOD
                    ? 'CHARGE'
                    : order.downPaymentType
                      ? 'DOWN_PAYMENT'
                      : payments.length > 1 || order.paymentMethod === 'SPLIT'
                        ? 'SPLIT'
                        : 'FULL',
            downPaymentType: order.downPaymentType ?? null,
            downPaymentPct: order.downPaymentPct
                ? Number(order.downPaymentPct)
                : null,
            downPaymentAmount: order.downPaymentAmount
                ? Number(order.downPaymentAmount)
                : null,
            outstandingBalance: Number(order.outstandingBalance ?? 0),
            dueDate: order.dueDate?.toISOString() ?? null,
            paymentStatus:
                (order.paymentStatus ?? '').trim() ||
                resolvePosOrderPaymentStatus(payments) ||
                'Unpaid',
            remarks: order.notes?.trim() || null,
            business: toReceiptBusiness(order.company),
        }
    }
}
