import { Prisma } from '@prisma/client'
import { ExternalPlatformConfigurationService } from './external-platform-configuration.service'
import { ExternalPlatformPricingService } from './external-platform-pricing.service'

const Decimal = Prisma.Decimal

describe('External platform pricing and fee configuration', () => {
    it('resolves shop product pricing before shop defaults and SRP', async () => {
        const prisma = {
            sdExternalPlatformPricingTemplateAssignment: { findMany: jest.fn().mockResolvedValue([]) },
            sdExternalPlatformShop: {
                findUnique: jest
                    .fn()
                    .mockResolvedValue({
                        salesSourceId: 'source',
                        companyId: 'company',
                        isActive: true,
                        defaultPricingMethod: 'STANDARD_SRP',
                        defaultPricingValue: new Decimal(0),
                    }),
            },
            sdExternalPlatformShopPrice: {
                findMany: jest
                    .fn()
                    .mockResolvedValue([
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
            [{ productId: 'product-1', originalSrp: new Decimal(1000) }],
        )

        expect(result.get('product-1:')).toEqual(
            expect.objectContaining({ source: 'SHOP_PRICE' }),
        )
        expect(result.get('product-1:')?.price.toNumber()).toBe(1300)
    })

    it('calculates configured deductions and resolves withholding through the FICO tax snapshot', async () => {
        const prisma = {
            sdExternalPlatformFeeRule: {
                findMany: jest.fn().mockResolvedValue([
                    {
                        id: 'commission',
                        companyId: 'company',
                        shopId: null,
                        code: 'COMMISSION',
                        name: 'Commission',
                        classification: 'COMMISSION',
                        calculationMethod: 'PERCENTAGE',
                        calculationBasis: 'GROSS_SELLING_PRICE',
                        applicationScope: 'PER_ORDER',
                        rate: new Decimal(5),
                        fixedAmount: new Decimal(0),
                        minimumAmount: null,
                        maximumAmount: null,
                        productId: null,
                        productCategory: null,
                        taxTreatment: 'NONE',
                        taxRate: new Decimal(0),
                        glAccountId: 'gl-fee',
                        glAccountCode: '6100',
                    },
                    {
                        id: 'wht',
                        companyId: 'company',
                        shopId: null,
                        code: 'WHT',
                        name: 'Creditable withholding tax',
                        classification: 'WITHHOLDING_TAX',
                        calculationMethod: 'PERCENTAGE',
                        calculationBasis: 'GROSS_SELLING_PRICE',
                        applicationScope: 'PER_ORDER',
                        rate: new Decimal(0.5),
                        fixedAmount: new Decimal(0),
                        minimumAmount: null,
                        maximumAmount: null,
                        productId: null,
                        productCategory: null,
                        taxTreatment: 'CREDITABLE_WITHHOLDING_TAX',
                        taxCodeId: 'tax-wht',
                        taxCalculationMethod: 'TAX_EXCLUSIVE',
                        taxCode: {
                            id: 'tax-wht',
                            code: 'WHT-05',
                            taxType: 'WITHHOLDING_TAX',
                            calculationMethod: 'TAX_EXCLUSIVE',
                            roundingMethod: 'HALF_UP',
                            roundingLevel: 'PER_LINE_ITEM',
                            decimalPrecision: 2,
                            isRecoverable: true,
                            taxRates: [{ rate: new Decimal('0.5'), rateUnit: 'PERCENTAGE' }],
                        },
                        taxRate: new Decimal(0),
                        glAccountId: 'gl-wht',
                        glAccountCode: '1205',
                    },
                ]),
            },
        }
        const service = new ExternalPlatformConfigurationService(
            prisma as never,
        )
        const result = await service.resolveFees(
            'source',
            undefined,
            '2026-12-04',
            [
                {
                    lineNumber: 1,
                    productId: 'product-1',
                    productCategory: 'ACCESSORIES',
                    quantity: new Decimal(1),
                    unitPrice: new Decimal(1500),
                    lineSubtotal: new Decimal(1500),
                    grossAmount: new Decimal(1500),
                },
            ],
        )

        expect(result.total.toNumber()).toBe(82.5)
        expect(
            result.breakdown.find(
                (fee) => fee.classification === 'WITHHOLDING_TAX',
            ),
        ).toEqual(
            expect.objectContaining({
                glAccountCode: '1205',
                taxTreatment: 'CREDITABLE_WITHHOLDING_TAX',
                taxCodeId: 'tax-wht',
                estimatedAmount: new Decimal('7.5'),
            }),
        )
    })

    it('calculates the 7% transaction and 5% service fee example as a 4,400 payout', async () => {
        const rules = [
            ['TRANSACTION', 'Transaction fee', 'TRANSACTION_FEE', 7],
            ['SERVICE', 'Service fee', 'SERVICE_FEE', 5],
        ].map(([code, name, classification, rate]) => ({
            id: String(code),
            shopId: 'shop',
            code: String(code),
            name: String(name),
            classification: String(classification),
            calculationMethod: 'PERCENTAGE',
            calculationBasis: 'GROSS_SELLING_PRICE',
            applicationScope: 'PER_ORDER',
            rate: new Decimal(Number(rate)),
            fixedAmount: new Decimal(0),
            minimumAmount: null,
            maximumAmount: null,
            productId: null,
            productCategory: null,
            taxTreatment: 'NONE',
            taxRate: new Decimal(0),
            glAccountId: null,
            glAccountCode: null,
        }))
        const service = new ExternalPlatformConfigurationService({
            sdExternalPlatformPricingTemplateAssignment: { findMany: jest.fn().mockResolvedValue([]) },
            sdExternalPlatformFeeRule: {
                findMany: jest.fn().mockResolvedValue(rules),
            },
        } as never)

        const result = await service.resolveFees('source', 'shop', '2026-12-05', [
            {
                lineNumber: 1,
                productId: 'product-1',
                quantity: new Decimal(1),
                unitPrice: new Decimal(5000),
                lineSubtotal: new Decimal(5000),
                grossAmount: new Decimal(5000),
            },
        ])

        expect(result.total.toNumber()).toBe(600)
        expect(result.breakdown.map((fee) => fee.estimatedAmount.toNumber())).toEqual([
            350,
            250,
        ])
        expect(new Decimal(5000).minus(result.total).toNumber()).toBe(4400)
    })

    it('normalizes legacy inherited fee rules without blocking previews', async () => {
        const service = new ExternalPlatformConfigurationService({
            sdExternalPlatformPricingTemplateAssignment: { findMany: jest.fn().mockResolvedValue([]) },
            sdExternalPlatformFeeRule: {
                findMany: jest.fn().mockResolvedValue([
                    {
                        id: 'commission',
                        companyId: 'company',
                        shopId: null,
                        code: 'COMMISSION',
                        name: 'Commission',
                        classification: 'COMMISSION',
                        calculationMethod: 'PERCENTAGE',
                        calculationBasis: 'GROSS_SELLING_PRICE',
                        applicationScope: 'PER_ORDER',
                        rate: new Decimal(2),
                        fixedAmount: new Decimal(0),
                        minimumAmount: null,
                        maximumAmount: null,
                        productId: null,
                        productCategory: null,
                        taxTreatment: 'INHERIT',
                    },
                ]),
            },
        } as never)

        const result = await service.resolveFees('source', 'shop', '2026-12-05', [
            {
                lineNumber: 1,
                productId: 'product-1',
                quantity: new Decimal(1),
                unitPrice: new Decimal(1550),
                lineSubtotal: new Decimal(1550),
                grossAmount: new Decimal(1550),
            },
        ], 'company')

        expect(result.breakdown[0]).toEqual(expect.objectContaining({
            taxTreatment: 'NONE',
            taxAmount: new Decimal(0),
        }))
    })

    it('applies product overrides by fee type without also charging platform and shop defaults', async () => {
        const rule = (id: string, shopId: string | null, productId: string | null, rate: number) => ({
            id,
            companyId: 'company',
            shopId,
            code: 'TRANSACTION_FEE',
            name: 'Transaction Fee',
            classification: 'TRANSACTION_FEE',
            calculationMethod: 'PERCENTAGE',
            calculationBasis: 'GROSS_SELLING_PRICE',
            applicationScope: 'PER_ORDER',
            rate: new Decimal(rate),
            fixedAmount: new Decimal(0),
            minimumAmount: null,
            maximumAmount: null,
            productId,
            productCategory: null,
            taxTreatment: 'NONE',
            taxRate: new Decimal(0),
            glAccountId: null,
            glAccountCode: null,
        })
        const service = new ExternalPlatformConfigurationService({
            sdExternalPlatformPricingTemplateAssignment: { findMany: jest.fn().mockResolvedValue([]) },
            sdExternalPlatformFeeRule: {
                findMany: jest.fn().mockResolvedValue([
                    rule('platform', null, null, 2),
                    rule('shop', 'shop-a', null, 2.5),
                    rule('product', 'shop-a', 'product-a', 3),
                ]),
            },
        } as never)

        const result = await service.resolveFees('source', 'shop-a', '2026-12-05', [
            {
                lineNumber: 1,
                productId: 'product-a',
                quantity: new Decimal(1),
                unitPrice: new Decimal(1000),
                lineSubtotal: new Decimal(1000),
                grossAmount: new Decimal(1000),
            },
        ], 'company')

        expect(result.total.toNumber()).toBe(30)
        expect(result.breakdown).toHaveLength(1)
        expect(result.breakdown[0].sourceRuleId).toBe('product')
    })

    it('allocates a fixed per-order product override across mixed products once', async () => {
        const rules = ['product-a', 'product-b'].map((productId) => ({
            id: productId,
            companyId: 'company',
            shopId: 'shop-a',
            code: 'SERVICE_FEE',
            name: 'Service Fee',
            classification: 'SERVICE_FEE',
            calculationMethod: 'FIXED_AMOUNT',
            calculationBasis: 'GROSS_SELLING_PRICE',
            applicationScope: 'PER_ORDER',
            rate: new Decimal(0),
            fixedAmount: new Decimal(20),
            minimumAmount: null,
            maximumAmount: null,
            productId,
            productCategory: null,
            taxTreatment: 'NONE',
            taxRate: new Decimal(0),
            glAccountId: null,
            glAccountCode: null,
        }))
        const service = new ExternalPlatformConfigurationService({
            sdExternalPlatformPricingTemplateAssignment: { findMany: jest.fn().mockResolvedValue([]) },
            sdExternalPlatformFeeRule: { findMany: jest.fn().mockResolvedValue(rules) },
        } as never)

        const result = await service.resolveFees('source', 'shop-a', '2026-12-05', [
            { lineNumber: 1, productId: 'product-a', quantity: new Decimal(1), unitPrice: new Decimal(100), lineSubtotal: new Decimal(100), grossAmount: new Decimal(100) },
            { lineNumber: 2, productId: 'product-b', quantity: new Decimal(1), unitPrice: new Decimal(300), lineSubtotal: new Decimal(300), grossAmount: new Decimal(300) },
        ], 'company')

        expect(result.total.toNumber()).toBe(20)
        expect(result.breakdown.map((fee) => fee.estimatedAmount.toNumber())).toEqual([5, 15])
    })

    it('loads fee rules with only relations that exist on the schema', async () => {
        const findMany = jest.fn().mockResolvedValue([])
        const service = new ExternalPlatformConfigurationService({
            sdExternalPlatformFeeRule: { findMany },
        } as never)

        await service.listFeeRules({ salesSourceId: 'source' } as never)

        const include = findMany.mock.calls[0][0].include
        expect(include).not.toHaveProperty('variant')
        expect(include).toHaveProperty('offsetAccount')
        expect(include).toHaveProperty('taxCode')
    })

    it('saves fee account IDs without writing an offset account code column that is not on the fee-rule model', async () => {
        const create = jest.fn().mockImplementation(({ data }) =>
            Promise.resolve({ id: 'fee-rule-1', ...data }),
        )
        const db = {
            sdExternalPlatformFeeRule: {
                findFirst: jest.fn().mockResolvedValue(null),
                create,
            },
            ficoCompanyAccountingSettings: {
                findFirst: jest.fn().mockResolvedValue({ chartOfAccountsId: 'chart-1' }),
            },
            ficoGlAccount: {
                findFirst: jest.fn().mockImplementation(({ where }) =>
                    Promise.resolve(
                        where.id === 'fee-expense'
                            ? {
                                  accountCode: '6100',
                                  accountName: 'Marketplace Fees and Commissions Expense',
                                  accountType: 'EXPENSE',
                                  isReconciliationAccount: false,
                                  reconciliationType: null,
                                  accountGroup: { code: 'OPEX', name: 'Operating Expenses' },
                              }
                            : {
                                  accountCode: '110300',
                                  accountName: 'Marketplace Clearing',
                                  accountType: 'ASSET',
                                  isReconciliationAccount: false,
                                  reconciliationType: null,
                                  accountGroup: { code: 'ASSET', name: 'Current Assets' },
                              },
                    ),
                ),
            },
            sdExternalPlatformFeeAuditLog: { create: jest.fn() },
        }
        const service = new ExternalPlatformConfigurationService({
            sdSalesSource: {
                findUnique: jest.fn().mockResolvedValue({
                    id: 'ss_shopee',
                    code: 'SHOPEE',
                    isActive: true,
                }),
            },
            sdExternalPlatformShop: { findMany: jest.fn().mockResolvedValue([]) },
            $transaction: jest
                .fn()
                .mockImplementation((callback: (tx: unknown) => Promise<unknown>) => callback(db)),
        } as never)

        await service.bulkSaveFeeRules({
            salesSourceId: 'ss_shopee',
            companyId: 'company-1',
            items: [
                {
                    name: 'Commission Fee',
                    classification: 'COMMISSION',
                    calculationMethod: 'PERCENTAGE',
                    rate: 5,
                    glAccountId: 'fee-expense',
                    offsetAccountId: 'marketplace-clearing',
                    validFrom: '2026-12-09',
                    productId: 'product-1',
                },
            ],
        } as never)

        expect(create).toHaveBeenCalledTimes(1)
        const createData = create.mock.calls[0][0].data
        expect(createData).toEqual(
            expect.objectContaining({
                glAccountId: 'fee-expense',
                glAccountCode: '6100',
                offsetAccountId: 'marketplace-clearing',
            }),
        )
        expect(createData).not.toHaveProperty('offsetAccountCode')
    })

    it('hard deletes a fee rule and records the previous configuration in audit', async () => {
        const rule = {
            id: 'fee-1',
            salesSourceId: 'source',
            shopId: null,
            code: 'QA_FEE',
            name: 'QA fee',
            classification: 'COMMISSION',
            calculationMethod: 'PERCENTAGE',
            calculationBasis: 'GROSS_SELLING_PRICE',
            applicationScope: 'PER_ORDER',
            rate: new Decimal(1),
            fixedAmount: new Decimal(0),
            taxTreatment: 'NONE',
            taxRate: new Decimal(0),
            glAccountId: null,
            validFrom: new Date('2026-12-05'),
            validTo: null,
            isActive: false,
        }
        const db = {
            sdExternalPlatformFeeAuditLog: { create: jest.fn() },
            sdExternalPlatformFeeRule: { delete: jest.fn() },
        }
        const prisma = {
            sdExternalPlatformFeeRule: {
                findUnique: jest.fn().mockResolvedValue(rule),
            },
            $transaction: jest.fn(async (callback: (tx: unknown) => unknown) =>
                callback(db),
            ),
        }
        const service = new ExternalPlatformConfigurationService(
            prisma as never,
        )

        await service.deleteFeeRule('fee-1', 'admin-1')

        expect(db.sdExternalPlatformFeeRule.delete).toHaveBeenCalledWith({
            where: { id: 'fee-1' },
        })
        expect(db.sdExternalPlatformFeeAuditLog.create).toHaveBeenCalledWith(
            expect.objectContaining({
                data: expect.objectContaining({
                    action: 'DELETE',
                    feeRuleId: 'fee-1',
                    performedBy: 'admin-1',
                }),
            }),
        )
    })
})

describe('company-level external platform price configuration', () => {
    it('saves price rules without requiring a connected shop', async () => {
        const savedRow = {
            id: 'price-1', salesSourceId: 'source', companyId: 'company', shopId: null,
            productId: 'product', variantId: null, price: new Decimal(50000),
            pricingMethod: 'FIXED', validFrom: new Date('2026-12-07T00:00:00.000Z'),
            validTo: null, isActive: true,
        }
        const db = {
            sdExternalPlatformShopPrice: {
                findFirst: jest.fn().mockResolvedValue(null),
                create: jest.fn().mockResolvedValue(savedRow),
            },
            sdExternalPlatformShopPriceAuditLog: { create: jest.fn().mockResolvedValue({}) },
        }
        const prisma = {
            sdSalesSource: { findUnique: jest.fn().mockResolvedValue({ id: 'source', code: 'SHOPEE', isActive: true }) },
            company: { findUnique: jest.fn().mockResolvedValue({ id: 'company' }) },
            sdProduct: { findUnique: jest.fn().mockResolvedValue({ id: 'product' }) },
            sdProductVariant: { findFirst: jest.fn() },
            sdExternalPlatformShop: { findUnique: jest.fn() },
            $transaction: jest.fn(async (callback: (tx: typeof db) => Promise<unknown>) => callback(db)),
        }
        const service = new ExternalPlatformConfigurationService(prisma as never)
        const result = await service.bulkSaveShopPrices({
            salesSourceId: 'source', companyId: 'company', validFrom: '2026-12-07',
            items: [{ productId: 'product', price: 50000 }],
        })
        expect(prisma.sdExternalPlatformShop.findUnique).not.toHaveBeenCalled()
        expect(db.sdExternalPlatformShopPrice.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ salesSourceId: 'source', companyId: 'company', shopId: null }),
        }))
        expect(result.data[0].price).toBe(50000)
    })
})
