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
