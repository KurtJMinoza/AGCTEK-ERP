import { BadRequestException } from '@nestjs/common'
import { DiscountService } from './discount.service'

const template = {
    id: 'template-1',
    code: 'DSC-000002',
    companyId: 'company-1',
    status: 'ACTIVE',
}

const product = {
    id: 'product-1',
    sku: 'ACC-001',
    name: 'Leather Strap',
    // The Material Master category below is intentional: it must take
    // precedence over this old commercial fallback, just as runtime pricing
    // does.
    category: 'General',
    materialAssignments: [
        {
            material: {
                materialCategory: { name: 'Accessories' },
            },
        },
    ],
    variants: [],
}

describe('DiscountService product assignments', () => {
    const tx = {
        sdDiscountProductAssignment: { upsert: jest.fn() },
        sdDiscountAuditLog: { create: jest.fn() },
    }
    const prisma = {
        sdDiscountTemplate: {
            findFirst: jest.fn(),
            findUnique: jest.fn(),
        },
        sdProduct: { findMany: jest.fn() },
        sdDiscountCategoryAssignment: { findMany: jest.fn() },
        $transaction: jest.fn((fn: (client: unknown) => unknown) => fn(tx)),
    }
    const service = new DiscountService(prisma as never, {} as never)

    beforeEach(() => {
        jest.clearAllMocks()
        prisma.sdDiscountTemplate.findFirst.mockResolvedValue(template)
        prisma.sdProduct.findMany.mockResolvedValue([product])
        prisma.sdDiscountTemplate.findUnique.mockResolvedValue({
            ...template,
            branches: [],
            productAssignments: [],
            categoryAssignments: [],
        })
    })

    it('rejects a direct assignment that is already covered by this template category rule', async () => {
        prisma.sdDiscountCategoryAssignment.findMany.mockResolvedValue([
            {
                categoryCode: 'ACCESSORIES',
                exclusions: [],
            },
        ])

        await expect(
            service.assignProducts(
                template.id,
                { companyId: template.companyId, productIds: [product.id] },
                { id: 'user-1' },
            ),
        ).rejects.toBeInstanceOf(BadRequestException)
        await expect(
            service.assignProducts(
                template.id,
                { companyId: template.companyId, productIds: [product.id] },
                { id: 'user-1' },
            ),
        ).rejects.toThrow(
            'ACC-001 (ACCESSORIES) already inherits DSC-000002 through its category rule',
        )

        expect(tx.sdDiscountProductAssignment.upsert).not.toHaveBeenCalled()
        expect(prisma.$transaction).not.toHaveBeenCalled()
    })

    it('allows a direct assignment when the category rule explicitly excludes the product', async () => {
        prisma.sdDiscountCategoryAssignment.findMany.mockResolvedValue([
            {
                categoryCode: 'ACCESSORIES',
                exclusions: [{ productId: product.id }],
            },
        ])

        await service.assignProducts(
            template.id,
            { companyId: template.companyId, productIds: [product.id] },
            { id: 'user-1' },
        )

        expect(tx.sdDiscountProductAssignment.upsert).toHaveBeenCalledWith(
            expect.objectContaining({
                where: {
                    templateId_productId: {
                        templateId: template.id,
                        productId: product.id,
                    },
                },
            }),
        )
    })
})
