import { BadRequestException } from '@nestjs/common'
import { Decimal } from '@prisma/client/runtime/library'
import type { PrismaService } from '../prisma/prisma.service'
import type { ResellerPackageOrderInput } from './reseller-package-order.types'
import { SalesOrderService } from './sales-order.service'

const paidAt = new Date('2026-12-20T03:00:00.000Z')

function input(overrides: Partial<ResellerPackageOrderInput> = {}): ResellerPackageOrderInput {
    return {
        idempotencyKey: 'reseller-package:reg-1',
        companyId: 'co-1',
        customerId: 'cust-1',
        productId: 'prod-pkg',
        description: 'Reseller package: Starter',
        unitPrice: new Decimal('1488.00'),
        shippingAmount: new Decimal('150.00'),
        shipTo: { fullName: 'Ana Reyes', phone: '09171234567', addressLine1: 'Cebu City' },
        payment: { method: 'GCASH', reference: 'GC-1', paidAt },
        createdBy: 'approver',
        ...overrides,
    }
}

function setup(existing: Record<string, unknown> | null = null) {
    const prisma = {
        sdSalesOrder: {
            findUnique: jest.fn().mockResolvedValue(existing),
            findMany: jest.fn().mockResolvedValue([{ orderNumber: 'SO-000041' }]),
            create: jest.fn((args: { data: Record<string, unknown> }) =>
                Promise.resolve({ id: 'so-new', ...args.data }),
            ),
        },
        sdProduct: {
            findUnique: jest.fn().mockResolvedValue({
                sku: 'PKG-STARTER',
                divisionId: 'DIV_RETAIL',
                status: 'ACTIVE',
                productConfig: 'SIMPLE',
                defaultVariantId: 'var-1',
            }),
            findMany: jest.fn().mockResolvedValue([]),
        },
        sdProductVariant: { findMany: jest.fn().mockResolvedValue([]) },
        sdCustomer: {
            findUnique: jest.fn().mockResolvedValue({
                id: 'cust-1',
                customerNumber: 'C-1',
                companyName: 'Ana Shop',
                email: 'ana@example.com',
                status: 'ACTIVE',
                currency: 'PHP',
            }),
        },
        sdSalesOrderPayment: {
            findFirst: jest.fn().mockResolvedValue(null),
            upsert: jest.fn((args: { create: Record<string, unknown> }) => Promise.resolve(args.create)),
        },
    }
    const mmPipeline = { enrichOrderForMmIntegration: jest.fn().mockResolvedValue(null) }
    const service = new SalesOrderService(
        prisma as unknown as PrismaService,
        {} as never,
        {} as never,
        {} as never,
        mmPipeline as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
    )
    return { prisma, service, mmPipeline }
}

describe('SalesOrderService.createResellerPackageOrder', () => {
    it('creates a paid order at the signed package price, tagged as a reseller package', async () => {
        const { prisma, service } = setup()
        const result = await service.createResellerPackageOrder(input())
        const data = prisma.sdSalesOrder.create.mock.calls[0][0].data
        expect(data).toMatchObject({
            source: 'RESELLER_PACKAGE',
            channel: 'ECOMMERCE',
            companyId: 'co-1',
            customerId: 'cust-1',
            idempotencyKey: 'reseller-package:reg-1',
            orderNumber: 'SO-000042',
            paymentStatus: 'Paid',
        })
        expect(new Decimal(data.totalAmount as Decimal).toFixed(2)).toBe('1638.00')
        expect(prisma.sdSalesOrderPayment.upsert).toHaveBeenCalledWith(
            expect.objectContaining({
                create: expect.objectContaining({
                    salesOrderId: 'so-new',
                    paymentMethod: 'GCASH',
                    status: 'Paid',
                    referenceNumber: 'GC-1',
                    isDemo: false,
                    paidAt,
                }),
            }),
        )
        expect(result).toEqual({ salesOrderId: 'so-new', orderNumber: 'SO-000042', fulfillmentError: null })
    })

    it('returns the order already created for the same key without creating another', async () => {
        const { prisma, service } = setup({
            id: 'so-old',
            orderNumber: 'SO-000007',
            companyId: 'co-1',
            customerId: 'cust-1',
            totalAmount: new Decimal('1638.00'),
        })
        const result = await service.createResellerPackageOrder(input())
        expect(prisma.sdSalesOrder.create).not.toHaveBeenCalled()
        expect(result.orderNumber).toBe('SO-000007')
    })

    it('refuses a product with options', async () => {
        const { prisma, service } = setup()
        prisma.sdProduct.findUnique.mockResolvedValue({
            sku: 'PKG',
            divisionId: 'DIV_RETAIL',
            status: 'ACTIVE',
            productConfig: 'VARIABLE',
            defaultVariantId: null,
        })
        await expect(service.createResellerPackageOrder(input())).rejects.toBeInstanceOf(BadRequestException)
        expect(prisma.sdSalesOrder.create).not.toHaveBeenCalled()
    })
})
