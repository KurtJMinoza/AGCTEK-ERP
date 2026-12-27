import { ForbiddenException } from '@nestjs/common'
import { Decimal } from '@prisma/client/runtime/library'
import { DiscountResolutionService } from './discount-resolution.service'

describe('DiscountResolutionService', () => {
    it('uses the MM material category for a company-scoped category discount', async () => {
        const prisma = {
            sdProduct: {
                findUnique: jest.fn().mockResolvedValue({
                    id: 'product-1',
                    price: new Decimal(100),
                    // This stale commercial fallback must not hide the
                    // Material Master category used by the Product Catalog.
                    category: 'General',
                    isActive: true,
                    materialAssignments: [
                        {
                            material: {
                                standardCost: new Decimal(50),
                                materialCategory: { name: 'Accessories' },
                            },
                        },
                    ],
                    variants: [],
                }),
            },
            ficoCompanyAccountingSettings: {
                findUnique: jest.fn().mockResolvedValue(null),
            },
            sdDiscountTemplate: {
                findMany: jest.fn().mockResolvedValue([
                    {
                        id: 'template-1',
                        code: 'DSC-000001',
                        name: 'Accessories promotion',
                        discountType: 'PERCENT',
                        value: new Decimal(10),
                        branches: [],
                        productAssignments: [],
                        categoryAssignments: [{ id: 'category-1' }],
                    },
                ]),
            },
        }
        const service = new DiscountResolutionService(prisma as never)

        const resolved = await service.resolveForProduct({
            companyId: 'company-1',
            productId: 'product-1',
        })

        expect(resolved.categoryCode).toBe('ACCESSORIES')
        expect(Number(resolved.discountPerUnit)).toBe(10)
        expect(Number(resolved.unitPrice)).toBe(90)

        const query = prisma.sdDiscountTemplate.findMany.mock.calls[0][0]
        expect(JSON.stringify(query.where)).toContain('ACCESSORIES')
    })
})

function pricingPrisma(input: {
    profile?: {
        resellerCode: string
        tier: { discountPct: Decimal }
    } | null
    templates?: Array<Record<string, unknown>>
    belowCostPolicy?: string | null
}) {
    return {
        sdProduct: {
            findUnique: jest.fn().mockResolvedValue({
                id: 'product-1',
                price: new Decimal(1000),
                category: 'General',
                isActive: true,
                materialAssignments: [],
                variants: [],
            }),
        },
        ficoCompanyAccountingSettings: {
            findUnique: jest.fn().mockResolvedValue(
                input.belowCostPolicy
                    ? { discountBelowCostPolicy: input.belowCostPolicy }
                    : null,
            ),
        },
        sdDiscountTemplate: {
            findMany: jest.fn().mockResolvedValue(input.templates ?? []),
        },
        crmResellerProfile: {
            findFirst: jest.fn().mockResolvedValue(input.profile ?? null),
        },
    }
}

describe('reseller tier pricing', () => {
    it('prices an active reseller at the tier percent when no promo is running', async () => {
        const prisma = pricingPrisma({
            profile: {
                resellerCode: 'RSL-000001',
                tier: { discountPct: new Decimal(5) },
            },
        })
        const service = new DiscountResolutionService(prisma as never)

        const resolved = await service.resolveForProduct({
            companyId: 'company-1',
            productId: 'product-1',
            customerId: 'cust-a',
        })

        expect(prisma.crmResellerProfile.findFirst).toHaveBeenCalledWith(
            expect.objectContaining({
                where: {
                    companyId: 'company-1',
                    customerId: 'cust-a',
                    status: 'ACTIVE',
                },
            }),
        )
        expect(Number(resolved.unitPrice)).toBe(950)
        expect(resolved.discountName).toBe('Reseller 5%')
        expect(resolved.discountTemplateId).toBeNull()
        expect(resolved.discountCode).toBe('RSL-000001')
    })

    it('charges full price when the customer is not an active reseller of this company', async () => {
        const prisma = pricingPrisma({ profile: null })
        const service = new DiscountResolutionService(prisma as never)

        const walkIn = await service.resolveForProduct({
            companyId: 'company-1',
            productId: 'product-1',
            customerId: 'WALK-IN',
        })
        const referred = await service.resolveForProduct({
            companyId: 'company-1',
            productId: 'product-1',
            customerId: 'cust-b',
        })

        expect(prisma.crmResellerProfile.findFirst).toHaveBeenCalledTimes(1)
        expect(prisma.crmResellerProfile.findFirst).toHaveBeenCalledWith(
            expect.objectContaining({
                where: expect.objectContaining({
                    companyId: 'company-1',
                    customerId: 'cust-b',
                    status: 'ACTIVE',
                }),
            }),
        )
        expect(Number(walkIn.unitPrice)).toBe(1000)
        expect(Number(referred.unitPrice)).toBe(1000)
        expect(referred.discountCode).toBeNull()
    })

    it('uses the reseller rate only when it beats the promo, and a tie stays with the promo', async () => {
        const promo = (value: number) => [
            {
                id: 'template-1',
                code: 'DSC-000020',
                name: 'Seasonal sale',
                discountType: 'PERCENT',
                value: new Decimal(value),
                branches: [],
                productAssignments: [{ id: 'assign-1' }],
                categoryAssignments: [],
            },
        ]
        const profile = {
            resellerCode: 'RSL-000003',
            tier: { discountPct: new Decimal(8) },
        }

        const smallPromo = pricingPrisma({ profile, templates: promo(5) })
        const resellerWins = await new DiscountResolutionService(
            smallPromo as never,
        ).resolveForProduct({
            companyId: 'company-1',
            productId: 'product-1',
            customerId: 'cust-a',
        })
        expect(resellerWins.discountTemplateId).toBeNull()
        expect(Number(resellerWins.unitPrice)).toBe(920)

        const deepPromo = pricingPrisma({ profile, templates: promo(20) })
        const promoWins = await new DiscountResolutionService(
            deepPromo as never,
        ).resolveForProduct({
            companyId: 'company-1',
            productId: 'product-1',
            customerId: 'cust-a',
        })
        expect(promoWins.discountTemplateId).toBe('template-1')
        expect(promoWins.discountName).toBe('Seasonal sale')
        expect(Number(promoWins.unitPrice)).toBe(800)

        const tied = pricingPrisma({ profile, templates: promo(8) })
        const tie = await new DiscountResolutionService(
            tied as never,
        ).resolveForProduct({
            companyId: 'company-1',
            productId: 'product-1',
            customerId: 'cust-a',
        })
        expect(tie.discountTemplateId).toBe('template-1')
        expect(Number(tie.unitPrice)).toBe(920)
    })

    it('rejects a cart discount for a reseller unless Discount Templates can be updated', async () => {
        const prisma = pricingPrisma({
            profile: {
                resellerCode: 'RSL-000001',
                tier: { discountPct: new Decimal(8) },
            },
        })
        const permissions = {
            checkPermission: jest.fn().mockResolvedValue(false),
        }
        const service = new DiscountResolutionService(
            prisma as never,
            permissions as never,
        )

        await expect(
            service.assertResellerHeaderDiscount({
                companyId: 'company-1',
                customerId: 'cust-a',
                discountAmount: 20,
                actor: { role: 'cashier' },
            }),
        ).rejects.toBeInstanceOf(ForbiddenException)
        expect(permissions.checkPermission).toHaveBeenCalledWith(
            { role: 'cashier' },
            'sd.discounts-manage',
            'update',
        )

        permissions.checkPermission.mockResolvedValueOnce(true)
        await expect(
            service.assertResellerHeaderDiscount({
                companyId: 'company-1',
                customerId: 'cust-a',
                discountAmount: 20,
                actor: { role: 'admin' },
            }),
        ).resolves.toBeUndefined()

        await expect(
            service.assertResellerHeaderDiscount({
                companyId: 'company-1',
                customerId: 'cust-a',
                discountAmount: 0,
                actor: null,
            }),
        ).resolves.toBeUndefined()
    })
})
