import { BadRequestException } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { ExternalPlatformPricingService } from './external-platform-pricing.service'

const Decimal = Prisma.Decimal

describe('ExternalPlatformPricingService', () => {
    it('resolves shop product prices before shop defaults and catalog SRP', async () => {
        const prisma = {
            sdExternalPlatformPricingTemplateAssignment: { findMany: jest.fn().mockResolvedValue([]) },
            sdExternalPlatformShop: {
                findUnique: jest.fn().mockResolvedValue({
                    salesSourceId: 'source',
                    companyId: 'company',
                    isActive: true,
                    defaultPricingMethod: 'PERCENT_MARKUP',
                    defaultPricingValue: new Decimal(5),
                }),
            },
            sdExternalPlatformShopPrice: {
                findMany: jest.fn().mockResolvedValue([
                    {
                        shopId: 'shop',
                        productId: 'product-1',
                        variantId: null,
                        id: 'price-1',
                        price: new Decimal(1300),
                        pricingMethod: 'FIXED',
                    },
                ]),
            },
        }
        const service = new ExternalPlatformPricingService(prisma as never)

        const result = await service.resolveForLines(
            'source',
            'shop',
            'company',
            '2026-12-04',
            [
                { productId: 'product-1', originalSrp: new Decimal(1000) },
                { productId: 'product-2', originalSrp: new Decimal(1000) },
            ],
        )

        expect(result.get('product-1:')).toEqual(
            expect.objectContaining({ source: 'SHOP_PRICE' }),
        )
        expect(result.get('product-1:')?.price.toNumber()).toBe(1300)
        expect(result.get('product-2:')?.source).toBe('SHOP_DEFAULT')
        expect(result.get('product-2:')?.price.toNumber()).toBe(1050)
    })

    it('uses the catalog SRP when no shop is selected', async () => {
        const prisma = {
            sdExternalPlatformPricingTemplateAssignment: { findMany: jest.fn().mockResolvedValue([]) },
            sdExternalPlatformShop: { findUnique: jest.fn() },
            sdExternalPlatformShopPrice: { findMany: jest.fn().mockResolvedValue([]) },
        }
        const service = new ExternalPlatformPricingService(prisma as never)
        const result = await service.resolveForLines(
            'source',
            undefined,
            'company',
            '2026-12-04',
            [{ productId: 'product-1', originalSrp: new Decimal(1000) }],
        )

        expect(result.get('product-1:')).toEqual({
            price: new Decimal(1000),
            configured: null,
            source: 'DEFAULT_SRP',
            ruleId: null,
            templateId: null,
            templateVersion: null,
            templateName: null,
        })
    })

    it('resolves a platform/company price without a connected shop', async () => {
        const prisma = {
            sdExternalPlatformPricingTemplateAssignment: { findMany: jest.fn().mockResolvedValue([]) },
            sdExternalPlatformShop: { findUnique: jest.fn() },
            sdExternalPlatformShopPrice: { findMany: jest.fn().mockResolvedValue([
                { id: 'company-price', shopId: null, productId: 'product-1', variantId: null, price: new Decimal(50000), pricingMethod: 'FIXED' },
            ]) },
        }
        const service = new ExternalPlatformPricingService(prisma as never)
        const result = await service.resolveForLines('source', undefined, 'company', '2026-12-07', [
            { productId: 'product-1', originalSrp: 1550 },
        ])
        expect(result.get('product-1:')).toEqual(expect.objectContaining({
            price: new Decimal(50000), source: 'COMPANY_PRICE', ruleId: 'company-price',
        }))
    })

    it('prefers a connected-shop override over a company/platform price', async () => {
        const prisma = {
            sdExternalPlatformPricingTemplateAssignment: { findMany: jest.fn().mockResolvedValue([]) },
            sdExternalPlatformShop: { findUnique: jest.fn().mockResolvedValue({
                salesSourceId: 'source', companyId: 'company', isActive: true,
                defaultPricingMethod: 'STANDARD_SRP', defaultPricingValue: new Decimal(0),
            }) },
            sdExternalPlatformShopPrice: { findMany: jest.fn().mockResolvedValue([
                { id: 'platform-price', shopId: null, productId: 'product-1', variantId: null, price: new Decimal(100), pricingMethod: 'FIXED' },
                { id: 'shop-price', shopId: 'shop', productId: 'product-1', variantId: null, price: new Decimal(200), pricingMethod: 'FIXED' },
            ]) },
        }
        const service = new ExternalPlatformPricingService(prisma as never)
        const result = await service.resolveForLines('source', 'shop', 'company', '2026-12-07', [
            { productId: 'product-1', originalSrp: 1550 },
        ])
        expect(result.get('product-1:')).toEqual(expect.objectContaining({ price: new Decimal(200), source: 'SHOP_PRICE', ruleId: 'shop-price' }))
    })

    it('rejects an invalid transaction date before reading pricing data', async () => {
        const prisma = {
            sdExternalPlatformPricingTemplateAssignment: { findMany: jest.fn().mockResolvedValue([]) },
            sdExternalPlatformShop: { findUnique: jest.fn() },
            sdExternalPlatformShopPrice: { findMany: jest.fn() },
        }
        const service = new ExternalPlatformPricingService(prisma as never)

        await expect(
            service.resolveForLines('source', undefined, undefined, 'not-a-date', [
                { productId: 'product-1', originalSrp: 100 },
            ]),
        ).rejects.toBeInstanceOf(BadRequestException)
        expect(prisma.sdExternalPlatformShop.findUnique).not.toHaveBeenCalled()
    })

    it('uses a matching variant rule ahead of the shop product fallback and validates company scope', async () => {
        const prisma = {
            sdExternalPlatformPricingTemplateAssignment: { findMany: jest.fn().mockResolvedValue([]) },
            sdExternalPlatformShop: {
                findUnique: jest.fn().mockResolvedValue({
                    salesSourceId: 'source', companyId: 'company', isActive: true,
                    defaultPricingMethod: 'STANDARD_SRP', defaultPricingValue: new Decimal(0),
                }),
            },
            sdExternalPlatformShopPrice: {
                findMany: jest.fn().mockResolvedValue([
                    { id: 'product-rule', shopId: 'shop', productId: 'product-1', variantId: null, price: new Decimal(100), pricingMethod: 'FIXED' },
                    { id: 'variant-rule', shopId: 'shop', productId: 'product-1', variantId: 'variant-1', price: new Decimal(80), pricingMethod: 'FIXED' },
                ]),
            },
        }
        const service = new ExternalPlatformPricingService(prisma as never)
        const result = await service.resolveForLines('source', 'shop', 'company', '2026-12-04', [
            { productId: 'product-1', variantId: 'variant-1', originalSrp: 1000 },
        ])
        expect(result.get('product-1:variant-1')).toEqual(expect.objectContaining({ price: new Decimal(80), ruleId: 'variant-rule' }))

        await expect(service.resolveForLines('source', 'shop', 'other-company', '2026-12-04', [
            { productId: 'product-1', variantId: 'variant-1', originalSrp: 1000 },
        ])).rejects.toThrow('selected company')
    })

    it('calculates percentage, fixed and product-specific manual discounts', () => {
        expect(ExternalPlatformPricingService.calculatePrice(new Decimal(1000), 'PERCENT_DISCOUNT', 12).toNumber()).toBe(880)
        expect(ExternalPlatformPricingService.calculatePrice(new Decimal(1000), 'FIXED_DISCOUNT', 125).toNumber()).toBe(875)
        expect(ExternalPlatformPricingService.calculatePrice(new Decimal(1000), 'MANUAL', 775).toNumber()).toBe(775)
        expect(ExternalPlatformPricingService.calculatePrice(new Decimal(100), 'FIXED_DISCOUNT', 150).toNumber()).toBe(0)
    })

    it('uses the assigned template snapshot before shop defaults', async () => {
        const prisma = {
            sdExternalPlatformPricingTemplateAssignment: {
                findMany: jest.fn().mockResolvedValue([{
                    productId: 'product-1', templateId: 'template-1', templateVersion: 3,
                    pricingMethod: 'PERCENT_DISCOUNT', pricingValue: new Decimal(10),
                    template: { id: 'template-1', name: 'Shopee Spring' },
                }]),
            },
            sdExternalPlatformShop: { findUnique: jest.fn().mockResolvedValue({
                salesSourceId: 'source', companyId: 'company', isActive: true,
                defaultPricingMethod: 'PERCENT_MARKUP', defaultPricingValue: new Decimal(20),
            }) },
            sdExternalPlatformShopPrice: { findMany: jest.fn().mockResolvedValue([]) },
        }
        const service = new ExternalPlatformPricingService(prisma as never)
        const result = await service.resolveForLines('source', 'shop', 'company', '2026-12-10', [
            { productId: 'product-1', originalSrp: new Decimal(1000) },
        ])
        expect(result.get('product-1:')).toEqual(expect.objectContaining({
            price: new Decimal(900), source: 'PRICING_TEMPLATE', templateId: 'template-1',
            templateVersion: 3, templateName: 'Shopee Spring',
        }))
    })
})
