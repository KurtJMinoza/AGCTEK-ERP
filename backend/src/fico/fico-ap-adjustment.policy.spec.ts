import {
    listApAdjustmentReasons,
    resolveApAdjustmentReason,
    resolveApMemoOrigin,
} from './fico-ap-adjustment.policy'

describe('fico-ap-adjustment.policy (Phase 14)', () => {
    it('routes returned goods to GR/IR and never allows debit-adjustment', () => {
        const reason = resolveApAdjustmentReason('CREDIT_MEMO', 'RETURNED_GOODS')
        expect(reason?.offsetRoute).toBe('GRIR')
        expect(reason?.requiresSupplierReturn).toBe(true)
        expect(reason?.transactionKeyCodes[0]).toBe('GR_IR')
        expect(() =>
            resolveApAdjustmentReason('DEBIT_ADJUSTMENT', 'RETURNED_GOODS'),
        ).toThrow(/cannot be posted as a debit adjustment/)
    })

    it('maps buyer debit memo to credit-memo economics', () => {
        expect(
            resolveApMemoOrigin({
                documentType: 'CREDIT_MEMO',
                memoOrigin: 'BUYER_DEBIT_MEMO',
            }),
        ).toBe('BUYER_DEBIT_MEMO')
        expect(() =>
            resolveApMemoOrigin({
                documentType: 'DEBIT_ADJUSTMENT',
                memoOrigin: 'BUYER_DEBIT_MEMO',
            }),
        ).toThrow(/CREDIT_MEMO/)
    })

    it('forces supplier additional charge on debit adjustments', () => {
        expect(
            resolveApMemoOrigin({
                documentType: 'DEBIT_ADJUSTMENT',
                memoOrigin: null,
            }),
        ).toBe('SUPPLIER_ADDITIONAL_CHARGE')
        const reason = resolveApAdjustmentReason('DEBIT_ADJUSTMENT', 'ADDITIONAL_CHARGE')
        expect(reason?.allowsDebitAdjustment).toBe(true)
        expect(reason?.allowsCreditMemo).toBe(false)
    })

    it('lists reasons filtered by document type', () => {
        const credit = listApAdjustmentReasons('CREDIT_MEMO')
        const debit = listApAdjustmentReasons('DEBIT_ADJUSTMENT')
        expect(credit.every((r) => r.allowsCreditMemo)).toBe(true)
        expect(debit).toHaveLength(1)
        expect(debit[0].code).toBe('ADDITIONAL_CHARGE')
    })
})
