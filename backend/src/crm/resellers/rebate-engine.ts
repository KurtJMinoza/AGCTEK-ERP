import { Decimal } from '@prisma/client/runtime/library'

export const REBATE_BASES = ['NET_PRODUCT', 'INVOICE_TOTAL'] as const
export type RebateBase = (typeof REBATE_BASES)[number]

export const REBATE_STATUSES = ['PENDING', 'APPROVED', 'PAID', 'REVERSED'] as const
export type RebateStatus = (typeof REBATE_STATUSES)[number]

export type RebatePolicy = {
    rebateBase: RebateBase
    packageEarnsRebate: boolean
    rebateHoldDays: number
    rebateMaxMonths: number | null
    rebateMaxOrders: number | null
}

export type RebatePurchase = {
    purchasedAt: Date
    subtotal: Decimal | null
    discountAmount: Decimal
    totalAmount: Decimal
    lineTotals: Decimal[]
    /** True only when this order is the package fee sold as a sales order. */
    packagePurchase: boolean
}

const money = (value: Decimal) => value.toDecimalPlaces(2)

export function addUtcMonths(value: Date, months: number): Date {
    const day = value.getUTCDate()
    const shifted = new Date(
        Date.UTC(
            value.getUTCFullYear(),
            value.getUTCMonth() + months,
            1,
            value.getUTCHours(),
            value.getUTCMinutes(),
            value.getUTCSeconds(),
            value.getUTCMilliseconds(),
        ),
    )
    const lastDay = new Date(
        Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth() + 1, 0),
    ).getUTCDate()
    shifted.setUTCDate(Math.min(day, lastDay))
    return shifted
}

/** Merchandise after line and header discounts. Shipping and tax stay out. */
export function netProductBase(purchase: Pick<RebatePurchase, 'subtotal' | 'discountAmount' | 'lineTotals'>): Decimal {
    const subtotal =
        purchase.subtotal ??
        purchase.lineTotals.reduce((sum, line) => sum.plus(line), new Decimal(0))
    const net = subtotal.minus(purchase.discountAmount)
    return net.gt(0) ? money(net) : new Decimal(0)
}

export function rebateBaseAmount(policy: Pick<RebatePolicy, 'rebateBase'>, purchase: RebatePurchase): Decimal {
    if (policy.rebateBase === 'INVOICE_TOTAL') {
        return purchase.totalAmount.gt(0) ? money(purchase.totalAmount) : new Decimal(0)
    }
    return netProductBase(purchase)
}

export function rebateAmount(base: Decimal, rebatePct: Decimal): Decimal {
    if (base.lte(0) || rebatePct.lte(0)) return new Decimal(0)
    return money(base.mul(rebatePct).div(100))
}

export function purchaseEligible(input: {
    purchasedAt: Date
    capturedAt: Date
    priorOrderCount: number
    packagePurchase: boolean
    policy: RebatePolicy
}): { ok: true } | { ok: false; reason: string } {
    if (input.packagePurchase && !input.policy.packageEarnsRebate) {
        return { ok: false, reason: 'package' }
    }
    if (input.purchasedAt.getTime() < input.capturedAt.getTime()) {
        return { ok: false, reason: 'before-capture' }
    }
    const maxMonths = input.policy.rebateMaxMonths
    if (maxMonths != null && input.purchasedAt.getTime() >= addUtcMonths(input.capturedAt, maxMonths).getTime()) {
        return { ok: false, reason: 'max-months' }
    }
    const maxOrders = input.policy.rebateMaxOrders
    if (maxOrders != null && input.priorOrderCount >= maxOrders) {
        return { ok: false, reason: 'max-orders' }
    }
    return { ok: true }
}

export function payableAt(earnedAt: Date, holdDays: number): Date {
    const days = Math.max(0, holdDays)
    return new Date(earnedAt.getTime() + days * 24 * 60 * 60 * 1000)
}

export type RebateDeliveryFacts = {
    channel: string
    shippedAt: Date | null
    deliveredAt: Date | null
    shipToAddressLine1: string | null
}

/**
 * When the hold starts. A counter sale is handed over when paid. A shipped order
 * starts at delivery, never before payment. null means it is still awaiting delivery.
 */
export function holdStartsAt(order: RebateDeliveryFacts, paidAt: Date): Date | null {
    const ships = order.channel !== 'POS' && (order.shippedAt != null || order.shipToAddressLine1 != null)
    if (!ships) return paidAt
    if (!order.deliveredAt) return null
    return order.deliveredAt.getTime() > paidAt.getTime() ? order.deliveredAt : paidAt
}

export function initialRebateStatus(holdDays: number, awaitingDelivery = false): 'PENDING' | 'APPROVED' {
    return holdDays <= 0 && !awaitingDelivery ? 'APPROVED' : 'PENDING'
}

/** null refund base reverses whatever is still open. */
export function reversalAmount(openAmount: Decimal, refundBase: Decimal | null, rebatePct: Decimal): Decimal {
    if (openAmount.lte(0)) return new Decimal(0)
    if (refundBase == null) return money(openAmount)
    const requested = rebateAmount(refundBase, rebatePct)
    if (requested.lte(0)) return new Decimal(0)
    return money(Decimal.min(openAmount, requested))
}
