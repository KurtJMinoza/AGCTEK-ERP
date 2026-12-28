import { BadRequestException, ConflictException } from '@nestjs/common'
import { Prisma } from '@prisma/client'

const Decimal = Prisma.Decimal
import { FicoTaxCalculationService } from '../fico/fico-tax-calculation.service'
import { ExtPlatformTransactionService } from './ext-platform-transaction.service'
import type { PrismaService } from '../prisma/prisma.service'
import type { MaterialResolutionService } from './material-resolution.service'
import { SD_MM_ERROR, SdMmIntegrationException } from './sd-integration.errors'
import type { ProductService } from './product.service'
import type { CommercialAvailabilityService } from './commercial-availability.service'
import type { GoodsIssueService } from '../mm/stock-ops/goods-issue.service'

const vatCode = {
    id: 'tc-vat',
    companyId: 'co-1',
    code: 'OV12',
    taxType: 'VAT',
    status: 'ACTIVE',
    calculationMethod: 'TAX_INCLUSIVE',
    roundingMethod: 'HALF_UP',
    roundingLevel: 'PER_LINE_ITEM',
    decimalPrecision: 2,
    isRecoverable: true,
    taxRates: [
        {
            rate: 10,
            rateUnit: 'PERCENTAGE',
            effectiveFrom: '2020-01-01',
            effectiveTo: '2025-12-31',
            status: 'ACTIVE',
        },
        {
            rate: 12,
            rateUnit: 'PERCENTAGE',
            effectiveFrom: '2026-01-01',
            effectiveTo: null,
            status: 'ACTIVE',
        },
    ],
}

const exemptCode = {
    id: 'tc-ex',
    companyId: 'co-1',
    code: 'EX',
    taxType: 'EXEMPT_TAX',
    status: 'ACTIVE',
    calculationMethod: 'NOT_APPLICABLE',
    taxRates: [
        {
            rate: 0,
            rateUnit: 'PERCENTAGE',
            effectiveFrom: '2020-01-01',
            effectiveTo: null,
            status: 'ACTIVE',
        },
    ],
}

const materials = [
    {
        id: 'm-vat',
        materialCode: 'MAT-1',
        materialName: 'Vatable',
        sku: 'S1',
        baseUomId: 'u1',
        salesUom: null,
        taxClassification: 'VATABLE',
        taxCodeId: 'tc-vat',
        priceTaxTreatment: 'VAT_INCLUSIVE',
        taxCode: vatCode,
    },
    {
        id: 'm-ex',
        materialCode: 'MAT-2',
        materialName: 'Exempt',
        sku: 'S2',
        baseUomId: 'u1',
        salesUom: null,
        taxClassification: 'VAT_EXEMPT',
        taxCodeId: 'tc-ex',
        priceTaxTreatment: 'VAT_INCLUSIVE',
        taxCode: exemptCode,
    },
    {
        id: 'm-none',
        materialCode: 'MAT-3',
        materialName: 'No tax',
        sku: 'S3',
        baseUomId: 'u1',
        salesUom: null,
        taxClassification: null,
        taxCodeId: null,
        priceTaxTreatment: null,
        taxCode: null,
    },
]

// Catalog: p-vat links through its default variant, p-ex / p-none through an
// assignment, p-var needs a variant, p-unlinked has no material at all.
const products = [
    {
        id: 'p-vat',
        sku: 'VAT-1',
        name: 'Vatable item',
        divisionId: 'DIV_RETAIL',
        status: 'ACTIVE',
        productConfig: 'SIMPLE',
        defaultVariantId: 'v-vat-def',
    },
    {
        id: 'p-ex',
        sku: 'EX-1',
        name: 'Exempt item',
        divisionId: 'DIV_RETAIL',
        status: 'ACTIVE',
        productConfig: 'SIMPLE',
        defaultVariantId: null,
    },
    {
        id: 'p-none',
        sku: 'NT-1',
        name: 'Untaxed item',
        divisionId: 'DIV_RETAIL',
        status: 'ACTIVE',
        productConfig: 'SIMPLE',
        defaultVariantId: null,
    },
    {
        id: 'p-var',
        sku: 'SHIRT',
        name: 'Shirt',
        divisionId: 'DIV_RETAIL',
        status: 'ACTIVE',
        productConfig: 'VARIABLE',
        defaultVariantId: null,
    },
    {
        id: 'p-unlinked',
        sku: 'UNL',
        name: 'Unlinked item',
        divisionId: 'DIV_RETAIL',
        status: 'ACTIVE',
        productConfig: 'SIMPLE',
        defaultVariantId: null,
    },
]
const variants = [
    {
        id: 'v-vat-def',
        productId: 'p-vat',
        variantName: 'Default',
        sku: 'VAT-1',
        materialId: 'm-vat',
        barcode: null,
    },
    {
        id: 'v-red',
        productId: 'p-var',
        variantName: 'Red / M',
        sku: 'SHIRT-RED-M',
        materialId: 'm-vat',
        barcode: '4800001',
    },
]
/** Primary MM barcodes per material (m-none has none). */
const mmBarcodes = [
    { materialId: 'm-vat', barcodeValue: 'MM-VAT' },
    { materialId: 'm-ex', barcodeValue: 'MM-EX' },
]
const assignments: Record<string, string> = {
    'p-ex': 'm-ex',
    'p-none': 'm-none',
}

/** Available quantity per SKU (MM ATP via the storefront batch); absent = plenty. */
let stockBySku: Record<string, number> = {}
/** Barcode the storefront availability reports per SKU; absent = none. */
const stockBarcodeBySku: Record<string, string> = {
    SHIRT: '4800001',
    'VAT-1': 'MM-VAT',
}

function makeService(
    findUnique: jest.Mock = jest.fn().mockResolvedValue(null),
    taxPolicy: 'FOLLOW_MATERIAL' | 'NON_VAT_OUTPUT' = 'FOLLOW_MATERIAL',
) {
    const byIds = <T extends { id: string }>(rows: T[]) =>
        jest.fn(({ where }) =>
            Promise.resolve(rows.filter((r) => where.id.in.includes(r.id))),
        )
    const prisma = {
        // Not batch-managed: line batch/lot tracking resolves to nothing in these tests.
        mmMaterial: {
            findMany: byIds(materials),
            findFirst: jest.fn().mockResolvedValue({ batchManaged: false }),
        },
        sdProduct: { findMany: byIds(products) },
        sdProductVariant: {
            findMany: byIds(variants),
            findFirst: jest.fn().mockResolvedValue(null),
        },
        sdExtPlatformTransaction: { findUnique },
    }
    const materialResolution = {
        resolveMaterialForProduct: jest.fn(
            ({ productId }: { productId: string }) => {
                const materialId = assignments[productId]
                if (!materialId) {
                    return Promise.reject(
                        new SdMmIntegrationException(
                            SD_MM_ERROR.PRODUCT_MATERIAL_MAPPING_MISSING,
                            'missing',
                        ),
                    )
                }
                return Promise.resolve({ materialId })
            },
        ),
    }
    const productService = {
        getStorefrontAvailabilityBatch: jest.fn(
            (_division: string, items: Array<{ sku: string }>) =>
                Promise.resolve(
                    items.map(({ sku }) => {
                        const qty = stockBySku[sku] ?? 999
                        return {
                            sku,
                            availableQuantity: qty,
                            state: qty > 0 ? 'IN_STOCK' : 'OUT_OF_STOCK',
                            // ProductService attaches the variant / primary MM barcode.
                            barcode: stockBarcodeBySku[sku] ?? null,
                        }
                    }),
                ),
        ),
        primaryMaterialBarcodes: jest.fn((ids: string[]) =>
            Promise.resolve(
                new Map(
                    mmBarcodes
                        .filter((b) => ids.includes(b.materialId))
                        .map((b) => [b.materialId, b.barcodeValue]),
                ),
            ),
        ),
    }
    return new ExtPlatformTransactionService(
        prisma as unknown as PrismaService,
        new FicoTaxCalculationService(),
        materialResolution as unknown as MaterialResolutionService,
        productService as unknown as ProductService,
        {} as CommercialAvailabilityService,
        {} as GoodsIssueService,
        {
            recordAndDispatch: jest.fn(),
            reverseExtPlatformRevenueJournal: jest.fn(),
        } as never,
        {
            resolveExtPlatformPolicy: jest.fn().mockResolvedValue({
                policy: taxPolicy,
                requireMaterialTax: taxPolicy === 'FOLLOW_MATERIAL',
            }),
            resolvePosPolicy: jest.fn(),
        } as never,
    )
}

beforeEach(() => {
    stockBySku = {}
})

describe('ExtPlatformTransactionService.preview', () => {
    it('uses manual price first, then shop pricing, and preserves a zero shop price', async () => {
        const service = makeService()
        const pricedService = service as unknown as {
            externalPlatformPricing: { resolveForLines: jest.Mock }
        }
        pricedService.externalPlatformPricing = {
            resolveForLines: jest.fn().mockResolvedValue(
                new Map([
                    [
                        'p-vat:',
                        {
                            price: new Decimal(0),
                            configured: new Decimal(0),
                            source: 'SHOP_PRICE',
                        },
                    ],
                    [
                        'p-ex:',
                        {
                            price: new Decimal(450),
                            configured: new Decimal(450),
                            source: 'SHOP_PRICE',
                        },
                    ],
                ]),
            ),
        }

        const result = await service.preview({
            companyId: 'co-1',
            salesSourceId: 'SHOPEE',
            transactionDate: '2026-11-14',
            lines: [
                { productId: 'p-vat', quantity: 1 },
                {
                    productId: 'p-ex',
                    quantity: 1,
                    unitPrice: 500,
                    manualOverrideReason: 'Approved marketplace promotion',
                },
            ],
        })

        expect(result.lines[0]).toMatchObject({
            unitPrice: 0,
            configuredPlatformPrice: 0,
            pricingSource: 'SHOP_PRICE',
        })
        expect(result.lines[1]).toMatchObject({
            unitPrice: 500,
            configuredPlatformPrice: 450,
            pricingSource: 'MANUAL_OVERRIDE',
            manualOverrideReason: 'Approved marketplace promotion',
        })
    })

    it('requires a reason when a manual price is saved', async () => {
        const service = makeService() as unknown as {
            resolveLines: (
                lines: Array<Record<string, unknown>>,
                companyId: string,
                transactionDate: string,
                checkStock: boolean,
            ) => Promise<unknown>
        }
        await expect(
            service.resolveLines(
                [{ productId: 'p-vat', quantity: 1, unitPrice: 100 }],
                'co-1',
                '2026-11-14',
                false,
            ),
        ).rejects.toThrow(
            'a reason is required for a manual selling-price override',
        )
    })

    it('splits VATable and exempt lines using MM tax setup and FICO rates', async () => {
        const result = await makeService().preview({
            companyId: 'co-1',
            transactionDate: '2026-11-14',
            platformFees: 50,
            lines: [
                {
                    productId: 'p-vat',
                    quantity: 1,
                    unitPrice: 1200,
                    discount: 80,
                },
                { productId: 'p-ex', quantity: 2, unitPrice: 100 },
            ],
        })

        expect(result.lines[0]).toMatchObject({
            taxCode: 'OV12',
            taxRate: 12,
            taxAmount: 120,
            netAmount: 1000,
            grossAmount: 1120,
            taxableAmount: 1000,
        })
        expect(result.lines[1]).toMatchObject({
            taxAmount: 0,
            exemptAmount: 200,
            grossAmount: 200,
        })
        expect(result.totals).toEqual({
            grossSales: 1400,
            discount: 80,
            taxableSales: 1000,
            vatAmount: 120,
            exemptSales: 200,
            zeroRatedSales: 0,
            taxUnconfiguredSales: 0,
            nonTaxableSales: 0,
            netAmount: 1200,
            grandTotal: 1320,
            platformFees: 50,
            netSettlement: 1270,
        })
    })

    it('blocks a material with no tax configuration instead of treating it as non-taxable', async () => {
        await expect(makeService().preview({
            companyId: 'co-1',
            transactionDate: '2026-11-14',
            lines: [{ productId: 'p-none', quantity: 1, unitPrice: 30 }],
        })).rejects.toThrow(/tax classification and an active FICO tax code are required/i)
    })

    it('counts an explicitly NON-VAT transaction once, not as tax-unconfigured', async () => {
        const result = await makeService(
            jest.fn().mockResolvedValue(null),
            'NON_VAT_OUTPUT',
        ).preview({
            companyId: 'co-1',
            salesSourceId: 'SHOPEE',
            transactionDate: '2026-11-14',
            lines: [{ productId: 'p-none', quantity: 1, unitPrice: 30 }],
        })
        expect(result.totals).toMatchObject({
            nonTaxableSales: 30,
            taxUnconfiguredSales: 0,
        })
    })

    it('applies the FICO rate effective on the transaction date', async () => {
        const result = await makeService().preview({
            companyId: 'co-1',
            transactionDate: '2025-06-01',
            lines: [{ productId: 'p-vat', quantity: 1, unitPrice: 1100 }],
        })
        expect(result.lines[0]).toMatchObject({
            taxRate: 10,
            taxAmount: 100,
            netAmount: 1000,
        })
    })

    it('rejects a discount larger than the line amount', async () => {
        await expect(
            makeService().preview({
                companyId: 'co-1',
                transactionDate: '2026-11-14',
                lines: [
                    {
                        productId: 'p-vat',
                        quantity: 1,
                        unitPrice: 50,
                        discount: 60,
                    },
                ],
            }),
        ).rejects.toBeInstanceOf(BadRequestException)
    })
})

describe('ExtPlatformTransactionService catalog → material link', () => {
    const lines = [
        {
            productId: 'p-var',
            variantId: 'v-red',
            quantity: 1,
            unitPrice: 560,
            manualOverrideReason: 'Catalog test override',
        },
        {
            productId: 'p-unlinked',
            quantity: 1,
            unitPrice: 100,
            manualOverrideReason: 'Catalog test override',
        },
        {
            productId: 'p-var',
            quantity: 1,
            unitPrice: 560,
            manualOverrideReason: 'Catalog test override',
        },
    ]

    it('uses the sold variant material and flags unlinked rows without failing the preview', async () => {
        const result = await makeService().preview({
            companyId: 'co-1',
            transactionDate: '2026-11-14',
            lines,
        })

        expect(result.lines[0]).toMatchObject({
            lineNumber: 1,
            materialCode: 'MAT-1',
            taxAmount: 60,
        })
        expect(result.lines[1]).toEqual({
            lineNumber: 2,
            error: 'Unlinked item has no MM material assigned. Link it in Product Catalog first.',
        })
        expect(result.lines[2]).toEqual({
            lineNumber: 3,
            error: 'Select a variant for Shirt.',
        })
        expect(result.totals.grandTotal).toBe(560)
    })

    it('refuses to save a line whose product has no MM material', async () => {
        const service = makeService() as unknown as {
            resolveLines: (
                l: typeof lines,
                c: string,
                d: string,
                s: boolean,
            ) => Promise<unknown>
        }
        await expect(
            service.resolveLines(lines, 'co-1', '2026-11-14', true),
        ).rejects.toThrow('Unlinked item has no MM material assigned')
    })

    it('snapshots the catalog product on the saved line', async () => {
        const service = makeService() as unknown as {
            resolveLines: (
                l: typeof lines,
                c: string,
                d: string,
                s: boolean,
            ) => Promise<Array<Record<string, unknown>>>
        }
        const [saved] = await service.resolveLines(
            [lines[0]],
            'co-1',
            '2026-11-14',
            true,
        )
        expect(saved).toMatchObject({
            productId: 'p-var',
            variantId: 'v-red',
            productName: 'Shirt',
            variantName: 'Red / M',
            sku: 'SHIRT-RED-M',
            materialId: 'm-vat',
            description: 'Shirt — Red / M',
        })
    })
})

describe('ExtPlatformTransactionService barcode', () => {
    type Resolver = {
        resolveLines: (
            l: unknown[],
            c: string,
            d: string,
            s: boolean,
            sourceId?: string,
        ) => Promise<Array<{ barcode: string | null }>>
    }

    it('saves the sold variant barcode, else the primary MM barcode, else nothing', async () => {
        const service = makeService(jest.fn().mockResolvedValue(null), 'NON_VAT_OUTPUT') as unknown as Resolver
        const saved = await service.resolveLines(
            [
                {
                    productId: 'p-var',
                    variantId: 'v-red',
                    quantity: 1,
                    unitPrice: 560,
                    manualOverrideReason: 'Barcode test override',
                },
                {
                    productId: 'p-vat',
                    quantity: 1,
                    unitPrice: 100,
                    manualOverrideReason: 'Barcode test override',
                },
                {
                    productId: 'p-ex',
                    quantity: 1,
                    unitPrice: 100,
                    manualOverrideReason: 'Barcode test override',
                },
                {
                    productId: 'p-none',
                    quantity: 1,
                    unitPrice: 100,
                    manualOverrideReason: 'Barcode test override',
                },
            ],
            'co-1',
            '2026-11-14',
            false,
            'SHOPEE',
        )
        expect(saved.map((l) => l.barcode)).toEqual([
            '4800001',
            'MM-VAT',
            'MM-EX',
            null,
        ])
    })

    it('shows the same barcode while entering the sale (stock lookup)', async () => {
        const rows = await makeService().stockFor([
            { productId: 'p-var', variantId: 'v-red' },
            { productId: 'p-vat' },
            { productId: 'p-none' },
        ])
        expect(rows.map((r) => r.barcode)).toEqual(['4800001', 'MM-VAT', null])
    })
})

describe('ExtPlatformTransactionService batch and lot tracking', () => {
    it('does not inherit a primary MM batch when the external line leaves tracking blank', async () => {
        const service = makeService() as unknown as {
            resolveLines: (
                lines: unknown[],
                companyId: string,
                transactionDate: string,
                checkStock: boolean,
            ) => Promise<Array<Record<string, unknown>>>
            prisma: {
                mmMaterial: { findFirst: jest.Mock }
                sdProductVariant: { findFirst: jest.Mock }
                mmBatch: { findFirst: jest.Mock }
                mmInventoryBalance: { findMany: jest.Mock }
            }
        }
        service.prisma.mmMaterial.findFirst.mockResolvedValue({
            batchManaged: true,
            defaultExpiryDate: null,
        })
        service.prisma.mmBatch = { findFirst: jest.fn() }
        service.prisma.mmInventoryBalance = { findMany: jest.fn() }

        const [line] = await service.resolveLines(
            [
                {
                    productId: 'p-vat',
                    quantity: 1,
                    unitPrice: 100,
                    expiryDate: '2026-12-31',
                    manualOverrideReason: 'Tracking regression test',
                },
            ],
            'co-1',
            '2026-11-14',
            false,
        )

        expect(line).toMatchObject({
            batchId: null,
            batchNumber: null,
            lotNumber: null,
        })
        expect(service.prisma.mmBatch.findFirst).not.toHaveBeenCalled()
        expect(
            service.prisma.mmInventoryBalance.findMany,
        ).not.toHaveBeenCalled()
    })

    it('creates a missing batch and lot on the material when the sale is saved', async () => {
        const service = makeService() as unknown as {
            resolveExternalLineTracking: (
                materialId: string,
                batchNumber?: string,
                lotNumber?: string,
                createIfMissing?: boolean,
            ) => Promise<Record<string, unknown>>
            prisma: {
                mmBatch: {
                    findMany: jest.Mock
                    create: jest.Mock
                    update: jest.Mock
                }
                mmMaterial: { updateMany: jest.Mock }
            }
        }
        service.prisma.mmBatch = {
            findMany: jest.fn().mockResolvedValue([]),
            create: jest.fn().mockResolvedValue({
                id: 'batch-new',
                batchNumber: '123123123',
                lotNumber: '123123123',
                expiryDate: null,
            }),
            update: jest.fn(),
        }
        service.prisma.mmMaterial = {
            updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        }

        await expect(
            service.resolveExternalLineTracking(
                'm-vat',
                '123123123',
                '123123123',
                true,
            ),
        ).resolves.toMatchObject({
            batchId: 'batch-new',
            batchNumber: '123123123',
            lotNumber: '123123123',
        })
        expect(service.prisma.mmBatch.create).toHaveBeenCalledWith(
            expect.objectContaining({
                data: expect.objectContaining({
                    materialId: 'm-vat',
                    batchNumber: '123123123',
                    lotNumber: '123123123',
                }),
            }),
        )
    })

    it('uses the material batch when the entered lot already exists', async () => {
        const service = makeService() as unknown as {
            resolveExternalLineTracking: (
                materialId: string,
                batchNumber?: string,
                lotNumber?: string,
                createIfMissing?: boolean,
            ) => Promise<Record<string, unknown>>
            prisma: {
                mmBatch: { findMany: jest.Mock; create: jest.Mock }
            }
        }
        service.prisma.mmBatch = {
            findMany: jest.fn().mockResolvedValue([
                {
                    id: 'batch-fish',
                    batchNumber: 'FISH-1',
                    lotNumber: '123123123',
                    expiryDate: null,
                },
            ]),
            create: jest.fn(),
        }

        await expect(
            service.resolveExternalLineTracking(
                'm-vat',
                '123123123',
                '123123123',
                true,
            ),
        ).resolves.toMatchObject({
            batchId: 'batch-fish',
            batchNumber: 'FISH-1',
            lotNumber: '123123123',
        })
        expect(service.prisma.mmBatch.create).not.toHaveBeenCalled()
    })

    it('does not create a batch while the sale form is only previewing', async () => {
        const service = makeService() as unknown as {
            resolveExternalLineTracking: (
                materialId: string,
                batchNumber?: string,
                lotNumber?: string,
                createIfMissing?: boolean,
            ) => Promise<Record<string, unknown>>
            prisma: {
                mmBatch: { findMany: jest.Mock; create: jest.Mock }
            }
        }
        service.prisma.mmBatch = {
            findMany: jest.fn().mockResolvedValue([]),
            create: jest.fn(),
        }

        await expect(
            service.resolveExternalLineTracking(
                'm-vat',
                '123123123',
                '123123123',
                false,
            ),
        ).resolves.toMatchObject({
            batchId: null,
            batchNumber: '123123123',
            lotNumber: '123123123',
        })
        expect(service.prisma.mmBatch.create).not.toHaveBeenCalled()
    })
})

describe('ExtPlatformTransactionService stock check', () => {
    const base = { companyId: 'co-1', transactionDate: '2026-11-14' }

    it('flags an out-of-stock company-owned line and keeps the others', async () => {
        stockBySku = { 'VAT-1': 0 }
        const result = await makeService().preview({
            ...base,
            lines: [
                { productId: 'p-vat', quantity: 1, unitPrice: 100 },
                { productId: 'p-ex', quantity: 1, unitPrice: 100 },
            ],
        })
        expect(result.lines[0]).toEqual({
            lineNumber: 1,
            error: "Vatable item is out of stock. Choose third-party stock if someone else's inventory was sold.",
        })
        expect(result.lines[1]).toMatchObject({ grossAmount: 100 })
        expect(result.totals.grandTotal).toBe(100)
    })

    it('sums the same item across lines against availability', async () => {
        stockBySku = { 'EX-1': 3 }
        const result = await makeService().preview({
            ...base,
            lines: [
                { productId: 'p-ex', quantity: 2, unitPrice: 100 },
                { productId: 'p-ex', quantity: 2, unitPrice: 100 },
            ],
        })
        expect(result.lines.map((l) => l.error)).toEqual([
            'Only 3 of Exempt item in stock (4 entered).',
            'Only 3 of Exempt item in stock (4 entered).',
        ])
    })

    it('does not limit third-party stock sales', async () => {
        stockBySku = { 'VAT-1': 0 }
        const result = await makeService().preview({
            ...base,
            isCompanyInventory: false,
            lines: [{ productId: 'p-vat', quantity: 5, unitPrice: 112 }],
        })
        expect(result.lines[0]).toMatchObject({ grossAmount: 560 })
    })

    it('refuses to save a company-owned sale above availability', async () => {
        stockBySku = { 'VAT-1': 1 }
        const service = makeService() as unknown as {
            resolveLines: (
                l: unknown[],
                c: string,
                d: string,
                s: boolean,
            ) => Promise<unknown>
        }
        const lines = [
            {
                productId: 'p-vat',
                quantity: 2,
                unitPrice: 100,
                manualOverrideReason: 'Stock test override',
            },
        ]
        await expect(
            service.resolveLines(lines, 'co-1', '2026-11-14', true),
        ).rejects.toThrow('Only 1 of Vatable item in stock (2 entered).')
        await expect(
            service.resolveLines(lines, 'co-1', '2026-11-14', false),
        ).resolves.toHaveLength(1)
    })
})

describe('ExtPlatformTransactionService stock movement on approval', () => {
    const baseTx = {
        id: 'tx-1',
        transactionNumber: 'EPT-000001',
        companyId: 'co-1',
        branchId: null,
        status: 'CONFIRMED',
        isCompanyInventory: true,
        approvedBy: null,
        approvedAt: null,
    }

    function makeStatusService(
        opts: {
            tx?: Partial<typeof baseTx> & Record<string, unknown>
            available?: number
            claimCount?: number
            postedIssues?: Array<{ id: string; status: string }>
            withMm?: boolean
            packing?: Record<string, jest.Mock>
            shipments?: Record<string, jest.Mock>
            consignments?: Record<string, jest.Mock>
            package?: Record<string, unknown> | null
        } = {},
    ) {
        const tx = {
            ...baseTx,
            status: 'PACKED',
            fulfillmentStatus: 'PACKED',
            accountingStatus: 'NOT_POSTED',
            settlementStatus: 'PENDING',
            warehouseId: 'wh-1',
            packageId: 'pkg-1',
            shipmentId: 'ship-1',
            pickingTaskIds: ['task-1'],
            packingVerifiedAt: new Date('2026-11-14T10:00:00Z'),
            ...opts.tx,
            grandTotal: new Decimal(7300),
            taxTotal: new Decimal(0),
            platformFees: new Decimal(0),
            currency: 'PHP',
            salesSourceId: 'ss-1',
            salesSource: {
                code: 'SHOPEE',
                revenueRecognitionPolicy: 'ON_DELIVERY',
                ...(opts.tx?.salesSource as object | undefined),
            },
            transactionDate: new Date('2026-11-14'),
        }
        const persistedLine = {
            id: 'line-1',
            reservationLineId: 'rl-1',
            lineNumber: 1,
            materialId: 'm-1',
            productId: 'p-1',
            quantity: new Decimal(2),
            reservedQuantity: new Decimal(2),
            pickedQuantity: new Decimal(2),
            packedQuantity: new Decimal(2),
            shippedQuantity: new Decimal(
                opts.tx?.status === 'DELIVERED' ? 2 : 0,
            ),
            warehouseId: 'wh-1',
            storageBinId: 'bin-1',
            batchId: null,
            unitPrice: new Decimal(100),
            discount: new Decimal(0),
            productName: 'Necklace',
            materialCode: 'MAT-000028',
            materialName: 'Necklace',
            sku: 'SKU',
            uomId: 'uom-pcs',
            taxClassification: 'VATABLE',
            taxCodeId: 'tc-vat',
            barcode: null,
            variantId: null,
            variantName: null,
            description: null,
            batchNumber: null,
            lotNumber: null,
            expiryDate: null,
        }
        const sdAccounting = {
            recordAndDispatch: jest.fn().mockResolvedValue(undefined),
            reverseExtPlatformRevenueJournal: jest
                .fn()
                .mockResolvedValue(undefined),
        }
        const reservations = {
            createIdempotent: jest.fn().mockResolvedValue({
                id: 'res-1',
                lines: [
                    {
                        id: 'rl-1',
                        demandReferenceLineId: 'line-1',
                        reservedQuantity: 2,
                    },
                ],
            }),
            findBySourceDocument: jest
                .fn()
                .mockResolvedValue([{ id: 'res-1', warehouseId: 'wh-1' }]),
            releaseBySourceDocument: jest.fn().mockResolvedValue([]),
        }
        const allocations = {
            ensurePickTasksForHeader: jest.fn().mockResolvedValue([]),
        }
        const statusHistory: Array<Record<string, unknown>> = []
        const prisma = {
            sdExtPlatformTransaction: {
                findUnique: jest
                    .fn()
                    .mockImplementation(
                        (args: { include?: { lines?: unknown } }) => {
                            if (args?.include?.lines) {
                                return Promise.resolve({
                                    ...tx,
                                    lines: [persistedLine],
                                })
                            }
                            return Promise.resolve(tx)
                        },
                    ),
                findMany: jest
                    .fn()
                    .mockResolvedValue([
                        { id: tx.id, packageId: tx.packageId },
                    ]),
                updateMany: jest
                    .fn()
                    .mockResolvedValue({ count: opts.claimCount ?? 1 }),
                update: jest.fn().mockResolvedValue(tx),
            },
            sdExtPlatformTransactionLine: {
                findMany: jest.fn().mockResolvedValue([persistedLine]),
                update: jest.fn().mockResolvedValue(persistedLine),
                deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
            },
            sdExtPlatformStatusHistory: {
                create: jest.fn().mockImplementation(({ data }) => {
                    statusHistory.push(data)
                    return Promise.resolve(data)
                }),
                findMany: jest.fn().mockResolvedValue(statusHistory),
            },
            mmGoodsIssue: {
                findMany: jest.fn().mockResolvedValue(opts.postedIssues ?? []),
                findFirst: jest
                    .fn()
                    .mockResolvedValue({ documentNumber: 'GI-1' }),
            },
            mmAccountingEvent: {
                findMany: jest.fn().mockResolvedValue([]),
            },
            wmPackage: {
                findUnique: jest.fn().mockResolvedValue(
                    opts.package === undefined
                        ? {
                              id: 'pkg-1',
                              status: 'READY_FOR_DISPATCH',
                              shipment: { id: 'ship-1' },
                              packageNumber: 'PKG-1',
                          }
                        : opts.package,
                ),
            },
            shipment: {
                findUnique: jest.fn().mockResolvedValue({ status: 'READY' }),
            },
            wmPickingTask: {
                findMany: jest.fn().mockResolvedValue([
                    {
                        taskNumber: 'PK-1',
                        reservationLineId: 'rl-1',
                        status: 'COMPLETED',
                        requiredQty: new Decimal(2),
                        pickedQty: new Decimal(2),
                    },
                ]),
            },
            mmGoodsIssueLine: { deleteMany: jest.fn() },
            warehouse: {
                findMany: jest.fn().mockResolvedValue([]),
                findFirst: jest.fn().mockResolvedValue({ id: 'wh-1' }),
            },
            wmStorageBin: {
                findFirst: jest.fn().mockResolvedValue({ id: 'bin-1' }),
            },
            mmMaterial: {
                findMany: jest.fn().mockResolvedValue([
                    {
                        id: 'm-1',
                        materialCode: 'MAT-000028',
                        materialName: 'Necklace',
                        sku: 'SKU',
                        baseUomId: 'uom-pcs',
                        salesUom: null,
                        taxClassification: 'VATABLE',
                        taxCodeId: 'tc-vat',
                        priceTaxTreatment: 'VAT_INCLUSIVE',
                        taxCode: vatCode,
                    },
                ]),
                findFirst: jest.fn().mockResolvedValue({
                    batchManaged: false,
                    defaultExpiryDate: null,
                }),
                findUnique: jest
                    .fn()
                    .mockResolvedValue({ baseUomId: 'uom-pcs' }),
            },
            sdProductVariant: { findFirst: jest.fn().mockResolvedValue(null) },
            mmBatch: { findFirst: jest.fn().mockResolvedValue(null) },
            mmInventoryBalance: {
                findMany: jest.fn().mockResolvedValue([
                    {
                        warehouseId: 'wh-1',
                        storageBinId: 'bin-1',
                        quantity: (opts.available ?? 5) + 1,
                        reservedQuantity: 1,
                    },
                ]),
            },
        }
        const goodsIssue = {
            create: jest.fn().mockResolvedValue({ id: 'gi-1' }),
            verifySupervisor: jest.fn().mockResolvedValue({}),
            post: jest.fn().mockResolvedValue({ id: 'gi-1', status: 'POSTED' }),
            reverse: jest.fn().mockResolvedValue({}),
            linkPostedSourceToPackage: jest.fn().mockResolvedValue(1),
        }
        const prismaWithTx = prisma as unknown as {
            $transaction: jest.Mock
        }
        prismaWithTx.$transaction = jest
            .fn()
            .mockImplementation(async (fn: (db: typeof prisma) => unknown) =>
                fn(prisma),
            )
        const service = new ExtPlatformTransactionService(
            prisma as unknown as PrismaService,
            new FicoTaxCalculationService(),
            {} as MaterialResolutionService,
            {
                primaryMaterialBarcodes: jest.fn().mockResolvedValue(new Map()),
            } as unknown as ProductService,
            {} as CommercialAvailabilityService,
            goodsIssue as unknown as GoodsIssueService,
            sdAccounting as never,
            {
                resolveExtPlatformPolicy: jest.fn().mockResolvedValue({
                    policy: 'FOLLOW_MATERIAL',
                    requireMaterialTax: true,
                }),
                resolvePosPolicy: jest.fn(),
            } as never,
            reservations as never,
            allocations as never,
            opts.withMm ? ({} as never) : undefined,
            (opts.packing ??
                (opts.withMm ? ({} as never) : undefined)) as never,
            (opts.shipments ??
                (opts.withMm ? ({} as never) : undefined)) as never,
            (opts.consignments ?? undefined) as never,
        )
        return {
            service,
            prisma,
            goodsIssue,
            sdAccounting,
            reservations,
            allocations,
            statusHistory,
        }
    }

    it('reserves inventory on confirm without posting goods issue or revenue', async () => {
        const {
            service,
            goodsIssue,
            sdAccounting,
            reservations,
            allocations,
            statusHistory,
        } = makeStatusService({
            tx: {
                status: 'DRAFT',
                fulfillmentStatus: 'UNFULFILLED',
                packingVerifiedAt: null,
            },
        })
        await service.confirmOrder('tx-1', { warehouseId: 'wh-1' }, 'user-1')

        expect(reservations.createIdempotent).toHaveBeenCalledWith(
            expect.objectContaining({
                companyId: 'co-1',
                warehouseId: 'wh-1',
                sourceModule: 'SD',
                sourceDocumentType: 'EXT_PLATFORM_SALE',
                sourceDocumentId: 'tx-1',
            }),
        )
        expect(allocations.ensurePickTasksForHeader).toHaveBeenCalledWith(
            'res-1',
            'FIFO',
        )
        expect(goodsIssue.create).not.toHaveBeenCalled()
        expect(sdAccounting.recordAndDispatch).not.toHaveBeenCalled()
        expect(statusHistory).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    fromStatus: 'DRAFT',
                    toStatus: 'CONFIRMED',
                    action: 'CONFIRM',
                }),
            ]),
        )
    })

    it('does not scope MM reservation to line batch hints', async () => {
        const { service, reservations, prisma } = makeStatusService({
            tx: {
                status: 'DRAFT',
                fulfillmentStatus: 'UNFULFILLED',
                packingVerifiedAt: null,
            },
        })
        const originalFind =
            prisma.sdExtPlatformTransaction.findUnique.getMockImplementation()
        let includeCalls = 0
        prisma.sdExtPlatformTransaction.findUnique.mockImplementation(
            async (args: { include?: { lines?: unknown } }) => {
                const result = await originalFind!(args)
                if (args?.include?.lines && result?.lines?.length) {
                    includeCalls += 1
                    if (includeCalls >= 3) {
                        return {
                            ...result,
                            lines: result.lines.map(
                                (line: { batchId: string | null }) => ({
                                    ...line,
                                    batchId: 'batch-without-stock',
                                    batchNumber: '8002359',
                                }),
                            ),
                        }
                    }
                }
                return result
            },
        )

        await service.confirmOrder('tx-1', { warehouseId: 'wh-1' }, 'user-1')

        const payload = reservations.createIdempotent.mock.calls[0][0]
        expect(payload.lines[0]).not.toHaveProperty('batchId')
    })

    it('uses a new reservation idempotency key after a released reservation', async () => {
        const { service, reservations } = makeStatusService({
            tx: {
                status: 'DRAFT',
                fulfillmentStatus: 'UNFULFILLED',
                packingVerifiedAt: null,
                isCompanyInventory: true,
            },
        })
        await service.confirmOrder('tx-1', { warehouseId: 'wh-1' }, 'user-1')
        const firstKey =
            reservations.createIdempotent.mock.calls[0][0].idempotencyKey
        expect(firstKey).toMatch(/^confirm:tx-1:/)
        expect(firstKey).not.toBe('confirm:tx-1')
    })

    it('reserves using line IDs refreshed by the tax re-snapshot', async () => {
        const { service, prisma, reservations } = makeStatusService({
            tx: {
                status: 'DRAFT',
                fulfillmentStatus: 'UNFULFILLED',
                packingVerifiedAt: null,
                isCompanyInventory: true,
            },
        })
        const originalFind =
            prisma.sdExtPlatformTransaction.findUnique.getMockImplementation()
        let includeCalls = 0
        prisma.sdExtPlatformTransaction.findUnique.mockImplementation(
            async (args: { include?: { lines?: unknown } }) => {
                const result = await originalFind!(args)
                if (args?.include?.lines && result?.lines?.length) {
                    includeCalls += 1
                    return {
                        ...result,
                        lines: result.lines.map(
                            (line: { id: string }, index: number) =>
                                index === 0 && includeCalls >= 2
                                    ? { ...line, id: 'line-2' }
                                    : line,
                        ),
                    }
                }
                return result
            },
        )
        reservations.createIdempotent.mockResolvedValue({
            id: 'res-1',
            lines: [
                {
                    id: 'rl-1',
                    demandReferenceLineId: 'line-2',
                    reservedQuantity: 2,
                },
            ],
        })
        prisma.sdExtPlatformTransactionLine.update.mockImplementation(
            async ({ where }: { where: { id: string } }) => {
                if (where.id === 'line-1') {
                    throw Object.assign(new Error('No record was found'), {
                        code: 'P2025',
                    })
                }
                return { id: where.id }
            },
        )

        await expect(
            service.confirmOrder('tx-1', { warehouseId: 'wh-1' }, 'user-1'),
        ).resolves.toBeDefined()
        expect(prisma.sdExtPlatformTransactionLine.update).toHaveBeenCalledWith(
            expect.objectContaining({ where: { id: 'line-2' } }),
        )
    })

    it('validates picked quantities against ordered quantities and supports partial fulfillment', async () => {
        const { service, prisma } = makeStatusService({
            tx: { status: 'PICKING', fulfillmentStatus: 'PICKING' },
        })
        const originalFind =
            prisma.sdExtPlatformTransaction.findUnique.getMockImplementation()
        prisma.sdExtPlatformTransaction.findUnique.mockImplementation(
            async (args: { include?: { lines?: unknown } }) => {
                const result = await originalFind!(args)
                return args?.include?.lines
                    ? {
                          ...result,
                          lines: result.lines.map(
                              (line: { pickedQuantity: Prisma.Decimal }) => ({
                                  ...line,
                                  pickedQuantity: new Decimal(0),
                              }),
                          ),
                      }
                    : result
            },
        )
        await expect(
            service.recordPick(
                'tx-1',
                { lines: [{ lineId: 'line-1', pickedQuantity: 3 }] },
                'user-1',
            ),
        ).rejects.toThrow('Picked quantity (3) exceeds ordered quantity (2)')

        await service.recordPick(
            'tx-1',
            { lines: [{ lineId: 'line-1', pickedQuantity: 1 }] },
            'user-1',
        )
        expect(prisma.sdExtPlatformTransactionLine.update).toHaveBeenCalledWith(
            expect.objectContaining({
                where: { id: 'line-1' },
                data: expect.objectContaining({
                    pickedQuantity: new Decimal(1),
                }),
            }),
        )
    })

    it('mirrors verified MM packing onto the SD order so both show one stage', async () => {
        const { service, prisma } = makeStatusService({
            tx: {
                status: 'PICKED',
                fulfillmentStatus: 'PICKED',
                packingVerifiedAt: null,
            },
        })
        prisma.wmPackage.findUnique.mockResolvedValue({
            id: 'pkg-1',
            packageNumber: 'PKG-1',
            status: 'VERIFIED',
            packingListNumber: 'PL-1',
            shipment: null,
            items: [{ materialId: 'm-1', scannedQty: new Decimal(2) }],
        })
        const originalFind =
            prisma.sdExtPlatformTransaction.findUnique.getMockImplementation()
        prisma.sdExtPlatformTransaction.findUnique.mockImplementation(
            async (args: { include?: { lines?: unknown } }) => {
                const result = await originalFind!(args)
                return args?.include?.lines
                    ? {
                          ...result,
                          lines: result.lines.map(
                              (line: { packedQuantity: Prisma.Decimal }) => ({
                                  ...line,
                                  packedQuantity: new Decimal(0),
                              }),
                          ),
                      }
                    : result
            },
        )

        await service.findById('tx-1')

        expect(prisma.sdExtPlatformTransaction.update).toHaveBeenCalledWith(
            expect.objectContaining({
                where: { id: 'tx-1' },
                data: expect.objectContaining({
                    status: 'PACKED',
                    fulfillmentStatus: 'PACKED',
                    packageReference: 'PL-1',
                }),
            }),
        )
        expect(prisma.sdExtPlatformTransactionLine.update).toHaveBeenCalledWith(
            expect.objectContaining({
                where: { id: 'line-1' },
                data: expect.objectContaining({
                    packedQuantity: new Decimal(2),
                }),
            }),
        )
    })

    it('does not downgrade PACKING while the MM package is still open', async () => {
        const { service, prisma, statusHistory } = makeStatusService({
            tx: {
                status: 'PACKING',
                fulfillmentStatus: 'PACKING',
                packingVerifiedAt: null,
            },
            package: {
                id: 'pkg-1',
                packageNumber: 'PKG-1',
                status: 'OPEN',
                packingListNumber: null,
                shipment: { id: 'ship-1' },
                items: [],
            },
        })

        await service.findById('tx-1')

        expect(prisma.sdExtPlatformTransaction.update).not.toHaveBeenCalled()
        expect(statusHistory).toEqual([])
    })

    it('reconciles package-linked goods issue accounting for external platform orders', async () => {
        const { service, prisma } = makeStatusService({
            tx: { status: 'COMPLETED' },
        })
        ;(prisma.mmAccountingEvent as unknown as { findMany: jest.Mock }) = {
            findMany: jest.fn().mockResolvedValue([
                {
                    documentId: 'gi-1',
                    eventType: 'GoodsIssuePosted',
                    status: 'CONSUMED',
                    journalEntryId: 'je-cogs',
                },
                {
                    documentId: 'tx-1',
                    eventType: 'ExtPlatformSaleApproved',
                    status: 'CONSUMED',
                    journalEntryId: 'je-revenue',
                },
            ]),
        }
        prisma.mmGoodsIssue.findMany.mockImplementation(async () => [
            {
                id: 'gi-1',
                sourceDocumentType: 'PACKAGE',
                sourceDocumentId: 'pkg-1',
                packageId: 'pkg-1',
                documentNumber: 'GI-1',
                status: 'POSTED',
            },
        ])
        prisma.sdExtPlatformTransaction.findMany.mockResolvedValue([
            {
                id: 'tx-1',
                packageId: 'pkg-1',
                companyId: 'co-1',
                isCompanyInventory: true,
                status: 'COMPLETED',
                accountingStatus: 'NOT_POSTED',
                salesSource: { revenueRecognitionPolicy: 'ON_DELIVERY' },
            },
        ])
        ;(prisma as typeof prisma & { ficoJournalEntry: { findMany: jest.Mock } }).ficoJournalEntry = {
            findMany: jest.fn().mockResolvedValue([
                { id: 'je-cogs', status: 'POSTED' },
                { id: 'je-revenue', status: 'POSTED' },
            ]),
        }

        const result = await service.findById('tx-1')

        expect(result.accountingStatus).toBe('POSTED')
        expect(result.goodsIssues).toEqual([
            { documentNumber: 'GI-1', status: 'POSTED' },
        ])
    })

    it('requires packing verification before shipment', async () => {
        const unverified = makeStatusService({
            tx: {
                status: 'PACKING',
                fulfillmentStatus: 'PACKING',
                packingVerifiedAt: null,
            },
        })
        await expect(
            unverified.service.verifyPacking(
                'tx-1',
                { verified: false },
                'user-1',
            ),
        ).rejects.toThrow('Packing verification must be confirmed')

        const packedUnverified = makeStatusService({
            tx: {
                status: 'PACKED',
                fulfillmentStatus: 'PACKED',
                packingVerifiedAt: null,
            },
        })
        await expect(
            packedUnverified.service.shipOrder('tx-1', {}, 'user-1'),
        ).rejects.toThrow(
            'Packing verification is required before shipment confirmation.',
        )
    })

    it('prepares MM packing and releases the package to SCM from External Platform Sales', async () => {
        const packing = {
            createFromPickingTask: jest
                .fn()
                .mockResolvedValue({ id: 'pkg-2', status: 'OPEN' }),
            scanItem: jest.fn().mockResolvedValue({}),
            completePacking: jest
                .fn()
                .mockResolvedValue({ id: 'pkg-2', status: 'VERIFIED' }),
            markReadyForDispatch: jest.fn().mockResolvedValue({
                id: 'pkg-2',
                packageNumber: 'PKG-2',
                status: 'READY_FOR_DISPATCH',
                shipment: { id: 'ship-2' },
                scmShipment: { id: 'ship-2', reference: 'MM-PKG-2' },
                scmReleaseError: null,
            }),
        }
        const { service, prisma, goodsIssue, statusHistory } =
            makeStatusService({
                tx: {
                    status: 'PICKED',
                    fulfillmentStatus: 'PICKED',
                    packageId: null,
                    shipmentId: null,
                    packingVerifiedAt: null,
                },
                packing,
                package: {
                    id: 'pkg-2',
                    packageNumber: 'PKG-2',
                    status: 'VERIFIED',
                    packingListNumber: 'PL-2',
                    shipment: null,
                },
            })
        const originalFind =
            prisma.sdExtPlatformTransaction.findUnique.getMockImplementation()
        prisma.sdExtPlatformTransaction.findUnique.mockImplementation(
            async (args: { include?: { lines?: unknown } }) => {
                const result = await originalFind!(args)
                if (!args?.include?.lines || !result) return result
                return {
                    ...result,
                    lines: result.lines.map(
                        (line: Record<string, unknown>) => ({
                            ...line,
                            pickingTaskId: 'task-1',
                            pickedQuantity: new Decimal(2),
                            packedQuantity: new Decimal(0),
                        }),
                    ),
                }
            },
        )

        await service.readyForDispatch(
            'tx-1',
            {
                fulfillmentMethod: 'PLATFORM_MANAGED',
                shipToAddress: '123 Mabini St',
                weight: 1,
                length: 10,
                width: 10,
                height: 10,
            },
            'user-1',
        )

        expect(packing.completePacking).toHaveBeenCalledWith('pkg-2')
        expect(packing.markReadyForDispatch).toHaveBeenCalledWith(
            'pkg-2',
            expect.objectContaining({
                fulfillmentMethod: 'PLATFORM_MANAGED',
                shipToAddress: '123 Mabini St',
                weight: 1,
            }),
        )
        expect(prisma.sdExtPlatformTransaction.update).toHaveBeenCalledWith(
            expect.objectContaining({
                data: expect.objectContaining({
                    status: 'PACKED',
                    packageId: 'pkg-2',
                    shipmentId: 'ship-2',
                    fulfillmentMethod: 'PLATFORM_MANAGED',
                }),
            }),
        )
        expect(goodsIssue.post).not.toHaveBeenCalled()
        expect(statusHistory).toEqual(
            expect.arrayContaining([
                expect.objectContaining({ action: 'READY_FOR_DISPATCH' }),
            ]),
        )
    })

    it('dispatches the released package and SCM shipment before Goods Issue', async () => {
        const packing = { dispatch: jest.fn().mockResolvedValue({}) }
        const shipments = { update: jest.fn().mockResolvedValue({}) }
        const { service, goodsIssue } = makeStatusService({
            packing,
            shipments,
        })

        await service.shipOrder(
            'tx-1',
            { courierName: 'J&T', trackingNumber: 'JT-0001' },
            'user-1',
        )

        expect(packing.dispatch).toHaveBeenCalledWith('pkg-1')
        expect(shipments.update).toHaveBeenCalledWith('ship-1', {
            status: 'DISPATCHED',
        })
        expect(goodsIssue.post).toHaveBeenCalled()
    })

    it('books the SCM consignment when External Platform releases a courier package', async () => {
        const packing = {
            createFromPickingTask: jest
                .fn()
                .mockResolvedValue({ id: 'pkg-3', status: 'OPEN' }),
            scanItem: jest.fn().mockResolvedValue({}),
            completePacking: jest.fn().mockResolvedValue({}),
            markReadyForDispatch: jest.fn().mockResolvedValue({
                id: 'pkg-3',
                packageNumber: 'PKG-3',
                status: 'READY_FOR_DISPATCH',
                shipment: { id: 'ship-3' },
                scmShipment: { id: 'ship-3', reference: 'MM-PKG-3' },
                scmReleaseError: null,
            }),
        }
        const consignments = {
            ensureBookedForExternalPlatform: jest.fn().mockResolvedValue({
                carrier: { name: 'DHL Express' },
                trackingNumber: 'TEST',
            }),
        }
        const { service } = makeStatusService({
            tx: {
                status: 'PICKED',
                packageId: 'pkg-3',
                shipmentId: null,
            },
            packing,
            consignments,
            package: {
                id: 'pkg-3',
                packageNumber: 'PKG-3',
                status: 'VERIFIED',
                packingListNumber: 'PL-3',
                shipment: null,
            },
        })

        await service.readyForDispatch(
            'tx-1',
            {
                fulfillmentMethod: 'THIRD_PARTY_COURIER',
                carrierId: 'carrier-dhl',
                courierName: 'DHL',
                trackingNumber: 'TEST',
                shipToAddress: '123 Example Street',
                weight: 1,
                length: 10,
                width: 10,
                height: 10,
            },
            'user-1',
        )

        expect(
            consignments.ensureBookedForExternalPlatform,
        ).toHaveBeenCalledWith(
            expect.objectContaining({
                shipmentId: 'ship-3',
                carrierId: 'carrier-dhl',
                trackingNumber: 'TEST',
            }),
            'user-1',
        )
    })

    it('releases a third-party courier package when tracking and waybill are blank', async () => {
        const consignments = {
            ensureBookedForExternalPlatform: jest.fn(),
        }
        const { service } = makeStatusService({ consignments })

        await expect(
            service.readyForDispatch(
                'tx-1',
                {
                    fulfillmentMethod: 'THIRD_PARTY_COURIER',
                    carrierId: 'carrier-flash',
                    courierName: 'Flash Express',
                },
                'user-1',
            ),
        ).resolves.toBeDefined()
        expect(
            consignments.ensureBookedForExternalPlatform,
        ).not.toHaveBeenCalled()
    })

    it('books a third-party courier from the waybill when no tracking number is entered', async () => {
        const consignments = {
            ensureBookedForExternalPlatform: jest.fn().mockResolvedValue({
                carrier: { name: 'Flash Express' },
                trackingNumber: 'WB-100',
            }),
        }
        const { service } = makeStatusService({ consignments })

        await service.readyForDispatch(
            'tx-1',
            {
                fulfillmentMethod: 'THIRD_PARTY_COURIER',
                carrierId: 'carrier-flash',
                courierName: 'Flash Express',
                shippingLabelRef: 'WB-100',
            },
            'user-1',
        )

        expect(
            consignments.ensureBookedForExternalPlatform,
        ).toHaveBeenCalledWith(
            expect.objectContaining({
                carrierId: 'carrier-flash',
                trackingNumber: 'WB-100',
            }),
            'user-1',
        )
    })

    it('hands third-party courier shipment confirmation to SCM', async () => {
        const { service, goodsIssue } = makeStatusService({
            tx: {
                fulfillmentMethod: 'THIRD_PARTY_COURIER',
                packingVerifiedAt: new Date(),
            },
        })

        await expect(service.shipOrder('tx-1', {}, 'user-1')).rejects.toThrow(
            'Third-party courier orders are handed to SCM',
        )
        expect(goodsIssue.create).not.toHaveBeenCalled()
    })

    it('refuses dispatch preparation before picking is confirmed', async () => {
        const { service } = makeStatusService({
            tx: { status: 'CONFIRMED', fulfillmentStatus: 'RESERVED' },
        })

        await expect(
            service.readyForDispatch(
                'tx-1',
                { fulfillmentMethod: 'CUSTOMER_PICKUP' },
                'user-1',
            ),
        ).rejects.toThrow('Confirm the order and complete picking first')
    })

    it('is idempotent when the shipment is confirmed twice', async () => {
        const { service, goodsIssue } = makeStatusService({
            tx: { status: 'SHIPPED' },
        })

        await service.shipOrder('tx-1', {}, 'user-1')

        expect(goodsIssue.post).not.toHaveBeenCalled()
    })

    it('posts an MM goods issue on shipment and defers revenue when policy is ON_DELIVERY', async () => {
        const { service, goodsIssue, sdAccounting } = makeStatusService()
        await service.shipOrder(
            'tx-1',
            { trackingNumber: 'TRK-1', courierName: 'SPX' },
            'user-1',
        )

        expect(goodsIssue.create).toHaveBeenCalledWith(
            expect.objectContaining({
                companyId: 'co-1',
                warehouseId: 'wh-1',
                reservationHeaderId: 'res-1',
                issuePurpose: 'SALES',
                sourceDocumentType: 'EXT_PLATFORM_SALE',
                sourceDocumentId: 'tx-1',
                lines: [
                    {
                        materialId: 'm-1',
                        quantity: 2,
                        uomId: 'uom-pcs',
                        storageBinId: 'bin-1',
                    },
                ],
            }),
        )
        expect(goodsIssue.verifySupervisor).toHaveBeenCalledWith(
            'gi-1',
            expect.objectContaining({ sourceDocumentReference: 'EPT-000001' }),
        )
        expect(goodsIssue.post).toHaveBeenCalledWith('gi-1')
        expect(sdAccounting.recordAndDispatch).not.toHaveBeenCalled()
    })

    it('recognizes revenue on delivery when policy is ON_DELIVERY', async () => {
        const { service, sdAccounting } = makeStatusService({
            tx: {
                status: 'SHIPPED',
                fulfillmentStatus: 'SHIPPED',
                salesSource: {
                    code: 'SHOPEE',
                    revenueRecognitionPolicy: 'ON_DELIVERY',
                },
            },
        })
        await service.deliverOrder(
            'tx-1',
            { proofOfDeliveryRef: 'POD-1' },
            'user-1',
        )
        expect(sdAccounting.recordAndDispatch).toHaveBeenCalledWith(
            expect.objectContaining({
                eventType: 'ExtPlatformSaleApproved',
                documentId: 'tx-1',
            }),
        )
    })

    it('requires SCM courier delivery confirmation for platform-managed orders', async () => {
        const { service, prisma } = makeStatusService({
            tx: {
                status: 'SHIPPED',
                fulfillmentStatus: 'SHIPPED',
                fulfillmentMethod: 'PLATFORM_MANAGED',
            },
        })
        prisma.shipment.findUnique.mockResolvedValue({
            executionMode: 'THIRD_PARTY',
            courierConsignment: { status: 'IN_TRANSIT' },
        })

        await expect(
            service.deliverOrder('tx-1', {}, 'user-1'),
        ).rejects.toThrow(
            'Courier delivery confirmation is required before marking the External Platform transaction delivered.',
        )
        expect(
            prisma.sdExtPlatformTransaction.updateMany,
        ).not.toHaveBeenCalled()
    })

    it('recognizes revenue on shipment when policy is ON_SHIPMENT', async () => {
        const { service, sdAccounting } = makeStatusService({
            tx: {
                status: 'PACKED',
                fulfillmentStatus: 'PACKED',
                salesSource: {
                    code: 'LAZADA',
                    revenueRecognitionPolicy: 'ON_SHIPMENT',
                },
            },
        })
        await service.shipOrder('tx-1', {}, 'user-1')
        expect(sdAccounting.recordAndDispatch).toHaveBeenCalledWith(
            expect.objectContaining({
                eventType: 'ExtPlatformSaleApproved',
                documentId: 'tx-1',
            }),
        )
    })

    it('recognizes revenue on completion when policy is ON_COMPLETION and releases remaining reservation', async () => {
        const { service, sdAccounting, reservations } = makeStatusService({
            tx: {
                status: 'DELIVERED',
                fulfillmentStatus: 'DELIVERED',
                salesSource: {
                    code: 'SHOPEE',
                    revenueRecognitionPolicy: 'ON_COMPLETION',
                },
            },
            withMm: true,
        })
        await service.completeOrder('tx-1', {}, 'user-1')
        expect(sdAccounting.recordAndDispatch).toHaveBeenCalledWith(
            expect.objectContaining({
                eventType: 'ExtPlatformSaleApproved',
                documentId: 'tx-1',
            }),
        )
        expect(reservations.releaseBySourceDocument).toHaveBeenCalledWith(
            expect.objectContaining({ sourceDocumentId: 'tx-1' }),
        )
    })

    it('allows completion of a partial shipment when MM confirms the shipped pick', async () => {
        const { service, prisma, reservations } = makeStatusService({
            tx: { status: 'DELIVERED', fulfillmentStatus: 'DELIVERED' },
            withMm: true,
        })
        const originalFind =
            prisma.sdExtPlatformTransaction.findUnique.getMockImplementation()
        prisma.sdExtPlatformTransaction.findUnique.mockImplementation(
            async (args: { include?: { lines?: unknown } }) => {
                const result = await originalFind!(args)
                return args?.include?.lines
                    ? {
                          ...result,
                          lines: result.lines.map((line: { id: string }) => ({
                              ...line,
                              pickedQuantity: new Decimal(1),
                              packedQuantity: new Decimal(1),
                              shippedQuantity: new Decimal(1),
                          })),
                      }
                    : result
            },
        )
        prisma.wmPickingTask.findMany.mockResolvedValue([
            {
                taskNumber: 'PK-1',
                reservationLineId: 'rl-1',
                status: 'PARTIALLY_PICKED',
                pickedQty: new Decimal(1),
            },
        ])

        await expect(
            service.completeOrder('tx-1', {}, 'user-1'),
        ).resolves.toBeDefined()
        expect(reservations.releaseBySourceDocument).toHaveBeenCalledWith(
            expect.objectContaining({ sourceDocumentId: 'tx-1' }),
        )
    })

    it('blocks completion when SD shipped more than MM picked', async () => {
        const { service, prisma, reservations } = makeStatusService({
            tx: { status: 'DELIVERED', fulfillmentStatus: 'DELIVERED' },
            withMm: true,
        })
        prisma.wmPickingTask.findMany.mockResolvedValue([
            {
                taskNumber: 'PK-1',
                reservationLineId: 'rl-1',
                status: 'PARTIALLY_PICKED',
                pickedQty: new Decimal(1),
            },
        ])

        await expect(
            service.completeOrder('tx-1', {}, 'user-1'),
        ).rejects.toThrow('MM picking does not match shipped quantity')
        expect(reservations.releaseBySourceDocument).not.toHaveBeenCalled()
    })

    it('refuses shipment and restores status when available stock is short', async () => {
        const { service, prisma, goodsIssue, reservations } = makeStatusService(
            { available: 1 },
        )
        // Override line without locked storageBinId and without active reservation so bin lookup checks available stock
        prisma.sdExtPlatformTransactionLine.findMany.mockResolvedValueOnce([
            {
                id: 'line-1',
                materialId: 'm-1',
                quantity: 2,
                packedQuantity: 2,
                pickedQuantity: 2,
                warehouseId: null,
                storageBinId: null,
                batchId: null,
                productName: 'Necklace',
                materialCode: 'MAT-000028',
            },
        ])
        reservations.findBySourceDocument.mockResolvedValueOnce([])
        await expect(service.shipOrder('tx-1', {}, 'user-1')).rejects.toThrow(
            'Not enough available stock for Necklace: 1 short',
        )
        expect(goodsIssue.create).not.toHaveBeenCalled()
        expect(prisma.sdExtPlatformTransaction.update).toHaveBeenCalledWith(
            expect.objectContaining({
                data: expect.objectContaining({ status: 'PACKED' }),
            }),
        )
    })

    it('moves no stock for a third-party sale', async () => {
        const { service, goodsIssue } = makeStatusService({
            tx: { isCompanyInventory: false },
        })
        await service.shipOrder('tx-1', {}, 'user-1')
        expect(goodsIssue.create).not.toHaveBeenCalled()
    })

    it('voiding a shipped sale releases reservation, reverses goods issue, and keeps the reason', async () => {
        const { service, prisma, goodsIssue, sdAccounting, reservations } =
            makeStatusService({
                tx: { status: 'SHIPPED', accountingStatus: 'FULLY_POSTED' },
                postedIssues: [{ id: 'gi-9', status: 'POSTED' }],
            })
        await service.voidTransaction(
            'tx-1',
            { reason: ' Wrong item ' },
            'user-1',
        )
        expect(prisma.sdExtPlatformTransaction.updateMany).toHaveBeenCalledWith(
            {
                where: { id: 'tx-1', status: 'SHIPPED' },
                data: expect.objectContaining({
                    status: 'CANCELLED',
                    fulfillmentStatus: 'CANCELLED',
                    voidedBy: 'user-1',
                    voidReason: 'Wrong item',
                    voidedAt: expect.any(Date),
                }),
            },
        )
        expect(reservations.releaseBySourceDocument).toHaveBeenCalled()
        expect(goodsIssue.reverse).toHaveBeenCalledWith('gi-9', 'user-1')
        expect(sdAccounting.reverseExtPlatformRevenueJournal).toHaveBeenCalled()
    })

    it('voiding a confirmed sale releases reservation and moves no stock', async () => {
        const { service, goodsIssue, reservations } = makeStatusService({
            tx: { status: 'CONFIRMED' },
        })
        await service.voidTransaction('tx-1', { reason: 'Duplicate' }, 'user-1')
        expect(reservations.releaseBySourceDocument).toHaveBeenCalled()
        expect(goodsIssue.reverse).not.toHaveBeenCalled()
    })

    it('requires a reason and refuses drafts', async () => {
        const { service } = makeStatusService({ tx: { status: 'SHIPPED' } })
        await expect(
            service.voidTransaction('tx-1', { reason: '   ' }),
        ).rejects.toThrow('Enter why the sale is voided.')
        const draft = makeStatusService({ tx: { status: 'DRAFT' } })
        await expect(
            draft.service.voidTransaction('tx-1', { reason: 'x' }),
        ).rejects.toThrow('Draft transactions cannot be voided')
    })

    it('is idempotent for an already voided sale', async () => {
        const { service, prisma, goodsIssue } = makeStatusService({
            tx: { status: 'CANCELLED' },
        })
        await service.voidTransaction('tx-1', { reason: 'again' }, 'user-1')
        expect(
            prisma.sdExtPlatformTransaction.updateMany,
        ).not.toHaveBeenCalled()
        expect(goodsIssue.reverse).not.toHaveBeenCalled()
    })

    it('rejects a second simultaneous void', async () => {
        const { service, goodsIssue } = makeStatusService({
            tx: { status: 'SHIPPED' },
            claimCount: 0,
        })
        await expect(
            service.voidTransaction('tx-1', { reason: 'x' }),
        ).rejects.toBeInstanceOf(ConflictException)
        expect(goodsIssue.reverse).not.toHaveBeenCalled()
    })

    it('restores the sale when the stock reversal fails', async () => {
        const { service, prisma, goodsIssue } = makeStatusService({
            tx: {
                status: 'SHIPPED',
                fulfillmentStatus: 'SHIPPED',
                accountingStatus: 'COGS_POSTED',
            },
            postedIssues: [{ id: 'gi-9', status: 'POSTED' }],
        })
        goodsIssue.reverse.mockRejectedValueOnce(new Error('reverse failed'))
        await expect(
            service.voidTransaction('tx-1', { reason: 'x' }, 'user-1'),
        ).rejects.toThrow('reverse failed')
        expect(prisma.sdExtPlatformTransaction.update).toHaveBeenCalledWith(
            expect.objectContaining({
                data: expect.objectContaining({
                    status: 'SHIPPED',
                    voidedAt: null,
                    voidedBy: null,
                    voidReason: null,
                }),
            }),
        )
    })

    it('rejects a second simultaneous shipment instead of issuing stock twice', async () => {
        const { service, goodsIssue } = makeStatusService({ claimCount: 0 })
        await expect(
            service.shipOrder('tx-1', {}, 'user-1'),
        ).rejects.toBeInstanceOf(ConflictException)
        expect(goodsIssue.create).not.toHaveBeenCalled()
    })
})

describe('ExtPlatformTransactionService duplicate external reference', () => {
    it('blocks reusing another transaction reference but allows the same record on edit', async () => {
        const findFirst = jest
            .fn()
            .mockResolvedValue({ id: 'tx-1', transactionNumber: 'EPT-000001' })
        const service = makeService() as unknown as {
            assertUniqueRef: (
                s: string,
                c: string,
                shopId: string | null | undefined,
                r: string,
                ex?: string,
            ) => Promise<void>
        }
        ;(service as unknown as { prisma: { sdExtPlatformTransaction: { findFirst: jest.Mock } } }).prisma.sdExtPlatformTransaction.findFirst = findFirst
        await expect(
            service.assertUniqueRef('ss_lazada', 'co-1', null, 'LZ-1'),
        ).rejects.toBeInstanceOf(ConflictException)
        await expect(
            service.assertUniqueRef('ss_lazada', 'co-1', null, 'LZ-1', 'tx-1'),
        ).resolves.toBeUndefined()
    })
})
