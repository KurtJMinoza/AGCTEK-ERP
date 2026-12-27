import { Decimal } from '@prisma/client/runtime/library'
import {
    addUtcMonths,
    initialRebateStatus,
    netProductBase,
    payableAt,
    purchaseEligible,
    rebateAmount,
    rebateBaseAmount,
    reversalAmount,
} from './rebate-engine'

describe('reseller rebate engine', () => {
    const purchasedAt = new Date('2026-06-15T00:00:00.000Z')
    const capturedAt = new Date('2026-06-01T00:00:00.000Z')
    const policy = {
        rebateBase: 'NET_PRODUCT' as const,
        packageEarnsRebate: false,
        rebateHoldDays: 7,
        rebateMaxMonths: null,
        rebateMaxOrders: null,
    }

    it('pays 2% of the net product total and leaves shipping and tax out', () => {
        const base = netProductBase({
            subtotal: new Decimal('5000'),
            discountAmount: new Decimal('0'),
            lineTotals: [],
        })
        expect(base.toFixed(2)).toBe('5000.00')
        expect(rebateAmount(base, new Decimal('2')).toFixed(2)).toBe('100.00')
        const withHeader = rebateBaseAmount(policy, {
            purchasedAt,
            subtotal: new Decimal('5000'),
            discountAmount: new Decimal('200'),
            totalAmount: new Decimal('5400'),
            lineTotals: [],
            packagePurchase: false,
        })
        expect(withHeader.toFixed(2)).toBe('4800.00')
        expect(
            rebateBaseAmount(
                { rebateBase: 'INVOICE_TOTAL' },
                {
                    purchasedAt,
                    subtotal: new Decimal('5000'),
                    discountAmount: new Decimal('0'),
                    totalAmount: new Decimal('5600'),
                    lineTotals: [],
                    packagePurchase: false,
                },
            ).toFixed(2),
        ).toBe('5600.00')
    })

    it('sums line totals when the order has no subtotal', () => {
        expect(
            netProductBase({
                subtotal: null,
                discountAmount: new Decimal('10'),
                lineTotals: [new Decimal('80'), new Decimal('20')],
            }).toFixed(2),
        ).toBe('90.00')
    })

    it('refuses a package, a purchase before the referral, and a purchase past the limits', () => {
        expect(
            purchaseEligible({
                purchasedAt,
                capturedAt,
                priorOrderCount: 0,
                packagePurchase: true,
                policy,
            }).ok,
        ).toBe(false)
        expect(
            purchaseEligible({
                purchasedAt: new Date('2026-05-01T00:00:00.000Z'),
                capturedAt,
                priorOrderCount: 0,
                packagePurchase: false,
                policy,
            }),
        ).toEqual({ ok: false, reason: 'before-capture' })
        expect(
            purchaseEligible({
                purchasedAt: addUtcMonths(capturedAt, 3),
                capturedAt,
                priorOrderCount: 0,
                packagePurchase: false,
                policy: { ...policy, rebateMaxMonths: 3 },
            }),
        ).toEqual({ ok: false, reason: 'max-months' })
        expect(
            purchaseEligible({
                purchasedAt,
                capturedAt,
                priorOrderCount: 2,
                packagePurchase: false,
                policy: { ...policy, rebateMaxOrders: 2 },
            }),
        ).toEqual({ ok: false, reason: 'max-orders' })
        expect(
            purchaseEligible({
                purchasedAt,
                capturedAt,
                priorOrderCount: 4,
                packagePurchase: false,
                policy,
            }).ok,
        ).toBe(true)
    })

    it('holds a new rebate and lets a zero hold become payable immediately', () => {
        const earned = new Date('2026-06-15T08:00:00.000Z')
        expect(initialRebateStatus(7)).toBe('PENDING')
        expect(payableAt(earned, 7).toISOString()).toBe('2026-06-22T08:00:00.000Z')
        expect(initialRebateStatus(0)).toBe('APPROVED')
    })

    it('reverses the open amount, or only the refunded product portion', () => {
        const open = new Decimal('100')
        expect(reversalAmount(open, null, new Decimal('2')).toFixed(2)).toBe('100.00')
        expect(reversalAmount(open, new Decimal('2500'), new Decimal('2')).toFixed(2)).toBe('50.00')
        expect(reversalAmount(new Decimal('10'), new Decimal('5000'), new Decimal('2')).toFixed(2)).toBe('10.00')
        expect(reversalAmount(open, new Decimal('0'), new Decimal('2')).toFixed(2)).toBe('0.00')
    })
})
