/**
 * Phase 14 — supplier credit memo / debit adjustment reason catalog and offset routing.
 * Accounting direction depends on memoOrigin + documentType; never edit posted invoices.
 */

export const AP_ADJUSTMENT_REASON_CODES = [
    'RETURNED_GOODS',
    'OVERBILLING',
    'PRICE_CORRECTION',
    'SUPPLIER_DISCOUNT',
    'TAX_CORRECTION',
    'SERVICE_CANCELLATION',
    'OTHER',
    'ADDITIONAL_CHARGE',
] as const

export type ApAdjustmentReasonCode = (typeof AP_ADJUSTMENT_REASON_CODES)[number]

export const AP_MEMO_ORIGINS = [
    'SUPPLIER_CREDIT_MEMO',
    'BUYER_DEBIT_MEMO',
    'SUPPLIER_ADDITIONAL_CHARGE',
] as const

export type ApMemoOrigin = (typeof AP_MEMO_ORIGINS)[number]

export type ApOffsetRoute = 'EXPENSE' | 'GRIR' | 'DISCOUNT' | 'TAX' | 'OTHER'

export type ApAdjustmentReasonDefinition = {
    code: ApAdjustmentReasonCode
    label: string
    /** Liability-reducing credit memo reasons (Dr AP). */
    allowsCreditMemo: boolean
    /** Payable-increasing debit adjustment reasons (Cr AP). */
    allowsDebitAdjustment: boolean
    offsetRoute: ApOffsetRoute
    /** Preferred determination key, then fallbacks. */
    transactionKeyCodes: string[]
    /** Require linked original AP invoice/open document. */
    requiresReferencedDocument: boolean
    /** Require posted MM supplier return (inventory already reduced). */
    requiresSupplierReturn: boolean
    /** Free-text reason required. */
    requiresDetailReason: boolean
}

export const AP_ADJUSTMENT_REASON_CATALOG: Record<
    ApAdjustmentReasonCode,
    ApAdjustmentReasonDefinition
> = {
    RETURNED_GOODS: {
        code: 'RETURNED_GOODS',
        label: 'Returned goods',
        allowsCreditMemo: true,
        allowsDebitAdjustment: false,
        offsetRoute: 'GRIR',
        transactionKeyCodes: ['GR_IR', 'GR_IR_ADJUSTMENT'],
        requiresReferencedDocument: false,
        requiresSupplierReturn: true,
        requiresDetailReason: false,
    },
    OVERBILLING: {
        code: 'OVERBILLING',
        label: 'Overbilling',
        allowsCreditMemo: true,
        allowsDebitAdjustment: false,
        offsetRoute: 'EXPENSE',
        transactionKeyCodes: ['PURCHASE_EXPENSE', 'AP_ADJUSTMENT', 'SUPPLIER_INVOICE'],
        requiresReferencedDocument: true,
        requiresSupplierReturn: false,
        requiresDetailReason: false,
    },
    PRICE_CORRECTION: {
        code: 'PRICE_CORRECTION',
        label: 'Price correction',
        allowsCreditMemo: true,
        allowsDebitAdjustment: false,
        offsetRoute: 'EXPENSE',
        transactionKeyCodes: ['PURCHASE_EXPENSE', 'AP_ADJUSTMENT', 'SUPPLIER_INVOICE'],
        requiresReferencedDocument: true,
        requiresSupplierReturn: false,
        requiresDetailReason: false,
    },
    SUPPLIER_DISCOUNT: {
        code: 'SUPPLIER_DISCOUNT',
        label: 'Supplier discount',
        allowsCreditMemo: true,
        allowsDebitAdjustment: false,
        offsetRoute: 'DISCOUNT',
        transactionKeyCodes: ['PURCHASE_DISCOUNT', 'AP_ADJUSTMENT', 'PURCHASE_EXPENSE'],
        requiresReferencedDocument: false,
        requiresSupplierReturn: false,
        requiresDetailReason: false,
    },
    TAX_CORRECTION: {
        code: 'TAX_CORRECTION',
        label: 'Tax correction',
        allowsCreditMemo: true,
        allowsDebitAdjustment: false,
        offsetRoute: 'TAX',
        transactionKeyCodes: ['NONRECOVERABLE_TAX', 'AP_ADJUSTMENT', 'PURCHASE_EXPENSE'],
        requiresReferencedDocument: true,
        requiresSupplierReturn: false,
        requiresDetailReason: true,
    },
    SERVICE_CANCELLATION: {
        code: 'SERVICE_CANCELLATION',
        label: 'Service cancellation',
        allowsCreditMemo: true,
        allowsDebitAdjustment: false,
        offsetRoute: 'EXPENSE',
        transactionKeyCodes: ['PURCHASE_EXPENSE', 'AP_ADJUSTMENT', 'SUPPLIER_INVOICE'],
        requiresReferencedDocument: false,
        requiresSupplierReturn: false,
        requiresDetailReason: false,
    },
    OTHER: {
        code: 'OTHER',
        label: 'Other approved liability reduction',
        allowsCreditMemo: true,
        allowsDebitAdjustment: false,
        offsetRoute: 'OTHER',
        transactionKeyCodes: ['AP_ADJUSTMENT', 'PURCHASE_EXPENSE', 'SUPPLIER_INVOICE'],
        requiresReferencedDocument: false,
        requiresSupplierReturn: false,
        requiresDetailReason: true,
    },
    ADDITIONAL_CHARGE: {
        code: 'ADDITIONAL_CHARGE',
        label: 'Supplier additional charge',
        allowsCreditMemo: false,
        allowsDebitAdjustment: true,
        offsetRoute: 'EXPENSE',
        transactionKeyCodes: ['PURCHASE_EXPENSE', 'AP_ADJUSTMENT', 'SUPPLIER_INVOICE'],
        requiresReferencedDocument: false,
        requiresSupplierReturn: false,
        requiresDetailReason: true,
    },
}

export function resolveApMemoOrigin(input: {
    documentType: 'CREDIT_MEMO' | 'DEBIT_ADJUSTMENT' | 'ADVANCE'
    memoOrigin?: string | null
}): ApMemoOrigin | null {
    if (input.documentType === 'ADVANCE') return null
    const raw = (input.memoOrigin ?? '').trim().toUpperCase()
    if (input.documentType === 'DEBIT_ADJUSTMENT') {
        if (raw === 'BUYER_DEBIT_MEMO' || raw === 'SUPPLIER_CREDIT_MEMO') {
            throw new Error(
                'Buyer debit memos and supplier credit memos reduce payable and must use documentType CREDIT_MEMO.',
            )
        }
        return 'SUPPLIER_ADDITIONAL_CHARGE'
    }
    if (raw === 'BUYER_DEBIT_MEMO') return 'BUYER_DEBIT_MEMO'
    if (raw === 'SUPPLIER_ADDITIONAL_CHARGE') {
        throw new Error(
            'Supplier additional charges increase payable and must use documentType DEBIT_ADJUSTMENT.',
        )
    }
    return 'SUPPLIER_CREDIT_MEMO'
}

export function resolveApAdjustmentReason(
    documentType: 'CREDIT_MEMO' | 'DEBIT_ADJUSTMENT' | 'ADVANCE',
    reasonCode?: string | null,
): ApAdjustmentReasonDefinition | null {
    if (documentType === 'ADVANCE') return null
    const code = (reasonCode ?? '').trim().toUpperCase() as ApAdjustmentReasonCode
    if (!code) {
        throw new Error('Adjustment reasonCode is required for credit memos and debit adjustments.')
    }
    const def = AP_ADJUSTMENT_REASON_CATALOG[code]
    if (!def) {
        throw new Error(`Unknown AP adjustment reasonCode: ${reasonCode}`)
    }
    if (documentType === 'CREDIT_MEMO' && !def.allowsCreditMemo) {
        throw new Error(`Reason ${code} cannot be posted as a credit memo.`)
    }
    if (documentType === 'DEBIT_ADJUSTMENT' && !def.allowsDebitAdjustment) {
        throw new Error(
            `Reason ${code} cannot be posted as a debit adjustment. Use CREDIT_MEMO for liability reductions.`,
        )
    }
    return def
}

export function listApAdjustmentReasons(documentType?: string) {
    return Object.values(AP_ADJUSTMENT_REASON_CATALOG).filter((row) => {
        if (!documentType) return true
        if (documentType === 'CREDIT_MEMO') return row.allowsCreditMemo
        if (documentType === 'DEBIT_ADJUSTMENT') return row.allowsDebitAdjustment
        return true
    })
}
