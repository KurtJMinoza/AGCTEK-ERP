import { Decimal } from '@prisma/client/runtime/library'
import {
    computeDiscountPerUnit,
    normalizeCategoryCode,
    pickBestCandidate,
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
})
