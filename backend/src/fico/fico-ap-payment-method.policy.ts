import {
    FICO_TREASURY_PAYMENT_METHOD_HINTS,
    type FicoTreasuryPaymentMethodHint,
} from './fico-treasury-payment-determination.policy'

/** AP disbursement methods (extends treasury hints with supplier-specific codes). */
const AP_EXTRA_HINTS: FicoTreasuryPaymentMethodHint[] = [
    {
        paymentMethodCode: 'ELECTRONIC',
        label: 'Electronic disbursement',
        typicalTransactionKeys: ['BANK_CLEARING', 'BANK_ACCOUNT', 'PAYMENT_CLEARING'],
        settlementPattern: 'CLEARING_THEN_BANK',
    },
    {
        paymentMethodCode: 'OTHER',
        label: 'Other configured disbursement',
        typicalTransactionKeys: ['BANK_ACCOUNT', 'PAYMENT_CLEARING', 'CASH_ON_HAND'],
        settlementPattern: 'IMMEDIATE_CASH',
        notes: 'Falls back to company determination / treasury account configuration.',
    },
]

export const FICO_AP_PAYMENT_METHOD_HINTS: FicoTreasuryPaymentMethodHint[] = [
    ...FICO_TREASURY_PAYMENT_METHOD_HINTS,
    ...AP_EXTRA_HINTS,
]

export type ApSettlementPattern =
    | 'IMMEDIATE_CASH'
    | 'CLEARING_THEN_BANK'
    | 'PETTY_CASH'
    | 'RECEIVABLE'

export function apPaymentSettlementPattern(
    paymentMethodCode: string | null | undefined,
): ApSettlementPattern {
    const code = (paymentMethodCode ?? 'BANK_TRANSFER').trim().toUpperCase()
    const hint = FICO_AP_PAYMENT_METHOD_HINTS.find(
        (row) => row.paymentMethodCode.toUpperCase() === code,
    )
    return (hint?.settlementPattern as ApSettlementPattern) ?? 'CLEARING_THEN_BANK'
}

/** Transaction key used for the AP payment credit (disbursement) side. */
export function apPaymentDisbursementTransactionKey(
    paymentMethodCode: string | null | undefined,
): string {
    const pattern = apPaymentSettlementPattern(paymentMethodCode)
    if (pattern === 'IMMEDIATE_CASH') return 'CASH_ON_HAND'
    if (pattern === 'PETTY_CASH') return 'PETTY_CASH'
    if (pattern === 'CLEARING_THEN_BANK') return 'BANK_CLEARING'
    return 'BANK_ACCOUNT'
}

export function apPaymentUsesBankClearing(
    paymentMethodCode: string | null | undefined,
): boolean {
    return apPaymentSettlementPattern(paymentMethodCode) === 'CLEARING_THEN_BANK'
}
