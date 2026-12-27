import ErpAxiosBase from '@/services/axios/ErpAxiosBase'
import { z } from 'zod'
import { RETAIL_DIVISION_ID } from '@/types/storefront/retail'
import { toApiError } from './apiError'
import {
    loadPricingCatalog,
    priceLines,
    type PricedLine,
    type SalesDivisionId,
} from './pricingEngine'
import { newIdempotencyKey } from './salesOrderDashboardService'
import {
    PosCheckoutPayloadSchema,
    type PosCheckoutPayload,
    type PosTenderInput,
} from '../types/pos.schema'

export type POSCheckoutLine = PricedLine

/** Cashier shift (register session) of the terminal. */
export type PosSession = {
    id: string
    companyId: string
    branchId: string
    terminalCode: string
    cashierUserId: string
    openingCash: number
    status: string
    openedAt: string
    closedAt?: string | null
    expectedCash?: number | null
    countedCash?: number | null
    varianceCash?: number | null
    /** Override business date for new sales in this shift (YYYY-MM-DD). */
    businessDate?: string | null
    businessDateReason?: string | null
    businessDateSetBy?: string | null
    businessDateSetAt?: string | null
}

/** Money collected during a shift, per tender method. */
export type PosSessionCollections = {
    byMethod: Record<string, number>
    cashCollected: number
    cashChange: number
    tenderCount: number
    /** Amounts confirmed received (Paid / Verified). */
    collected: Record<string, number>
    /** Amounts still pending verification (GCash, bank, cheque). */
    pending: Record<string, number>
    /** Salary-loan receivables (Authorized / Receivable). */
    receivable: Record<string, number>
    /** Net per method (collected − refunds). */
    net: Record<string, number>
    totalCollected: number
    totalPending: number
    totalReceivable: number
    totalRefunded: number
}

/** Parked (held) sale: the cart snapshot owned by the terminal. */
export type PosHold = {
    id: string
    payload: Record<string, unknown>
    status: string
    customerName?: string | null
    createdAt: string
}

export type PosReceiptLine = {
    sku: string
    description: string | null
    variantName: string | null
    /** Scannable barcode of the line (variant, else MM material). */
    barcode: string | null
    /** MM material category (receipt Category column); null when unknown. */
    category?: string | null
    /** MM material brand (receipt Brand column); null when unknown. */
    brand?: string | null
    /** Product image snapshot of the sold line. */
    imageUrl: string | null
    quantity: number
    unitPrice: number
    lineTotal: number
    /** MM material standard cost; 0 when the line has no material. */
    unitCost?: number
    /** Catalog unit price before the automatic template discount. */
    listUnitPrice?: number
    /** Absolute discount per unit at sale time. */
    discountAmount?: number
    discountCode?: string | null
    discountName?: string | null
    /** VATABLE | VAT_EXEMPT | ZERO_RATED, frozen at sale time; null = no tax setup. */
    taxClassification: string | null
    taxCode: string | null
    taxRate: number
    taxIncluded: number
    taxAdded: number
}

export type PosReceiptTender = {
    id?: string
    method: string
    amount: number
    tenderAmount: number
    changeAmount: number
    referenceNumber: string | null
    employeeName?: string | null
    status: string
    verificationStatus: string
}

export type PosEmployeeOption = {
    id: string
    employeeCode: string
    fullName: string
}

/** The server receipt — the only authority for the totals of a sale. */
export type PosReceipt = {
    receiptNumber: string
    salesOrderId: string
    orderNumber: string
    status: string
    completedAt: string
    /** Commercial / business date of the sale (YYYY-MM-DD); may differ from completedAt. */
    transactionDate?: string | null
    branchId: string
    posSessionId: string | null
    cashierUserId: string | null
    /** Full name of the cashier (receipt "Prepared By"). */
    cashierName?: string | null
    customerId: string
    customerName: string | null
    /** Set when the sale was voided. */
    voidedAt?: string | null
    voidedBy?: string | null
    voidReason?: string | null
    /** SALE for a completed sale, VOID for the reversal transaction that follows it. */
    transactionType?: 'SALE' | 'VOID'
    /** Number of the void transaction that reversed this sale. */
    voidTransactionNumber?: string | null
    /** Receipt number of the sale that a void transaction reversed. */
    originalReceiptNumber?: string | null
    lines: PosReceiptLine[]
    subtotal: number
    /** Total automatic product/category template reduction across all lines. */
    lineDiscountAmount: number
    /** Cashier-entered transaction-level discount. */
    discountAmount: number
    /** VAT added on top of VAT-exclusive prices (part of the total). */
    taxAmount: number
    /** VAT already inside VAT-inclusive prices. */
    taxIncludedAmount: number
    /** BIR receipt breakdown from the VAT frozen on the order lines. */
    vatableSales: number
    vatAmount: number
    vatExemptSales: number
    zeroRatedSales: number
    /** Items whose material has no tax setup (no VAT computed). */
    nonVatSales: number
    total: number
    tendered: number
    change: number
    tenders: PosReceiptTender[]
    /** Paid | Partially Paid | Unpaid | Pending Verification — never blank. */
    paymentStatus?: string | null
    warnings: string[]
    /** Partial-payment fields (null / 0 for full-payment sales). */
    paymentMode?: string | null
    downPaymentType?: string | null
    downPaymentPct?: number | null
    downPaymentAmount?: number | null
    outstandingBalance?: number
    dueDate?: string | null
    /** Payment remarks entered at Take Payment. */
    remarks?: string | null
    /** Selling company printed in the receipt header. */
    business?: PosReceiptBusiness | null
}

export type PosReceiptBusiness = {
    name: string
    address: string
    /** BIR Taxpayer Identification Number; empty when not configured. */
    tin: string
    logoUrl: string | null
}

/** Server quote of a running cart: the amount the checkout will ask for. */
export type PosQuote = {
    subtotal: number
    /** Automatic product/category template discount across all quoted lines. */
    lineDiscountAmount: number
    /** Cashier-entered transaction-level discount. */
    discountAmount: number
    taxAmount: number
    taxIncludedAmount: number
    total: number
    lines: Array<{
        sku: string
        /** Variant identity lets the POS cart match a quoted price to its line. */
        variantId: string | null
        description: string
        variantName: string | null
        quantity: number
        unitPrice: number
        lineTotal: number
        listUnitPrice: number
        discountAmount: number
        discountCode: string | null
        discountName: string | null
        taxRate: number
        taxTreatment: string | null
        taxIncluded: number
        taxAdded: number
    }>
    warnings: string[]
}

type DecimalString = string | number | null

const num = (value: DecimalString | undefined) => Number(value ?? 0)

const toYmd = (value?: string | null): string | null => {
    if (!value) return null
    const raw = String(value).trim()
    if (!raw) return null
    return raw.slice(0, 10)
}

const toSession = (row: {
    id: string
    companyId: string
    branchId: string
    terminalCode: string
    cashierUserId: string
    openingCash: DecimalString
    status: string
    openedAt: string
    closedAt?: string | null
    expectedCash?: DecimalString
    countedCash?: DecimalString
    varianceCash?: DecimalString
    businessDate?: string | null
    businessDateReason?: string | null
    businessDateSetBy?: string | null
    businessDateSetAt?: string | null
}): PosSession => ({
    ...row,
    openingCash: num(row.openingCash),
    expectedCash: row.expectedCash === null ? null : num(row.expectedCash),
    countedCash: row.countedCash === null ? null : num(row.countedCash),
    varianceCash: row.varianceCash === null ? null : num(row.varianceCash),
    businessDate: toYmd(row.businessDate),
    businessDateReason: row.businessDateReason ?? null,
    businessDateSetBy: row.businessDateSetBy ?? null,
    businessDateSetAt: row.businessDateSetAt ?? null,
})

const toHold = (row: {
    id: string
    payload: Record<string, unknown>
    status: string
    customerName?: string | null
    createdAt: string
}): PosHold => ({
    id: row.id,
    payload: row.payload ?? {},
    status: row.status,
    customerName: row.customerName ?? null,
    createdAt: row.createdAt,
})

/**
 * Prices the cart from the SD product catalog.
 *
 * The terminal prices the cart for the preview only; the backend re-verifies
 * every unit price, the totals and the tax before the sale exists.
 */
export async function pricePOSCart(
    items: ReadonlyArray<{
        sku: string
        quantity: number
        variantId?: string
        variantName?: string
        unitPrice?: number
    }>,
    divisionId: SalesDivisionId = RETAIL_DIVISION_ID,
): Promise<{ lines: POSCheckoutLine[]; subtotal: number }> {
    await loadPricingCatalog(divisionId)
    return priceLines(items, divisionId)
}

/** Opens the cashier shift of a register (POST /sd/pos/sessions). */
export async function openPosSession(input: {
    companyId: string
    branchId: string
    terminalCode: string
    cashierUserId: string
    openingCash?: number
    notes?: string
}): Promise<PosSession> {
    try {
        const { data } = await ErpAxiosBase.post<PosSession>(
            '/sd/pos/sessions',
            {
                companyId: input.companyId,
                branchId: input.branchId,
                terminalCode: input.terminalCode.trim(),
                cashierUserId: input.cashierUserId,
                openingCash: input.openingCash ?? 0,
                notes: input.notes,
            },
        )
        return toSession(data)
    } catch (error) {
        throw toApiError(error, 'Unable to open the shift')
    }
}

/** The shift currently open on the branch (GET /sd/pos/sessions/current). */
export async function getCurrentPosSession(
    companyId: string,
    branchId?: string | null,
    terminalCode?: string | null,
): Promise<PosSession | null> {
    try {
        const { data } = await ErpAxiosBase.get<PosSession | null>(
            '/sd/pos/sessions/current',
            {
                params: {
                    companyId,
                    branchId: branchId || undefined,
                    terminalCode: terminalCode || undefined,
                },
            },
        )
        return data ? toSession(data) : null
    } catch (error) {
        throw toApiError(error, 'Unable to load the shift')
    }
}

/** Money collected during a shift (GET /sd/pos/sessions/:id/collections). */
export async function getPosSessionCollections(
    sessionId: string,
): Promise<PosSessionCollections> {
    try {
        const { data } = await ErpAxiosBase.get<PosSessionCollections>(
            `/sd/pos/sessions/${encodeURIComponent(sessionId)}/collections`,
        )
        return {
            byMethod: data.byMethod ?? {},
            cashCollected: num(data.cashCollected),
            cashChange: num(data.cashChange),
            tenderCount: num(data.tenderCount),
            collected: data.collected ?? {},
            pending: data.pending ?? {},
            receivable: data.receivable ?? {},
            net: data.net ?? {},
            totalCollected: num(data.totalCollected),
            totalPending: num(data.totalPending),
            totalReceivable: num(data.totalReceivable),
            totalRefunded: num(data.totalRefunded),
        }
    } catch (error) {
        throw toApiError(error, 'Unable to load the shift collections')
    }
}

/** Closes the shift and reconciles the counted cash (POST .../close). */
export async function closePosSession(
    sessionId: string,
    input: { countedCash: number; notes?: string },
): Promise<PosSession> {
    try {
        const { data } = await ErpAxiosBase.post<PosSession>(
            `/sd/pos/sessions/${encodeURIComponent(sessionId)}/close`,
            { countedCash: input.countedCash, notes: input.notes },
        )
        return toSession(data)
    } catch (error) {
        throw toApiError(error, 'Unable to close the shift')
    }
}

/**
 * Cashier transaction settings: set or clear the business date used by new
 * sales in an open shift (PATCH .../business-date).
 */
export async function setPosSessionBusinessDate(
    sessionId: string,
    input: {
        businessDate?: string | null
        reason: string
        setBy?: string | null
    },
): Promise<PosSession> {
    try {
        const { data } = await ErpAxiosBase.patch<PosSession>(
            `/sd/pos/sessions/${encodeURIComponent(sessionId)}/business-date`,
            {
                businessDate:
                    input.businessDate === undefined
                        ? null
                        : input.businessDate,
                reason: input.reason.trim(),
                setBy: input.setBy ?? undefined,
            },
        )
        return toSession(data)
    } catch (error) {
        throw toApiError(error, 'Unable to update the POS business date')
    }
}

export type PosTransactionDateCorrection = {
    salesOrderId: string
    receiptNumber: string | null
    previousTransactionDate: string
    transactionDate: string
    linkedUpdates: Array<{
        documentType: string
        documentId: string
        field: string
        status: 'UPDATED' | 'SKIPPED'
        detail: string
    }>
}

/**
 * Supervisor correction of a completed receipt's commercial date
 * (POST .../correct-transaction-date). Requires sd.pos delete.
 */
export async function correctPosTransactionDate(
    orderId: string,
    input: {
        transactionDate: string
        reason: string
        supervisorUserId: string
    },
): Promise<PosTransactionDateCorrection> {
    try {
        const { data } = await ErpAxiosBase.post<PosTransactionDateCorrection>(
            `/sd/pos/receipts/${encodeURIComponent(orderId)}/correct-transaction-date`,
            {
                transactionDate: input.transactionDate.trim(),
                reason: input.reason.trim(),
                supervisorUserId: input.supervisorUserId,
            },
        )
        return data
    } catch (error) {
        throw toApiError(error, 'Unable to correct the transaction date')
    }
}

/**
 * Prices the cart on the server: prices, discount and the MM tax
 * configuration. The terminal uses the quoted total as the amount due.
 */
export async function quotePosCart(payload: {
    companyId: string
    branchId?: string | null
    divisionId: string
    /** Customer Master id. Without it the cart prices as a walk-in. */
    customerId?: string | null
    discountAmount?: number
    lines: Array<{
        sku: string
        variantId?: string
        variantName?: string
        description?: string
        quantity: number
        unitPrice: number
    }>
}): Promise<PosQuote> {
    try {
        const { data } = await ErpAxiosBase.post<PosQuote>('/sd/pos/quote', {
            companyId: payload.companyId,
            branchId: payload.branchId ?? undefined,
            divisionId: payload.divisionId,
            customerId: payload.customerId || undefined,
            discountAmount: payload.discountAmount,
            lines: payload.lines,
        })
        return {
            ...data,
            subtotal: num(data.subtotal),
            discountAmount: num(data.discountAmount),
            taxAmount: num(data.taxAmount),
            taxIncludedAmount: num(data.taxIncludedAmount),
            total: num(data.total),
            warnings: data.warnings ?? [],
        }
    } catch (error) {
        throw toApiError(error, 'Unable to price the cart')
    }
}

/**
 * The Customer Master record of a name typed at the register: the existing
 * customer, or a new one created for a first-time buyer.
 */
export async function createPosCustomer(input: {
    name: string
    contactName?: string
    email?: string
    phone?: string
    customerAccountType?: 'NON_CREDIT' | 'CREDIT'
    creditLimit?: number
    createdBy?: string | null
}): Promise<{
    id: string
    companyName: string
    customerNumber: string
    customerAccountType: string
}> {
    try {
        const { data } = await ErpAxiosBase.post<{
            id: string
            companyName: string
            customerNumber: string
            customerAccountType: string
        }>('/sd/pos/customers', {
            name: input.name.trim(),
            contactName: input.contactName ?? undefined,
            email: input.email ?? undefined,
            phone: input.phone ?? undefined,
            customerAccountType: input.customerAccountType ?? 'NON_CREDIT',
            creditLimit: input.creditLimit ?? undefined,
            createdBy: input.createdBy ?? undefined,
        })
        return data
    } catch (error) {
        throw toApiError(error, 'Unable to add the customer')
    }
}

/** The POS sales of a branch (transaction history). */
export async function listPosOrders(params: {
    companyId?: string | null
    branchId?: string | null
    limit?: number
}): Promise<PosReceipt[]> {
    try {
        const { data } = await ErpAxiosBase.get<PosReceipt[]>(
            '/sd/pos/orders',
            {
                params: {
                    companyId: params.companyId || undefined,
                    branchId: params.branchId || undefined,
                    limit: params.limit,
                },
            },
        )
        return data ?? []
    } catch (error) {
        throw toApiError(error, 'Unable to load the transactions')
    }
}

/** Search employees by name for salary deduction (GET /sd/pos/employees). */
export async function searchPosEmployees(
    q: string,
): Promise<PosEmployeeOption[]> {
    try {
        const { data } = await ErpAxiosBase.get<PosEmployeeOption[]>(
            '/sd/pos/employees',
            { params: { q, limit: 20 } },
        )
        return data ?? []
    } catch (error) {
        throw toApiError(error, 'Unable to search employees')
    }
}

/** Payroll collected an unpaid salary-deduction sale. */
export async function markPosSalaryDeductionPaid(
    orderId: string,
    completedBy?: string | null,
): Promise<PosReceipt> {
    try {
        const { data } = await ErpAxiosBase.post<PosReceipt>(
            `/sd/pos/orders/${encodeURIComponent(orderId)}/mark-salary-paid`,
            { completedBy: completedBy ?? undefined },
        )
        return data
    } catch (error) {
        throw toApiError(error, 'Unable to mark salary deduction paid')
    }
}

/** The receipt of one sale (reprint). */
export async function getPosReceipt(orderId: string): Promise<PosReceipt> {
    try {
        const { data } = await ErpAxiosBase.get<PosReceipt>(
            `/sd/pos/orders/${encodeURIComponent(orderId)}/receipt`,
        )
        return data
    } catch (error) {
        throw toApiError(error, 'Unable to load the receipt')
    }
}

/** The void transaction recorded for a voided sale. */
export type PosVoidResult = {
    salesOrderId: string
    orderNumber: string
    receiptNumber: string | null
    status: string
    voidedAt: string | null
    voidedBy: string | null
    voidReason: string | null
    tendersCancelled: number
    /** Number of the void transaction recorded after the sale. */
    voidTransactionNumber: string | null
    /** Reversed amount (negative). */
    voidedAmount: number
}

/**
 * Voids a completed sale: the stock returns to the shelf, the tenders are
 * cancelled and a void transaction is recorded after the sale. A reason is
 * required.
 */
export async function voidPosSale(
    orderId: string,
    reason: string,
    voidedBy?: string | null,
): Promise<PosVoidResult> {
    try {
        const { data } = await ErpAxiosBase.post<PosVoidResult>(
            `/sd/pos/orders/${encodeURIComponent(orderId)}/void`,
            { reason: reason.trim(), voidedBy: voidedBy ?? undefined },
        )
        return data
    } catch (error) {
        throw toApiError(error, 'Unable to void the sale')
    }
}

export type PosPaymentCorrectionPreview = {
    salesOrderId: string
    orderNumber: string
    receiptNumber: string | null
    current: {
        paymentStatus: string
        paidAmount: number
        outstandingBalance: number
        tenders: Array<{ method: string; amount: string; status: string; verificationStatus: string }>
    }
    proposed: {
        paymentStatus: string
        paidAmount: number
        outstandingBalance: number
        tenders: Array<{ method: string; amount: number; referenceNumber: string | null }>
    }
    adjustment: {
        lines: Array<{ glAccountId: string; debit: string; credit: string; description: string }>
        total: number
    }
    requiresApproval: boolean
    revenueAndInventoryUnchanged: boolean
}

export type PosPaymentCorrectionResult = {
    correctionId: string
    salesOrderId: string
    status: string
    paymentStatus: string
    paidAmount: number
    outstandingBalance: number
    adjustmentJournalId: string | null
    reason: string
}

/** Preview the balanced payment/AR adjustment before it is posted. */
export async function previewPosPaymentCorrection(
    orderId: string,
    input: {
        targetPaymentStatus: 'UNPAID' | 'PARTIALLY_PAID' | 'PAID'
        reason: string
        tenders?: PosTenderInput[]
        posSessionId?: string | null
        idempotencyKey: string
    },
): Promise<PosPaymentCorrectionPreview> {
    try {
        const { data } = await ErpAxiosBase.post<PosPaymentCorrectionPreview>(
            `/sd/pos/orders/${encodeURIComponent(orderId)}/payment-correction/preview`,
            input,
        )
        return data
    } catch (error) {
        throw toApiError(error, 'Unable to preview the payment correction')
    }
}

/** Apply an authorized POS payment correction through the central FICO engine. */
export async function applyPosPaymentCorrection(
    orderId: string,
    input: {
        targetPaymentStatus: 'UNPAID' | 'PARTIALLY_PAID' | 'PAID'
        reason: string
        tenders?: PosTenderInput[]
        posSessionId?: string | null
        idempotencyKey: string
    },
): Promise<PosPaymentCorrectionResult> {
    try {
        const { data } = await ErpAxiosBase.post<PosPaymentCorrectionResult>(
            `/sd/pos/orders/${encodeURIComponent(orderId)}/payment-correction`,
            input,
        )
        return data
    } catch (error) {
        throw toApiError(error, 'Unable to apply the payment correction')
    }
}

/**
 * Finishes a POS sale whose checkout stopped after the order existed
 * (POST /sd/pos/orders/:id/complete).
 */
export async function completePendingPosSale(
    orderId: string,
    completedBy?: string | null,
): Promise<PosReceipt> {
    try {
        const { data } = await ErpAxiosBase.post<PosReceipt>(
            `/sd/pos/orders/${encodeURIComponent(orderId)}/complete`,
            { completedBy: completedBy ?? undefined },
        )
        return data
    } catch (error) {
        throw toApiError(error, 'Unable to complete the sale')
    }
}

/** Completes the sale: tenders, goods issue, receipt (POST /sd/pos/checkout). */
export async function completePosCheckout(
    payload: PosCheckoutPayload,
): Promise<PosReceipt> {
    try {
        const body = PosCheckoutPayloadSchema.parse(payload)
        const { data } = await ErpAxiosBase.post<PosReceipt>(
            '/sd/pos/checkout',
            body,
        )
        return data
    } catch (error) {
        if (error instanceof z.ZodError) {
            throw new Error(error.issues[0]?.message ?? 'Invalid sale data')
        }
        throw toApiError(error, 'Unable to complete the sale')
    }
}

/** Parks the cart while another customer is served (POST /sd/pos/holds). */
export async function holdPosSale(input: {
    companyId: string
    branchId?: string | null
    posSessionId?: string | null
    customerName?: string | null
    payload: Record<string, unknown>
    createdBy?: string | null
}): Promise<PosHold> {
    try {
        const { data } = await ErpAxiosBase.post<PosHold>('/sd/pos/holds', {
            companyId: input.companyId,
            branchId: input.branchId || undefined,
            posSessionId: input.posSessionId || undefined,
            customerName: input.customerName || undefined,
            payload: input.payload,
            createdBy: input.createdBy || undefined,
        })
        return toHold(data)
    } catch (error) {
        throw toApiError(error, 'Unable to hold the sale')
    }
}

/** Held sales of a company (GET /sd/pos/holds). */
export async function listPosHolds(params: {
    companyId: string
    branchId?: string | null
    status?: string
}): Promise<PosHold[]> {
    try {
        const { data } = await ErpAxiosBase.get<PosHold[]>('/sd/pos/holds', {
            params: {
                companyId: params.companyId,
                branchId: params.branchId || undefined,
                status: params.status,
            },
        })
        return data.map(toHold)
    } catch (error) {
        throw toApiError(error, 'Unable to load the held sales')
    }
}

/** Takes a held sale back into the cart (POST /sd/pos/holds/:id/resume). */
export async function resumePosHold(id: string): Promise<PosHold> {
    try {
        const { data } = await ErpAxiosBase.post<PosHold>(
            `/sd/pos/holds/${encodeURIComponent(id)}/resume`,
            {},
        )
        return toHold(data)
    } catch (error) {
        throw toApiError(error, 'Unable to resume the held sale')
    }
}

/** Drops a held sale (POST /sd/pos/holds/:id/discard). */
export async function discardPosHold(id: string): Promise<PosHold> {
    try {
        const { data } = await ErpAxiosBase.post<PosHold>(
            `/sd/pos/holds/${encodeURIComponent(id)}/discard`,
            {},
        )
        return toHold(data)
    } catch (error) {
        throw toApiError(error, 'Unable to discard the held sale')
    }
}

// ── Receivables & Collections ──────────────────────────────────────

export type PosReceivable = {
    id: string
    salesOrderId: string
    orderNumber: string
    receiptNumber: string | null
    customerName: string | null
    customerId: string
    employeeId: string | null
    originalTotal: number
    originalAmount: number
    paidAmount: number
    pendingAmount: number
    balance: number
    status: string
    isOverdue: boolean
    dueDate: string | null
    saleDate: string
    createdAt: string
}

export type ReceivableSummary = {
    totalOutstanding: number
    totalOverdue: number
    totalCustomerReceivables: number
    totalEmployeeLoanBalance: number
    totalPendingVerification: number
    openCount: number
    overdueCount: number
}

export type CollectionReceipt = {
    collectionNumber: string
    salesOrderId: string
    orderNumber: string
    receiptNumber: string | null
    customerName: string | null
    collectionDate: string
    previousBalance: number
    collectedAmount: number
    remainingBalance: number
    tenders: Array<{
        method: string
        amount: number
        referenceNumber: string | null
        status: string
    }>
    collectedBy: string | null
}

export async function listReceivables(
    companyId: string,
    opts: { status?: string; search?: string; limit?: number } = {},
): Promise<PosReceivable[]> {
    const params = new URLSearchParams({ companyId })
    if (opts.status) params.set('status', opts.status)
    if (opts.search) params.set('search', opts.search)
    if (opts.limit) params.set('limit', String(opts.limit))
    const { data } = await ErpAxiosBase.get<PosReceivable[]>(
        `/sd/pos/receivables?${params}`,
    )
    return data
}

export async function getReceivableSummary(
    companyId: string,
): Promise<ReceivableSummary> {
    const { data } = await ErpAxiosBase.get<ReceivableSummary>(
        `/sd/pos/receivables/summary?companyId=${encodeURIComponent(companyId)}`,
    )
    return data
}

export async function collectPayment(
    salesOrderId: string,
    input: {
        tenders: Array<{
            method: string
            amount: number
            tenderAmount?: number
            referenceNumber?: string
            bankName?: string
            transactionDate?: string
            employeeNumber?: string
            verifiedBy?: string
        }>
        posSessionId?: string
        collectedBy?: string
        idempotencyKey?: string
    },
): Promise<CollectionReceipt> {
    const { data } = await ErpAxiosBase.post<CollectionReceipt>(
        `/sd/pos/orders/${encodeURIComponent(salesOrderId)}/collections`,
        input,
    )
    return data
}

/** Verify an initial pending tender and post it as an AR collection. */
export async function verifyPendingPayment(
    paymentId: string,
    verifiedBy: string,
): Promise<CollectionReceipt> {
    const { data } = await ErpAxiosBase.post<CollectionReceipt>(
        `/sd/pos/payments/${encodeURIComponent(paymentId)}/verify`,
        { verifiedBy },
    )
    return data
}

export async function getCollectionReceipt(
    collectionId: string,
): Promise<CollectionReceipt> {
    const { data } = await ErpAxiosBase.get<CollectionReceipt>(
        `/sd/pos/collections/${encodeURIComponent(collectionId)}/receipt`,
    )
    return data
}

export type PosSaleAccountingReconcileResult = {
    orderNumber: string
    dryRun: boolean
    action: 'NONE' | 'WOULD_RETRY' | 'RETRIED'
    notes: string[]
}

export async function reconcilePosSaleAccounting(
    salesOrderId: string,
    dryRun = true,
): Promise<PosSaleAccountingReconcileResult> {
    const { data } = await ErpAxiosBase.post<PosSaleAccountingReconcileResult>(
        `/sd/pos/orders/${encodeURIComponent(salesOrderId)}/accounting/reconcile`,
        {},
        { params: { dryRun: dryRun ? 'true' : 'false' } },
    )
    return data
}

export { newIdempotencyKey }
