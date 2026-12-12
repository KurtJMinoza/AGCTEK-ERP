import {
    apDeriveOpenAmount,
    apOpenItemStatusFromBalance,
    parseApOpenItemStatusFilter,
    resolveApAllocationMode,
} from './fico-ap-open-item-balance'

describe('fico-ap-open-item-balance (Phase 09 / 13)', () => {
    it('keeps OPEN when nothing is allocated', () => {
        expect(apOpenItemStatusFromBalance(100, 100)).toBe('OPEN')
    })

    it('marks PARTIALLY_CLEARED after a partial payment', () => {
        expect(apOpenItemStatusFromBalance(100, 40)).toBe('PARTIALLY_CLEARED')
    })

    it('marks CLEARED when residual is within tolerance', () => {
        expect(apOpenItemStatusFromBalance(100, 0)).toBe('CLEARED')
        expect(apOpenItemStatusFromBalance(100, 0.005)).toBe('CLEARED')
    })

    it('marks REVERSED independently of amounts', () => {
        expect(apOpenItemStatusFromBalance(100, 100, true)).toBe('REVERSED')
    })

    it('derives remaining open from payments and clearings', () => {
        // Invoice 100 − payment 60 − credit clearing 40 = 0
        expect(
            apDeriveOpenAmount({
                originalAmount: 100,
                allocatedPayments: 60,
                allocatedClearings: 40,
            }).toString(),
        ).toBe('0')
        expect(
            apDeriveOpenAmount({
                originalAmount: 100,
                allocatedPayments: 60,
                allocatedClearings: 0,
            }).toString(),
        ).toBe('40')
    })

    it('subtracts residual transfers so residual-item clearing does not double-count', () => {
        // Invoice 100 − payment 60 − residual out 40 = 0 (parent closed; residual OI holds 40)
        expect(
            apDeriveOpenAmount({
                originalAmount: 100,
                allocatedPayments: 60,
                allocatedClearings: 0,
                residualTransferredOut: 40,
            }).toString(),
        ).toBe('0')
    })

    it('resolves FULL / PARTIAL / RESIDUAL_ITEM modes', () => {
        expect(resolveApAllocationMode(undefined, 100, 100).mode).toBe('FULL')
        expect(resolveApAllocationMode('PARTIAL', 40, 100).mode).toBe('PARTIAL')
        expect(resolveApAllocationMode('RESIDUAL_ITEM', 40, 100).mode).toBe(
            'RESIDUAL_ITEM',
        )
        expect(resolveApAllocationMode('RESIDUAL_ITEM', 100, 100).error).toMatch(
            /RESIDUAL_ITEM/,
        )
        expect(resolveApAllocationMode('FULL', 40, 100).error).toMatch(/FULL/)
    })

    it('parses status filters including ALL and CSV', () => {
        expect(parseApOpenItemStatusFilter(undefined)).toEqual({
            in: ['OPEN', 'PARTIALLY_CLEARED'],
        })
        expect(parseApOpenItemStatusFilter('ALL')).toBeUndefined()
        expect(parseApOpenItemStatusFilter('CLEARED')).toBe('CLEARED')
        expect(parseApOpenItemStatusFilter('OPEN,PARTIALLY_CLEARED')).toEqual({
            in: ['OPEN', 'PARTIALLY_CLEARED'],
        })
    })
})
