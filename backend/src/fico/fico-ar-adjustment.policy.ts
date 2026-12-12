/**
 * Phase 12 — customer credit memo / debit memo / advance / write-off reason catalog.
 * Separates FICO AR adjustments from SD sales-return event accounting.
 */

export const AR_ADJUSTMENT_REASON_CODES = [
    'PRICE_ALLOWANCE',
    'COMMERCIAL_CREDIT',
    'BILLING_ERROR',
    'TAX_CORRECTION',
    'ADDITIONAL_CHARGE',
    'CUSTOMER_ADVANCE',
    'BAD_DEBT_WRITE_OFF',
    'OTHER',
] as const

export type ArAdjustmentReasonCode = (typeof AR_ADJUSTMENT_REASON_CODES)[number]

export type ArAdjustmentDocumentType =
    | 'CREDIT_MEMO'
    | 'DEBIT_MEMO'
    | 'ADVANCE'
    | 'WRITE_OFF'

export type ArAdjustmentReasonDefinition = {
    code: ArAdjustmentReasonCode
    label: string
    allowsCreditMemo: boolean
    allowsDebitMemo: boolean
    allowsAdvance: boolean
    allowsWriteOff: boolean
    /** Preferred determination keys (never hardcoded G/L). */
    offsetTransactionKeys: string[]
    requiresReferencedDocument: boolean
    requiresDetailReason: boolean
    requiresApproval: boolean
}

export const AR_ADJUSTMENT_REASON_CATALOG: Record<
    ArAdjustmentReasonCode,
    ArAdjustmentReasonDefinition
> = {
    PRICE_ALLOWANCE: {
        code: 'PRICE_ALLOWANCE',
        label: 'Price allowance / commercial discount',
        allowsCreditMemo: true,
        allowsDebitMemo: false,
        allowsAdvance: false,
        allowsWriteOff: false,
        offsetTransactionKeys: ['SALES_RETURN', 'SALES_DISCOUNT', 'AP_ADJUSTMENT'],
        requiresReferencedDocument: true,
        requiresDetailReason: false,
        requiresApproval: false,
    },
    COMMERCIAL_CREDIT: {
        code: 'COMMERCIAL_CREDIT',
        label: 'Commercial credit (non-return)',
        allowsCreditMemo: true,
        allowsDebitMemo: false,
        allowsAdvance: false,
        allowsWriteOff: false,
        offsetTransactionKeys: ['SALES_RETURN', 'AP_ADJUSTMENT'],
        requiresReferencedDocument: false,
        requiresDetailReason: false,
        requiresApproval: false,
    },
    BILLING_ERROR: {
        code: 'BILLING_ERROR',
        label: 'Billing error correction',
        allowsCreditMemo: true,
        allowsDebitMemo: true,
        allowsAdvance: false,
        allowsWriteOff: false,
        offsetTransactionKeys: ['SALES_RETURN', 'SALES_REVENUE', 'AP_ADJUSTMENT'],
        requiresReferencedDocument: true,
        requiresDetailReason: true,
        requiresApproval: false,
    },
    TAX_CORRECTION: {
        code: 'TAX_CORRECTION',
        label: 'Output tax correction',
        allowsCreditMemo: true,
        allowsDebitMemo: true,
        allowsAdvance: false,
        allowsWriteOff: false,
        offsetTransactionKeys: ['OUTPUT_TAX', 'SALES_RETURN', 'AP_ADJUSTMENT'],
        requiresReferencedDocument: true,
        requiresDetailReason: true,
        requiresApproval: false,
    },
    ADDITIONAL_CHARGE: {
        code: 'ADDITIONAL_CHARGE',
        label: 'Additional customer charge',
        allowsCreditMemo: false,
        allowsDebitMemo: true,
        allowsAdvance: false,
        allowsWriteOff: false,
        offsetTransactionKeys: ['SALES_REVENUE', 'AP_ADJUSTMENT'],
        requiresReferencedDocument: false,
        requiresDetailReason: false,
        requiresApproval: false,
    },
    CUSTOMER_ADVANCE: {
        code: 'CUSTOMER_ADVANCE',
        label: 'Customer advance / deposit',
        allowsCreditMemo: false,
        allowsDebitMemo: false,
        allowsAdvance: true,
        allowsWriteOff: false,
        offsetTransactionKeys: ['CUSTOMER_ADVANCE', 'BANK_ACCOUNT'],
        requiresReferencedDocument: false,
        requiresDetailReason: false,
        requiresApproval: false,
    },
    BAD_DEBT_WRITE_OFF: {
        code: 'BAD_DEBT_WRITE_OFF',
        label: 'Receivable write-off',
        allowsCreditMemo: false,
        allowsDebitMemo: false,
        allowsAdvance: false,
        allowsWriteOff: true,
        offsetTransactionKeys: [
            'DOUBTFUL_ACCOUNT_ALLOWANCE',
            'BAD_DEBT_EXPENSE',
            'AP_ADJUSTMENT',
        ],
        requiresReferencedDocument: true,
        requiresDetailReason: true,
        requiresApproval: true,
    },
    OTHER: {
        code: 'OTHER',
        label: 'Other approved AR adjustment',
        allowsCreditMemo: true,
        allowsDebitMemo: true,
        allowsAdvance: true,
        allowsWriteOff: true,
        offsetTransactionKeys: ['AP_ADJUSTMENT', 'SALES_RETURN', 'SALES_REVENUE'],
        requiresReferencedDocument: false,
        requiresDetailReason: true,
        requiresApproval: true,
    },
}

export function listArAdjustmentReasons(documentType: ArAdjustmentDocumentType) {
    return Object.values(AR_ADJUSTMENT_REASON_CATALOG).filter((row) => {
        if (documentType === 'CREDIT_MEMO') return row.allowsCreditMemo
        if (documentType === 'DEBIT_MEMO') return row.allowsDebitMemo
        if (documentType === 'ADVANCE') return row.allowsAdvance
        return row.allowsWriteOff
    })
}

export function resolveArAdjustmentReason(
    documentType: ArAdjustmentDocumentType,
    reasonCode?: string | null,
): ArAdjustmentReasonDefinition {
    const fallback =
        documentType === 'WRITE_OFF'
            ? AR_ADJUSTMENT_REASON_CATALOG.BAD_DEBT_WRITE_OFF
            : documentType === 'ADVANCE'
              ? AR_ADJUSTMENT_REASON_CATALOG.CUSTOMER_ADVANCE
              : documentType === 'DEBIT_MEMO'
                ? AR_ADJUSTMENT_REASON_CATALOG.ADDITIONAL_CHARGE
                : AR_ADJUSTMENT_REASON_CATALOG.COMMERCIAL_CREDIT
    if (!reasonCode?.trim()) return fallback
    const hit = AR_ADJUSTMENT_REASON_CATALOG[reasonCode.trim() as ArAdjustmentReasonCode]
    if (!hit) {
        throw new Error(`Unknown AR adjustment reason code: ${reasonCode}`)
    }
    const allowed =
        (documentType === 'CREDIT_MEMO' && hit.allowsCreditMemo) ||
        (documentType === 'DEBIT_MEMO' && hit.allowsDebitMemo) ||
        (documentType === 'ADVANCE' && hit.allowsAdvance) ||
        (documentType === 'WRITE_OFF' && hit.allowsWriteOff)
    if (!allowed) {
        throw new Error(
            `Reason ${hit.code} is not valid for AR document type ${documentType}.`,
        )
    }
    return hit
}
