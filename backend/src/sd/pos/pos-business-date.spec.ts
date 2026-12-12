import {
    assertPosBusinessDateNotFuture,
    parsePosBusinessDate,
    resolvePosTransactionDate,
} from './pos-business-date'

describe('pos-business-date', () => {
    it('parses YYYY-MM-DD as UTC noon', () => {
        const date = parsePosBusinessDate('2026-11-28')
        expect(date?.toISOString()).toBe('2026-11-28T12:00:00.000Z')
    })

    it('rejects invalid calendar days', () => {
        expect(() => parsePosBusinessDate('2026-02-31')).toThrow(
            /Invalid business date/,
        )
    })

    it('uses session override when resolving transaction date', () => {
        const override = parsePosBusinessDate('2026-11-20')!
        expect(resolvePosTransactionDate(override).toISOString()).toBe(
            '2026-11-20T12:00:00.000Z',
        )
    })

    it('blocks future business dates', () => {
        const tomorrow = new Date()
        tomorrow.setUTCDate(tomorrow.getUTCDate() + 2)
        const future = parsePosBusinessDate(
            tomorrow.toISOString().slice(0, 10),
        )!
        expect(() => assertPosBusinessDateNotFuture(future)).toThrow(
            /cannot be in the future/,
        )
    })
})
