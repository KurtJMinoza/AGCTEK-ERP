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
