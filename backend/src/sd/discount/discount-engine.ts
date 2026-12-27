import { Decimal } from '@prisma/client/runtime/library'

export type DiscountType = 'PERCENT' | 'FIXED_AMOUNT'

export type DiscountCandidate = {
    templateId: string
    code: string
    name: string
    discountType: DiscountType
    value: Decimal
    priority: 'PRODUCT' | 'CATEGORY'
}

export type ResolvedDiscount = {
    listUnitPrice: Decimal
    unitPrice: Decimal
    discountPerUnit: Decimal
    discountTemplateId: string | null
    discountCode: string | null
    discountName: string | null
    discountType: DiscountType | null
    discountValue: Decimal | null
    belowCost: boolean
    requiresBelowCostApproval: boolean
}

export function normalizeCategoryCode(value: string | null | undefined): string {
    return (value ?? '')
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
}

export function computeDiscountPerUnit(
    listUnitPrice: Decimal,
    discountType: DiscountType,
    value: Decimal,
): Decimal {
    if (listUnitPrice.lte(0)) return new Decimal(0)
    if (value.lte(0)) {
        throw new Error('Discount value must be greater than zero.')
    }
    if (discountType === 'PERCENT') {
        if (value.gt(100)) {
            throw new Error('Percentage discounts must not exceed 100%.')
        }
        return listUnitPrice.mul(value).div(100).toDecimalPlaces(4)
    }
    if (value.gt(listUnitPrice)) {
        throw new Error('Fixed discounts must not exceed the product selling price.')
    }
    return value.toDecimalPlaces(4)
}

export function pickBestCandidate(
    listUnitPrice: Decimal,
    candidates: DiscountCandidate[],
): DiscountCandidate | null {
    if (!candidates.length) return null
    const productLevel = candidates.filter((c) => c.priority === 'PRODUCT')
    const pool = productLevel.length
        ? productLevel
        : candidates.filter((c) => c.priority === 'CATEGORY')
    if (!pool.length) return null

    let best: DiscountCandidate | null = null
    let bestAmount = new Decimal(-1)
    for (const candidate of pool) {
        const amount = computeDiscountPerUnit(
            listUnitPrice,
            candidate.discountType,
            candidate.value,
        )
        if (amount.gt(bestAmount)) {
            best = candidate
            bestAmount = amount
        }
    }
    return best
}

export function resolveDiscountAmount(input: {
    listUnitPrice: Decimal
    unitCost?: Decimal | null
    candidates: DiscountCandidate[]
    belowCostPolicy?: 'WARN' | 'REQUIRE_APPROVAL'
    belowCostApproved?: boolean
}): ResolvedDiscount {
    const listUnitPrice = input.listUnitPrice.toDecimalPlaces(4)
    const best = pickBestCandidate(listUnitPrice, input.candidates)
    if (!best) {
        return {
            listUnitPrice,
            unitPrice: listUnitPrice,
            discountPerUnit: new Decimal(0),
            discountTemplateId: null,
            discountCode: null,
            discountName: null,
            discountType: null,
            discountValue: null,
            belowCost: false,
            requiresBelowCostApproval: false,
        }
    }

    const discountPerUnit = computeDiscountPerUnit(
        listUnitPrice,
        best.discountType,
        best.value,
    )
    let unitPrice = listUnitPrice.minus(discountPerUnit).toDecimalPlaces(4)
    if (unitPrice.lt(0)) unitPrice = new Decimal(0)

    const cost = input.unitCost ? new Decimal(input.unitCost) : null
    const belowCost = Boolean(cost && cost.gt(0) && unitPrice.lt(cost))
    const policy = input.belowCostPolicy ?? 'WARN'
    const requiresBelowCostApproval =
        belowCost && policy === 'REQUIRE_APPROVAL' && !input.belowCostApproved

    return {
        listUnitPrice,
        unitPrice,
        discountPerUnit,
        discountTemplateId: best.templateId,
        discountCode: best.code,
        discountName: best.name,
        discountType: best.discountType,
        discountValue: best.value,
        belowCost,
        requiresBelowCostApproval,
    }
}

/** "Reseller 8%" / "Reseller 8.5%" — the percent stored on the tier, not a second stack. */
export function resellerDiscountName(discountPct: Decimal): string {
    const fixed = discountPct.toDecimalPlaces(2).toFixed(2)
    const text = fixed.endsWith('.00')
        ? fixed.slice(0, -3)
        : fixed.endsWith('0')
          ? fixed.slice(0, -1)
          : fixed
    return `Reseller ${text}%`
}

/**
 * After the promo winner is chosen, keep the reseller percent only when it
 * produces a strictly lower unit price. An equal peso amount stays with the
 * promo so campaign lines keep their template. The two never stack.
 */
export function applyBestOfReseller(input: {
    resolved: ResolvedDiscount
    reseller: { code: string; discountPct: Decimal } | null
    unitCost?: Decimal | null
    belowCostPolicy?: 'WARN' | 'REQUIRE_APPROVAL'
    belowCostApproved?: boolean
}): ResolvedDiscount {
    const reseller = input.reseller
    if (!reseller) return input.resolved
    const pct = new Decimal(reseller.discountPct)
    if (pct.lte(0) || pct.gt(100)) return input.resolved

    const listUnitPrice = input.resolved.listUnitPrice
    const resellerPerUnit = computeDiscountPerUnit(
        listUnitPrice,
        'PERCENT',
        pct,
    )
    if (!resellerPerUnit.gt(input.resolved.discountPerUnit)) {
        return input.resolved
    }

    let unitPrice = listUnitPrice.minus(resellerPerUnit).toDecimalPlaces(4)
    if (unitPrice.lt(0)) unitPrice = new Decimal(0)

    const cost = input.unitCost != null ? new Decimal(input.unitCost) : null
    const belowCost = Boolean(cost && cost.gt(0) && unitPrice.lt(cost))
    const policy = input.belowCostPolicy ?? 'WARN'
    return {
        listUnitPrice,
        unitPrice,
        discountPerUnit: resellerPerUnit,
        discountTemplateId: null,
        discountCode: reseller.code,
        discountName: resellerDiscountName(pct),
        discountType: 'PERCENT',
        discountValue: pct,
        belowCost,
        requiresBelowCostApproval:
            belowCost &&
            policy === 'REQUIRE_APPROVAL' &&
            !input.belowCostApproved,
    }
}
