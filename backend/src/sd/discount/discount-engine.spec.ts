import { Decimal } from '@prisma/client/runtime/library'
import {
    applyBestOfReseller,
    computeDiscountPerUnit,
    normalizeCategoryCode,
    pickBestCandidate,
    resellerDiscountName,
    resolveDiscountAmount,
    type DiscountCandidate,
} from './discount-engine'

const candidate = (
    partial: Partial<DiscountCandidate> &
        Pick<DiscountCandidate, 'templateId' | 'priority' | 'discountType' | 'value'>,
): DiscountCandidate => ({
    code: partial.code ?? 'D',
    name: partial.name ?? 'Discount',
    ...partial,
})

describe('discount-engine', () => {
    it('normalizes category codes', () => {
        expect(normalizeCategoryCode(' Food Supplements ')).toBe(
            'FOOD_SUPPLEMENTS',
        )
        expect(normalizeCategoryCode('skincare')).toBe('SKINCARE')
    })

    it('computes percent and fixed discounts', () => {
        expect(
            Number(
                computeDiscountPerUnit(
                    new Decimal(100),
                    'PERCENT',
                    new Decimal(10),
                ),
            ),
        ).toBe(10)
        expect(
            Number(
                computeDiscountPerUnit(
                    new Decimal(100),
                    'FIXED_AMOUNT',
                    new Decimal(15),
                ),
            ),
        ).toBe(15)
    })

    it('prefers product-level over category-level', () => {
        const best = pickBestCandidate(new Decimal(100), [
            candidate({
                templateId: 'cat',
                priority: 'CATEGORY',
                discountType: 'PERCENT',
                value: new Decimal(50),
            }),
            candidate({
                templateId: 'prod',
                priority: 'PRODUCT',
                discountType: 'PERCENT',
                value: new Decimal(10),
            }),
        ])
        expect(best?.templateId).toBe('prod')
    })

    it('picks the max reduction within the same priority', () => {
        const best = pickBestCandidate(new Decimal(200), [
            candidate({
                templateId: 'a',
                priority: 'PRODUCT',
                discountType: 'FIXED_AMOUNT',
                value: new Decimal(20),
            }),
            candidate({
                templateId: 'b',
                priority: 'PRODUCT',
                discountType: 'PERCENT',
                value: new Decimal(15),
            }),
        ])
        expect(best?.templateId).toBe('b')
    })

    it('warns below cost without requiring approval by default', () => {
        const resolved = resolveDiscountAmount({
            listUnitPrice: new Decimal(100),
            unitCost: new Decimal(90),
            candidates: [
                candidate({
                    templateId: 'deep',
                    priority: 'PRODUCT',
                    discountType: 'PERCENT',
                    value: new Decimal(20),
                }),
            ],
            belowCostPolicy: 'WARN',
        })
        expect(Number(resolved.unitPrice)).toBe(80)
        expect(resolved.belowCost).toBe(true)
        expect(resolved.requiresBelowCostApproval).toBe(false)
    })

    it('requires approval when company policy is REQUIRE_APPROVAL', () => {
        const resolved = resolveDiscountAmount({
            listUnitPrice: new Decimal(100),
            unitCost: new Decimal(90),
            candidates: [
                candidate({
                    templateId: 'deep',
                    priority: 'PRODUCT',
                    discountType: 'PERCENT',
                    value: new Decimal(20),
                }),
            ],
            belowCostPolicy: 'REQUIRE_APPROVAL',
        })
        expect(resolved.requiresBelowCostApproval).toBe(true)
        expect(
            resolveDiscountAmount({
                listUnitPrice: new Decimal(100),
                unitCost: new Decimal(90),
                candidates: [
                    candidate({
                        templateId: 'deep',
                        priority: 'PRODUCT',
                        discountType: 'PERCENT',
                        value: new Decimal(20),
                    }),
                ],
                belowCostPolicy: 'REQUIRE_APPROVAL',
                belowCostApproved: true,
            }).requiresBelowCostApproval,
        ).toBe(false)
    })

    it('names a reseller percent without trailing zeros', () => {
        expect(resellerDiscountName(new Decimal(8))).toBe('Reseller 8%')
        expect(resellerDiscountName(new Decimal('8.50'))).toBe('Reseller 8.5%')
        expect(resellerDiscountName(new Decimal(10))).toBe('Reseller 10%')
    })

    it('keeps the reseller rate when it is the only discount', () => {
        const resolved = applyBestOfReseller({
            resolved: resolveDiscountAmount({
                listUnitPrice: new Decimal(1000),
                candidates: [],
            }),
            reseller: { code: 'RSL-000001', discountPct: new Decimal(5) },
        })
        expect(Number(resolved.unitPrice)).toBe(950)
        expect(Number(resolved.discountPerUnit)).toBe(50)
        expect(resolved.discountTemplateId).toBeNull()
        expect(resolved.discountCode).toBe('RSL-000001')
        expect(resolved.discountName).toBe('Reseller 5%')
        expect(resolved.discountType).toBe('PERCENT')
    })

    it('keeps the larger peso reduction and lets a tie stay with the promo', () => {
        const promo = resolveDiscountAmount({
            listUnitPrice: new Decimal(1000),
            candidates: [
                candidate({
                    templateId: 'promo',
                    code: 'DSC-000009',
                    name: 'Seasonal',
                    priority: 'PRODUCT',
                    discountType: 'PERCENT',
                    value: new Decimal(20),
                }),
            ],
        })
        const promoWins = applyBestOfReseller({
            resolved: promo,
            reseller: { code: 'RSL-000001', discountPct: new Decimal(8) },
        })
        expect(promoWins.discountTemplateId).toBe('promo')
        expect(Number(promoWins.unitPrice)).toBe(800)

        const resellerWins = applyBestOfReseller({
            resolved: resolveDiscountAmount({
                listUnitPrice: new Decimal(1000),
                candidates: [
                    candidate({
                        templateId: 'small',
                        priority: 'PRODUCT',
                        discountType: 'PERCENT',
                        value: new Decimal(5),
                    }),
                ],
            }),
            reseller: { code: 'RSL-000002', discountPct: new Decimal(8) },
        })
        expect(resellerWins.discountTemplateId).toBeNull()
        expect(resellerWins.discountName).toBe('Reseller 8%')
        expect(Number(resellerWins.unitPrice)).toBe(920)

        const tie = applyBestOfReseller({
            resolved: resolveDiscountAmount({
                listUnitPrice: new Decimal(1000),
                candidates: [
                    candidate({
                        templateId: 'same',
                        code: 'DSC-000010',
                        priority: 'PRODUCT',
                        discountType: 'FIXED_AMOUNT',
                        value: new Decimal(80),
                    }),
                ],
            }),
            reseller: { code: 'RSL-000001', discountPct: new Decimal(8) },
        })
        expect(tie.discountTemplateId).toBe('same')
        expect(Number(tie.unitPrice)).toBe(920)
    })

    it('does not apply a missing, zero, or oversized reseller rate', () => {
        const list = resolveDiscountAmount({
            listUnitPrice: new Decimal(1000),
            candidates: [],
        })
        expect(
            applyBestOfReseller({ resolved: list, reseller: null }).unitPrice,
        ).toEqual(list.unitPrice)
        expect(
            Number(
                applyBestOfReseller({
                    resolved: list,
                    reseller: { code: 'RSL-1', discountPct: new Decimal(0) },
                }).unitPrice,
            ),
        ).toBe(1000)
        expect(
            Number(
                applyBestOfReseller({
                    resolved: list,
                    reseller: { code: 'RSL-1', discountPct: new Decimal(150) },
                }).unitPrice,
            ),
        ).toBe(1000)
    })
})
