import { BadRequestException, UnauthorizedException } from '@nestjs/common'
import { Decimal } from '@prisma/client/runtime/library'
import type { PrismaService } from '../prisma/prisma.service'
import type { CreateRetailSalesOrderDto } from './dto/sales-order.dto'
import { SalesOrderService } from './sales-order.service'

function setup() {
    const prisma = {
        sdSalesOrder: {
            findUnique: jest.fn().mockResolvedValue(null),
            findMany: jest.fn().mockResolvedValue([]),
            count: jest.fn().mockResolvedValue(0),
            create: jest.fn((args: { data: Record<string, unknown> }) =>
                Promise.resolve({ id: 'so-1', ...args.data, lines: [] }),
            ),
            update: jest.fn().mockResolvedValue({
                id: 'so-1',
                companyId: 'session-co',
                branchId: 'branch-1',
                lines: [],
            }),
        },
        sdProduct: {
            findMany: jest.fn().mockResolvedValue([]),
            findFirst: jest.fn().mockResolvedValue({
                id: 'prod-1',
                sku: 'SKU-1',
                price: new Decimal('100.00'),
            }),
        },
        branch: {
            findUnique: jest.fn().mockResolvedValue({ companyId: 'company-1' }),
        },
        sdProductVariant: {
            findMany: jest.fn().mockResolvedValue([]),
        },
    }
    const retailClients = {
        getProfile: jest.fn().mockResolvedValue({ email: 'shopper@test.ph' }),
    }
    const products = {
        activePriceMap: jest
            .fn()
            .mockResolvedValue(new Map([['SKU-1', new Decimal('100.00')]])),
    }
    const mmPipeline = {
        integrateConfirmedOrder: jest.fn().mockResolvedValue({ integrated: false }),
        resolveCheckoutCompanyId: jest.fn().mockResolvedValue('company-1'),
    }
    const commercialAvailability = {
        assertCheckoutAvailability: jest.fn().mockResolvedValue(undefined),
    }
    const discountResolution = {
        resolveForProduct: jest.fn().mockResolvedValue({
            unitPrice: 100,
            listUnitPrice: 100,
            discountPerUnit: 0,
            discountTemplateId: null,
            discountCode: null,
            discountName: null,
            discountType: null,
            discountValue: null,
        }),
        assertResellerHeaderDiscount: jest.fn().mockResolvedValue(undefined),
    }
    const service = new SalesOrderService(
        prisma as unknown as PrismaService,
        {} as never,
        retailClients as never,
        products as never,
        mmPipeline as never,
        {} as never,
        commercialAvailability as never,
        {} as never,
        {} as never,
        discountResolution as never,
    )
    return { prisma, service, commercialAvailability, discountResolution }
}

const retailOrder = (
    overrides: Partial<CreateRetailSalesOrderDto>,
): CreateRetailSalesOrderDto =>
    ({
        channel: 'ECOMMERCE',
        idempotencyKey: 'retail-1',
        divisionId: 'DIV_RETAIL',
        customerId: 'client-1',
        customerName: 'Shopper',
        lines: [
            { sku: 'SKU-1', description: 'Item', quantity: 2, unitPrice: 100, lineTotal: 200 },
        ],
        subtotal: 200,
        discountAmount: 0,
        shippingAmount: 50,
        totalAmount: 250,
        ...overrides,
    }) as CreateRetailSalesOrderDto

describe('SalesOrderService retail order source', () => {
    it('stamps POS sales with channel POS / source POS', async () => {
        const { prisma, service } = setup()
        await service.createRetail(
            retailOrder({
                channel: 'POS',
                branchId: 'BR_AWIC_DAVAO_MAIN',
                shippingAmount: 0,
                totalAmount: 200,
                paymentReceived: 200,
            }),
        )
        expect(prisma.sdSalesOrder.create.mock.calls[0][0].data).toMatchObject({
            channel: 'POS',
            source: 'POS',
            companyId: 'company-1',
            branchId: 'BR_AWIC_DAVAO_MAIN',
        })
    })

    it('keeps a POS register company and branch after enrichment', async () => {
        const { prisma, service } = setup()
        await service.createRetail(
            retailOrder({
                channel: 'POS',
                companyId: 'session-co',
                branchId: 'branch-1',
                shippingAmount: 0,
                totalAmount: 200,
                paymentReceived: 200,
                deferCompletion: true,
            }),
        )
        expect(prisma.sdSalesOrder.create.mock.calls[0][0].data).toMatchObject({
            companyId: 'session-co',
            branchId: 'branch-1',
        })
        expect(prisma.sdSalesOrder.update).toHaveBeenCalledWith(
            expect.objectContaining({
                where: { id: 'so-1' },
                data: { companyId: 'session-co', branchId: 'branch-1' },
            }),
        )
    })

    it('stamps website orders with channel ECOMMERCE / source WEBSITE and no CRM link', async () => {
        const { prisma, service } = setup()
        await service.createRetail(retailOrder({ channel: 'ECOMMERCE' }), 'client-1')
        const data = prisma.sdSalesOrder.create.mock.calls[0][0].data
        expect(data).toMatchObject({
            channel: 'ECOMMERCE',
            source: 'WEBSITE',
            companyId: 'company-1',
            branchId: null,
        })
        expect(data.crmOpportunityId).toBeUndefined()
    })

    it('rejects website orders without a session for the ordering customer', async () => {
        const { prisma, service } = setup()
        await expect(
            service.createRetail(retailOrder({ channel: 'ECOMMERCE' })),
        ).rejects.toBeInstanceOf(UnauthorizedException)
        await expect(
            service.createRetail(retailOrder({ channel: 'ECOMMERCE' }), 'someone-else'),
        ).rejects.toBeInstanceOf(UnauthorizedException)
        expect(prisma.sdSalesOrder.create).not.toHaveBeenCalled()
    })

    it('requires live MM ATP before a POS sale exists', async () => {
        const { prisma, service, commercialAvailability } = setup()
        await service.createRetail(
            retailOrder({
                channel: 'POS',
                branchId: 'BR_AWIC_DAVAO_MAIN',
                shippingAmount: 0,
                totalAmount: 200,
                paymentReceived: 200,
            }),
        )
        expect(commercialAvailability.assertCheckoutAvailability).toHaveBeenCalledWith(
            expect.objectContaining({
                companyId: 'company-1',
                channel: 'POS',
                branchId: 'BR_AWIC_DAVAO_MAIN',
                lines: [
                    expect.objectContaining({
                        sku: 'SKU-1',
                        quantity: 2,
                        divisionId: 'DIV_RETAIL',
                    }),
                ],
            }),
        )
    })

    it('prices the order for the customer in the selling company', async () => {
        const { service, discountResolution } = setup()
        await service.createRetail(
            retailOrder({
                channel: 'ECOMMERCE',
                companyId: 'company-1',
                customerId: 'cust-reseller',
            }),
            'cust-reseller',
        )
        expect(discountResolution.resolveForProduct).toHaveBeenCalledWith(
            expect.objectContaining({
                companyId: 'company-1',
                customerId: 'cust-reseller',
                productId: 'prod-1',
            }),
        )
        expect(
            discountResolution.assertResellerHeaderDiscount,
        ).toHaveBeenCalledWith(
            expect.objectContaining({
                companyId: 'company-1',
                customerId: 'cust-reseller',
                discountAmount: 0,
            }),
        )
    })

    it('does not create a POS order when the ATP preflight rejects the sale', async () => {
        const { prisma, service, commercialAvailability } = setup()
        commercialAvailability.assertCheckoutAvailability.mockRejectedValueOnce(
            new BadRequestException('Item is out of stock. Available: 1'),
        )
        await expect(
            service.createRetail(
                retailOrder({
                    channel: 'POS',
                    branchId: 'BR_AWIC_DAVAO_MAIN',
                    shippingAmount: 0,
                    totalAmount: 200,
                    paymentReceived: 200,
                }),
            ),
        ).rejects.toBeInstanceOf(BadRequestException)
        expect(prisma.sdSalesOrder.create).not.toHaveBeenCalled()
    })
})
