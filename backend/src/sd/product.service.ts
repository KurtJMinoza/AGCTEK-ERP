import {
    BadRequestException,
    ConflictException,
    Injectable,
    NotFoundException,
} from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { Decimal } from '@prisma/client/runtime/library'
import { PrismaService } from '../prisma/prisma.service'
import { buildMaterialTaxProjection } from '../mm/materials/material-tax'
import {
    CreateProductDto,
    ListProductsQueryDto,
    PRODUCT_GALLERY_MAX,
    UpdateProductDto,
} from './dto/product.dto'
import { CommercialAvailabilityService } from './commercial-availability.service'
import { resolveMaterialLineTracking } from '../mm/batches/line-tracking.util'
import {
    PRODUCT_IMAGE_MAX_BYTES,
    PRODUCT_VIDEO_MAX,
    PRODUCT_VIDEO_MAX_BYTES,
    deleteProductImageByUrl,
    isProductVideoUrl,
    saveProductImage,
    saveProductVideo,
} from './product-image-storage'

const DIVISION_SKU_PREFIX: Record<string, string> = {
    DIV_RETAIL: 'RET',
    DIV_LPG: 'LPG',
    DIV_APPLIANCES: 'MCO',
}

/** Product lifecycle statuses (column `sd_products.status`). */
export const PRODUCT_STATUSES = ['ACTIVE', 'INACTIVE', 'ARCHIVED'] as const

/** 409 message when a referenced product cannot be hard-deleted. */
export const PRODUCT_IN_USE_MESSAGE =
    'This product cannot be deleted because it is already used in orders, picking, packing, shipment, invoice, or inventory. You can deactivate it instead.'

/** Live availability of one product, read from the MM inventory ledger. */
export type ProductAvailability = {
    sku: string
    hasVariants: boolean
    variantId: string | null
    materialId: string | null
    /** Company scope used for ledger / FEFO batch (not always returned to clients). */
    companyId?: string | null
    /** Sellable quantity (MM available = on hand − reserved). */
    availableQuantity: number
    reservedQuantity: number
    physicalStock: number
    ledgerAvailable?: number
    /** Latest MM batch for the resolved material (display only). */
    primaryBatchNumber?: string | null
    primaryLotNumber?: string | null
    /** FEFO batch expiry for the resolved material (YYYY-MM-DD display). */
    primaryProductExpiry?: string | null
    /** Variant barcode, else the material's primary MM barcode (display only). */
    barcode?: string | null
    state:
        | 'IN_STOCK'
        | 'LOW_STOCK'
        | 'OUT_OF_STOCK'
        | 'NOT_MAPPED'
        | 'NON_INVENTORY'
}

/** One stock question: a SKU and, for variant products, the chosen variant. */
export type ProductAvailabilityRequest = {
    sku: string
    variantId?: string | null
}

/** Below this many sellable units a product counts as LOW_STOCK. */
const LOW_STOCK_THRESHOLD = 10

/** Category for products without an MM material (non-stock / service). */
const DEFAULT_PRODUCT_CATEGORY = 'General'

/** Active MM links, used to resolve the product category from Material Master. */
/** Internal placeholder variant names that must never reach the storefront. */
const isGenericVariantName = (name: string | null | undefined) =>
    !name || /^default$/i.test(name.trim())

const WITH_MATERIAL_CATEGORY = {
    materialAssignments: {
        where: { status: 'ACTIVE' },
        orderBy: { effectiveFrom: 'asc' },
        select: {
            materialId: true,
            companyId: true,
            company: {
                select: {
                    id: true,
                    name: true,
                    code: true,
                    logoUrl: true,
                },
            },
            material: {
                select: {
                    brand: true,
                    standardCost: true,
                    materialCategory: {
                        select: { name: true, imageUrl: true },
                    },
                },
            },
        },
    },
    /**
     * VARIABLE products carry no parent-level assignment — the variant owns
     * its material, so the catalog scope and the displayed category/company
     * are resolved through the variants.
     */
    variants: {
        where: { isActive: true },
        orderBy: { sortOrder: 'asc' },
        select: {
            id: true,
            materialId: true,
            companyId: true,
            variantName: true,
            sku: true,
            price: true,
            imageUrl: true,
            isDefault: true,
            isPublished: true,
            isHidden: true,
            sortOrder: true,
            company: {
                select: {
                    id: true,
                    name: true,
                    code: true,
                    logoUrl: true,
                },
            },
            material: {
                select: {
                    brand: true,
                    standardCost: true,
                    materialCategory: {
                        select: { name: true, imageUrl: true },
                    },
                },
            },
        },
    },
} satisfies Prisma.SdProductInclude

type ProductWithMaterialCategory = Prisma.SdProductGetPayload<{
    include: typeof WITH_MATERIAL_CATEGORY
}>

@Injectable()
export class ProductService {
    constructor(private prisma: PrismaService) {}

    async suggestSku(divisionId: string) {
        const sku = await this.generateNextProductSku(divisionId)
        return { divisionId, sku }
    }

    /**
     * Live ATP for the storefront / Product Catalog list.
     *
     * Stock is always read from the MM inventory ledger through
     * `CommercialAvailabilityService` (never from material master cache fields):
     *   available = unrestricted on-hand − active reservations.
     *
     * When the product has variants the stock item is the variant's linked
     * material — the parent product's material is never used. The caller may
     * pass the selected `variantId`; otherwise the default active variant (or
     * the first active variant) is used.
     */
    async getStorefrontAvailability(
        divisionId: string,
        sku: string,
        availability: CommercialAvailabilityService,
        variantId?: string,
    ): Promise<ProductAvailability> {
        const normalized = sku.trim().toUpperCase()
        const product = await this.prisma.sdProduct.findUnique({
            where: { divisionId_sku: { divisionId, sku: normalized } },
            select: { id: true, productType: true, isActive: true, status: true },
        })
        if (
            !product ||
            !product.isActive ||
            (product.status !== undefined && product.status !== 'ACTIVE')
        ) {
            return {
                sku: normalized,
                hasVariants: false,
                variantId: null,
                materialId: null,
                availableQuantity: 0,
                reservedQuantity: 0,
                physicalStock: 0,
                state: 'OUT_OF_STOCK',
            }
        }

        if (product.productType !== 'STOCK_ITEM') {
            return {
                sku: normalized,
                hasVariants: false,
                variantId: null,
                materialId: null,
                availableQuantity: 999_999,
                reservedQuantity: 0,
                physicalStock: 999_999,
                state: 'NON_INVENTORY',
            }
        }

        // Variants own the stock whenever the product has them.
        const variants = await this.prisma.sdProductVariant.findMany({
            where: { productId: product.id },
            orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
        })
        if (variants.length) {
            const selected =
                (variantId
                    ? variants.find((variant) => variant.id === variantId)
                    : null) ??
                variants.find((variant) => variant.isDefault && variant.isActive) ??
                variants.find((variant) => variant.isActive) ??
                null
            if (!selected) {
                return {
                    sku: normalized,
                    hasVariants: true,
                    variantId: null,
                    materialId: null,
                    availableQuantity: 0,
                    reservedQuantity: 0,
                    physicalStock: 0,
                    state: 'OUT_OF_STOCK',
                }
            }
            return this.availabilityForMaterial({
                sku: normalized,
                materialId: selected.materialId,
                companyId: selected.companyId,
                variantId: selected.id,
                hasVariants: true,
                availability,
                fallbackCompanyId: await this.primaryAssignmentCompanyId(
                    product.id,
                    divisionId,
                ),
            })
        }

        const assignments =
            await this.prisma.sdProductMaterialAssignment.findMany({
                where: {
                    productId: product.id,
                    status: 'ACTIVE',
                    OR: [{ divisionId: null }, { divisionId }],
                },
                orderBy: { effectiveFrom: 'desc' },
            })
        if (!assignments.length) {
            return {
                sku: normalized,
                hasVariants: false,
                variantId: null,
                materialId: null,
                availableQuantity: 0,
                reservedQuantity: 0,
                physicalStock: 0,
                ledgerAvailable: 0,
                state: 'NOT_MAPPED',
            }
        }

        const companyId = assignments[0].companyId
        const materialIds = [
            ...new Set(
                assignments.map((row) => row.materialId).filter(Boolean),
            ),
        ]

        const ledgers = []
        for (const materialId of materialIds) {
            ledgers.push(
                await availability.getCompanyMaterialLedger(
                    materialId,
                    companyId,
                ),
            )
        }
        const numbers = this.availabilityFromLedger(ledgers)

        const [enriched] = await this.attachPrimaryBatchTrackingAsync([
            {
                sku: normalized,
                hasVariants: false,
                variantId: null,
                materialId: materialIds.length === 1 ? materialIds[0] : null,
                companyId,
                ...numbers,
            },
        ])
        return enriched
    }

    /**
     * Sellable numbers for one stock target, read from the MM ledger.
     *
     * A product with several assigned materials is a kit: it can only be sold
     * while EVERY material is available, so the sellable quantity is the
     * minimum across them. On-hand, reserved and ledger-available are summed.
     */
    private availabilityFromLedger(
        ledgers: Array<{
            onHandQty: number
            availableQty: number
            reservedQty: number
        }>,
    ): Pick<
        ProductAvailability,
        | 'availableQuantity'
        | 'reservedQuantity'
        | 'physicalStock'
        | 'ledgerAvailable'
        | 'state'
    > {
        const sellable = ledgers.length
            ? Math.min(...ledgers.map((ledger) => ledger.availableQty))
            : 0
        const availableQuantity = Math.max(0, Math.floor(sellable))
        const reservedQuantity = Math.max(
            0,
            Math.floor(
                ledgers.reduce((sum, ledger) => sum + ledger.reservedQty, 0),
            ),
        )
        const physicalStock = Math.max(
            0,
            Math.floor(
                ledgers.reduce((sum, ledger) => sum + ledger.onHandQty, 0),
            ),
        )
        const ledgerAvailable = Math.max(
            0,
            Math.floor(
                ledgers.reduce((sum, ledger) => sum + ledger.availableQty, 0),
            ),
        )
        const state: ProductAvailability['state'] =
            availableQuantity <= 0
                ? 'OUT_OF_STOCK'
                : availableQuantity < LOW_STOCK_THRESHOLD
                  ? 'LOW_STOCK'
                  : 'IN_STOCK'
        return {
            availableQuantity,
            reservedQuantity,
            physicalStock,
            ledgerAvailable,
            state,
        }
    }

    /**
     * Live ATP for MANY products in one pass — the POS terminal polls this for
     * the whole cart instead of one request per line.
     *
     * Same MM ledger authority and the same rules as
     * `getStorefrontAvailability`: a variant product reads the selected
     * variant's own material, a kit reads the minimum across its materials,
     * and a product without a material mapping is reported as NOT_MAPPED.
     */
    async getStorefrontAvailabilityBatch(
        divisionId: string,
        requests: ProductAvailabilityRequest[],
        availability: CommercialAvailabilityService,
    ): Promise<ProductAvailability[]> {
        const wanted = requests
            .map((request) => ({
                sku: request.sku.trim().toUpperCase(),
                variantId: request.variantId?.trim() || null,
            }))
            .filter((request) => request.sku.length > 0)
        if (!wanted.length) return []

        const skus = [...new Set(wanted.map((request) => request.sku))]
        const products = await this.prisma.sdProduct.findMany({
            where: { divisionId, sku: { in: skus } },
            select: {
                id: true,
                sku: true,
                productType: true,
                isActive: true,
                status: true,
            },
        })
        const productBySku = new Map(products.map((p) => [p.sku, p]))
        const productIds = products.map((product) => product.id)

        const [variants, assignments] = await Promise.all([
            this.prisma.sdProductVariant.findMany({
                where: { productId: { in: productIds } },
                orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
                select: {
                    id: true,
                    productId: true,
                    materialId: true,
                    companyId: true,
                    isActive: true,
                    isDefault: true,
                },
            }),
            this.prisma.sdProductMaterialAssignment.findMany({
                where: {
                    productId: { in: productIds },
                    status: 'ACTIVE',
                    OR: [{ divisionId: null }, { divisionId }],
                },
                orderBy: { effectiveFrom: 'desc' },
                select: {
                    productId: true,
                    materialId: true,
                    companyId: true,
                },
            }),
        ])

        const variantsByProduct = new Map<string, typeof variants>()
        for (const variant of variants) {
            const list = variantsByProduct.get(variant.productId) ?? []
            list.push(variant)
            variantsByProduct.set(variant.productId, list)
        }
        const assignmentsByProduct = new Map<string, typeof assignments>()
        for (const assignment of assignments) {
            const list = assignmentsByProduct.get(assignment.productId) ?? []
            list.push(assignment)
            assignmentsByProduct.set(assignment.productId, list)
        }

        type StockTarget = {
            sku: string
            hasVariants: boolean
            variantId: string | null
            materialId: string | null
            companyId: string | null
            materialIds: string[]
            /** Terminal state that needs no ledger read. */
            fixed?: ProductAvailability['state']
        }

        const targets: StockTarget[] = wanted.map((request) => {
            const product = productBySku.get(request.sku)
            const base = {
                sku: request.sku,
                hasVariants: false,
                variantId: null,
                materialId: null,
                companyId: null,
                materialIds: [] as string[],
            }
            if (
                !product ||
                !product.isActive ||
                (product.status !== undefined && product.status !== 'ACTIVE')
            ) {
                return { ...base, fixed: 'OUT_OF_STOCK' }
            }
            if (product.productType !== 'STOCK_ITEM') {
                return { ...base, fixed: 'NON_INVENTORY' }
            }

            const productVariants = variantsByProduct.get(product.id) ?? []
            if (productVariants.length) {
                const selected =
                    (request.variantId
                        ? productVariants.find(
                              (variant) => variant.id === request.variantId,
                          )
                        : null) ??
                    productVariants.find(
                        (variant) => variant.isDefault && variant.isActive,
                    ) ??
                    productVariants.find((variant) => variant.isActive) ??
                    null
                if (!selected) {
                    return { ...base, hasVariants: true, fixed: 'OUT_OF_STOCK' }
                }
                const fallbackCompanyId =
                    assignmentsByProduct.get(product.id)?.[0]?.companyId ?? null
                const companyId = selected.companyId ?? fallbackCompanyId
                if (!selected.materialId || !companyId) {
                    return {
                        ...base,
                        hasVariants: true,
                        variantId: selected.id,
                        companyId,
                        fixed: 'NOT_MAPPED',
                    }
                }
                return {
                    ...base,
                    hasVariants: true,
                    variantId: selected.id,
                    materialId: selected.materialId,
                    companyId,
                    materialIds: [selected.materialId],
                }
            }

            const productAssignments = assignmentsByProduct.get(product.id) ?? []
            if (!productAssignments.length) {
                return { ...base, fixed: 'NOT_MAPPED' }
            }
            const materialIds = [
                ...new Set(
                    productAssignments
                        .map((assignment) => assignment.materialId)
                        .filter(Boolean),
                ),
            ]
            return {
                ...base,
                materialId: materialIds.length === 1 ? materialIds[0] : null,
                companyId: productAssignments[0].companyId,
                materialIds,
            }
        })

        // One ledger read per company instead of one query per material.
        const materialIdsByCompany = new Map<string, Set<string>>()
        for (const target of targets) {
            if (target.fixed || !target.companyId) continue
            const ids = materialIdsByCompany.get(target.companyId) ?? new Set()
            for (const materialId of target.materialIds) ids.add(materialId)
            materialIdsByCompany.set(target.companyId, ids)
        }
        const ledgersByCompany = new Map<
            string,
            Map<
                string,
                {
                    onHandQty: number
                    availableQty: number
                    reservedQty: number
                }
            >
        >()
        for (const [companyId, materialIds] of materialIdsByCompany) {
            ledgersByCompany.set(
                companyId,
                await availability.getCompanyMaterialLedgerBatch(
                    companyId,
                    [...materialIds],
                ),
            )
        }

        const rows = targets.map((target) => {
            if (target.fixed) {
                const unlimited = target.fixed === 'NON_INVENTORY'
                return {
                    sku: target.sku,
                    hasVariants: target.hasVariants,
                    variantId: target.variantId,
                    materialId: target.materialId,
                    companyId: target.companyId,
                    availableQuantity: unlimited ? 999_999 : 0,
                    reservedQuantity: 0,
                    physicalStock: unlimited ? 999_999 : 0,
                    ledgerAvailable: unlimited ? 999_999 : 0,
                    state: target.fixed,
                }
            }
            const companyLedgers = target.companyId
                ? ledgersByCompany.get(target.companyId)
                : undefined
            const ledgers = target.materialIds
                .map((materialId) => companyLedgers?.get(materialId))
                .filter(
                    (ledger): ledger is {
                        onHandQty: number
                        availableQty: number
                        reservedQty: number
                    } => Boolean(ledger),
                )
            return {
                sku: target.sku,
                hasVariants: target.hasVariants,
                variantId: target.variantId,
                materialId: target.materialId,
                companyId: target.companyId,
                ...this.availabilityFromLedger(ledgers),
            }
        })
        return this.attachPrimaryBatchTrackingAsync(rows)
    }

    /** Company of the primary active product–material assignment, if any. */
    private async primaryAssignmentCompanyId(
        productId: string,
        divisionId: string,
    ) {
        const assignment =
            await this.prisma.sdProductMaterialAssignment.findFirst({
                where: {
                    productId,
                    status: 'ACTIVE',
                    OR: [{ divisionId: null }, { divisionId }],
                },
                orderBy: { effectiveFrom: 'desc' },
            })
        return assignment?.companyId ?? null
    }

    /**
     * Ledger-backed availability for one variant's own MM material. A variant
     * that links to no material of its own reports NOT_MAPPED — the parent
     * product's stock must never be presented as the variant's stock.
     */
    private async primaryBatchByMaterialIds(materialIds: string[]) {
        const unique = [...new Set(materialIds.filter(Boolean))]
        if (!unique.length) return new Map<string, { batchNumber: string; lotNumber: string | null }>()
        const rows = await this.prisma.mmBatch.findMany({
            where: { materialId: { in: unique }, deletedAt: null },
            orderBy: { createdAt: 'desc' },
            distinct: ['materialId'],
            select: { materialId: true, batchNumber: true, lotNumber: true },
        })
        return new Map(
            rows.map((row) => [
                row.materialId,
                { batchNumber: row.batchNumber, lotNumber: row.lotNumber },
            ]),
        )
    }

    private attachPrimaryBatchTracking(
        rows: ProductAvailability[],
        batchByMaterial?: Map<string, { batchNumber: string; lotNumber: string | null }>,
    ): ProductAvailability[] {
        const map =
            batchByMaterial ??
            new Map<string, { batchNumber: string; lotNumber: string | null }>()
        return rows.map((row) => {
            const tracking = row.materialId ? map.get(row.materialId) : undefined
            return {
                ...row,
                primaryBatchNumber: tracking?.batchNumber ?? null,
                primaryLotNumber: tracking?.lotNumber ?? null,
            }
        })
    }

    private async attachPrimaryBatchTrackingAsync(
        rows: ProductAvailability[],
    ): Promise<ProductAvailability[]> {
        const keys = new Map<
            string,
            { materialId: string; companyId: string | null }
        >()
        for (const row of rows) {
            if (!row.materialId) continue
            const companyId = row.companyId ?? null
            keys.set(`${row.materialId}:${companyId ?? ''}`, {
                materialId: row.materialId,
                companyId,
            })
        }
        const trackingByKey = new Map<
            string,
            Awaited<ReturnType<typeof resolveMaterialLineTracking>>
        >()
        await Promise.all(
            [...keys.entries()].map(async ([key, { materialId, companyId }]) => {
                trackingByKey.set(
                    key,
                    await resolveMaterialLineTracking(
                        this.prisma,
                        materialId,
                        companyId,
                    ),
                )
            }),
        )
        const variantIds = [
            ...new Set(rows.map((r) => r.variantId).filter((id): id is string => !!id)),
        ]
        const variantRows = variantIds.length
            ? await this.prisma.sdProductVariant.findMany({
                  where: { id: { in: variantIds } },
                  select: { id: true, catalogExpiryDate: true },
              })
            : []
        const variantCatalogExpiry = new Map(
            variantRows.map((v) => [
                v.id,
                v.catalogExpiryDate
                    ? v.catalogExpiryDate.toISOString().slice(0, 10)
                    : null,
            ]),
        )
        const tracked = rows.map((row) => {
            if (!row.materialId) {
                return {
                    ...row,
                    primaryBatchNumber: null,
                    primaryLotNumber: null,
                    primaryProductExpiry: null,
                }
            }
            const key = `${row.materialId}:${row.companyId ?? ''}`
            const tracking = trackingByKey.get(key)
            const catalogExpiry = row.variantId
                ? variantCatalogExpiry.get(row.variantId) ?? null
                : null
            return {
                ...row,
                primaryBatchNumber: tracking?.batchNumber ?? null,
                primaryLotNumber: tracking?.lotNumber ?? null,
                primaryProductExpiry:
                    catalogExpiry ??
                    (tracking?.expiryDate
                        ? tracking.expiryDate.toISOString().slice(0, 10)
                        : null),
            }
        })
        return this.attachBarcodes(tracked)
    }

    /** Variant barcode, else the material's primary MM barcode, on each availability row. */
    private async attachBarcodes(
        rows: ProductAvailability[],
    ): Promise<ProductAvailability[]> {
        const variantIds = [
            ...new Set(rows.map((r) => r.variantId).filter((id): id is string => !!id)),
        ]
        const variants = variantIds.length
            ? await this.prisma.sdProductVariant.findMany({
                  where: { id: { in: variantIds } },
                  select: { id: true, barcode: true },
              })
            : []
        const variantBarcode = new Map(
            variants.map((v) => [v.id, v.barcode?.trim() || null]),
        )
        const missing = rows.filter(
            (r) => r.materialId && !(r.variantId && variantBarcode.get(r.variantId)),
        )
        const materialBarcode = await this.primaryMaterialBarcodes(
            missing.map((r) => r.materialId!),
        )
        return rows.map((row) => ({
            ...row,
            barcode:
                (row.variantId ? variantBarcode.get(row.variantId) : null) ||
                (row.materialId ? materialBarcode.get(row.materialId) : null) ||
                null,
        }))
    }

    /** Primary active MM barcode per material (company-specific or shared); first created wins. */
    async primaryMaterialBarcodes(
        materialIds: string[],
        companyId?: string,
    ): Promise<Map<string, string>> {
        const ids = [...new Set(materialIds.filter(Boolean))]
        const map = new Map<string, string>()
        if (!ids.length) return map
        const rows = await this.prisma.mmBarcode.findMany({
            where: {
                materialId: { in: ids },
                entityType: 'MATERIAL',
                status: 'ACTIVE',
                deletedAt: null,
                ...(companyId ? { OR: [{ companyId: null }, { companyId }] } : {}),
            },
            orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }],
            select: { materialId: true, barcodeValue: true },
        })
        for (const row of rows) {
            if (!map.has(row.materialId)) map.set(row.materialId, row.barcodeValue)
        }
        return map
    }

    private async availabilityForMaterial(args: {
        sku: string
        materialId: string | null
        companyId: string | null
        variantId: string
        hasVariants: boolean
        availability: CommercialAvailabilityService
        fallbackCompanyId: string | null
    }) {
        const scopedCompanyId = args.companyId ?? args.fallbackCompanyId
        const notMapped: ProductAvailability = {
            sku: args.sku,
            hasVariants: args.hasVariants,
            variantId: args.variantId,
            materialId: null,
            availableQuantity: 0,
            reservedQuantity: 0,
            physicalStock: 0,
            primaryBatchNumber: null,
            primaryLotNumber: null,
            primaryProductExpiry: null,
            state: 'NOT_MAPPED',
        }
        if (!args.materialId || !scopedCompanyId) return notMapped

        const ledger = await args.availability.getCompanyMaterialLedger(
            args.materialId,
            scopedCompanyId,
        )
        const numbers = this.availabilityFromLedger([ledger])
        const [enriched] = await this.attachPrimaryBatchTrackingAsync([
            {
                sku: args.sku,
                hasVariants: args.hasVariants,
                variantId: args.variantId,
                materialId: args.materialId,
                companyId: scopedCompanyId,
                ...numbers,
            },
        ])
        return enriched
    }

    async list(query: ListProductsQueryDto) {
        const search = query.search?.trim()
        /**
         * Company scope: a product belongs to a company through its ACTIVE
         * parent assignment (SIMPLE products) OR through the company of one
         * of its variants (VARIABLE products — the variant owns the material).
         */
        const and: Prisma.SdProductWhereInput[] = []
        if (query.companyId) {
            and.push({
                OR: [
                    {
                        materialAssignments: {
                            some: {
                                status: 'ACTIVE',
                                companyId: query.companyId,
                            },
                        },
                    },
                    {
                        variants: {
                            some: {
                                OR: [
                                    { companyId: query.companyId },
                                    { material: { companyId: query.companyId } },
                                ],
                            },
                        },
                    },
                ],
            })
        }
        if (search) {
            and.push({
                OR: [
                    { name: { contains: search, mode: 'insensitive' } },
                    { sku: { contains: search, mode: 'insensitive' } },
                    {
                        category: {
                            contains: search,
                            mode: 'insensitive',
                        },
                    },
                    {
                        materialAssignments: {
                            some: {
                                status: 'ACTIVE',
                                material: {
                                    brand: {
                                        contains: search,
                                        mode: 'insensitive',
                                    },
                                },
                            },
                        },
                    },
                    {
                        variants: {
                            some: {
                                material: {
                                    brand: {
                                        contains: search,
                                        mode: 'insensitive',
                                    },
                                },
                            },
                        },
                    },
                ],
            })
        }
        const where: Prisma.SdProductWhereInput = {
            ...(query.divisionId ? { divisionId: query.divisionId } : {}),
            ...(query.activeOnly === 'true'
                ? { isActive: true, status: 'ACTIVE' }
                : {}),
            ...(query.status ? { status: query.status } : {}),
            ...(query.sku ? { sku: query.sku } : {}),
            ...(and.length ? { AND: and } : {}),
        }
        const rows = await this.prisma.sdProduct.findMany({
            where,
            include: {
                ...WITH_MATERIAL_CATEGORY,
                _count: { select: { variants: true } },
            },
            orderBy: [
                { divisionId: 'asc' },
                { sortOrder: 'asc' },
                { name: 'asc' },
            ],
        })

        // TEMP DEBUG (POS "not in the catalog" troubleshooting): when a specific
        // SKU is queried, report whether it was returned and — if not — whether
        // the row exists but was hidden by the active-only flag or by the
        // division filter. Remove once the POS catalog issue is closed.
        if (query.sku) {
            const sku = query.sku.toUpperCase()
            const found = rows.some((row) => row.sku.toUpperCase() === sku)
            const candidates = await this.prisma.sdProduct.findMany({
                where: { sku: { equals: sku, mode: 'insensitive' } },
                select: { id: true, divisionId: true, isActive: true },
            })
            console.log('[sd/products][debug] SKU lookup', {
                sku,
                divisionId: query.divisionId ?? null,
                activeOnly: query.activeOnly ?? null,
                found,
                candidates: candidates.map((c) => ({
                    id: c.id,
                    divisionId: c.divisionId,
                    isActive: c.isActive,
                    hiddenByActiveFilter:
                        query.activeOnly === 'true' && !c.isActive,
                    hiddenByDivisionFilter: query.divisionId
                        ? c.divisionId !== query.divisionId
                        : false,
                })),
            })
        }
        return rows.map((row) => ({
            ...this.withMaterialCategory(row),
            variantCount: row._count?.variants ?? 0,
            // Storefront cards need the sellable variant names; internal
            // placeholders ("Default") and unpublished rows never ship.
            variants: [...row.variants]
                .filter(
                    (variant) =>
                        variant.isPublished &&
                        !variant.isHidden &&
                        !isGenericVariantName(variant.variantName),
                )
                .sort(
                    (a, b) =>
                        Number(b.isDefault) - Number(a.isDefault) ||
                        a.sortOrder - b.sortOrder,
                )
                .map((variant) => ({
                    id: variant.id,
                    name: variant.variantName,
                    sku: variant.sku,
                    price:
                        variant.price === null
                            ? null
                            : Number(variant.price),
                    imageUrl: variant.imageUrl,
                    isDefault: variant.isDefault,
                })),
        }))
    }

    async findOne(id: string) {
        let row = await this.prisma.sdProduct.findUnique({
            where: { id },
            include: WITH_MATERIAL_CATEGORY,
        })
        if (!row) {
            row = await this.prisma.sdProduct.findFirst({
                where: { sku: id },
                include: WITH_MATERIAL_CATEGORY,
            })
        }
        if (!row) throw new NotFoundException('Product not found')
        return this.withMaterialCategory(row)
    }

    /**
     * Material Master owns the category: stock items show the primary linked
     * material's MM category; the stored column is only a fallback/search copy.
     *
     * VARIABLE products have no parent-level assignment — their variants own
     * the materials, so the first linked variant provides category + company.
     */
    private withMaterialCategory({
        materialAssignments,
        variants,
        ...product
    }: ProductWithMaterialCategory) {
        const assignments = materialAssignments ?? []
        const variantRows = variants ?? []
        const primaryId = this.asObject(product.attributes)?.primaryMaterialId
        const primary =
            assignments.find((row) => row.materialId === primaryId) ??
            assignments[0]
        const primaryVariant = variantRows.find((row) => row.materialId)
        const category =
            primary?.material.materialCategory?.name ??
            primaryVariant?.material?.materialCategory?.name
        const categoryImageUrl =
            primary?.material.materialCategory?.imageUrl?.trim() ||
            primaryVariant?.material?.materialCategory?.imageUrl?.trim() ||
            null
        const companyOwner = primary?.company ?? primaryVariant?.company
        const company = companyOwner
            ? {
                  id: companyOwner.id,
                  name: companyOwner.name,
                  code: companyOwner.code,
                  logoUrl: companyOwner.logoUrl,
              }
            : null
        const rawCost =
            primary?.material.standardCost ??
            primaryVariant?.material?.standardCost ??
            null
        const standardCost =
            rawCost === null || rawCost === undefined
                ? null
                : Number(rawCost)
        const brands = [
            ...assignments.map((row) => row.material.brand),
            ...variantRows.map((row) => row.material?.brand),
        ]
            .map((value) => value?.trim())
            .filter((value): value is string => Boolean(value))
            .filter(
                (value, index, all) =>
                    all.findIndex(
                        (other) =>
                            other.toLowerCase() === value.toLowerCase(),
                    ) === index,
            )
        const brand =
            primary?.material.brand?.trim() ||
            primaryVariant?.material?.brand?.trim() ||
            brands[0] ||
            null
        const base = category
            ? { ...product, category, categoryImageUrl }
            : product
        return { ...base, company, standardCost, brand, brands }
    }

    /**
     * Brand is owned by the linked Material Master item. The catalog reads it
     * and, when the product form sends one, writes it back to those materials.
     */
    private async applyLinkedMaterialBrand(
        productId: string,
        brand: string | null | undefined,
        client: Prisma.TransactionClient | PrismaService = this.prisma,
    ) {
        if (brand === undefined) return
        const value = brand?.trim() ? brand.trim() : null
        const [assignments, variants] = await Promise.all([
            client.sdProductMaterialAssignment.findMany({
                where: { productId, status: 'ACTIVE' },
                select: { materialId: true },
            }),
            client.sdProductVariant.findMany({
                where: { productId, materialId: { not: null } },
                select: { materialId: true },
            }),
        ])
        const ids = [
            ...new Set(
                [...assignments, ...variants]
                    .map((row) => row.materialId)
                    .filter((id): id is string => Boolean(id)),
            ),
        ]
        if (!ids.length) return
        await client.mmMaterial.updateMany({
            where: { id: { in: ids } },
            data: { brand: value },
        })
    }

    private async materialCategoryName(materialId: string | undefined) {
        if (!materialId) return null
        const material = await this.prisma.mmMaterial.findUnique({
            where: { id: materialId },
            select: { materialCategory: { select: { name: true } } },
        })
        return material?.materialCategory?.name ?? null
    }

    async create(dto: CreateProductDto) {
        this.assertOriginalPrice(dto.price, dto.originalPrice)
        const productType = dto.productType ?? 'STOCK_ITEM'
        const status =
            dto.status ?? (dto.isActive === false ? 'INACTIVE' : 'ACTIVE')
        const sku =
            dto.autoGenerateSku || !dto.sku?.trim()
                ? await this.generateNextProductSku(dto.divisionId)
                : dto.sku.trim()
        const materialLinks = await this.resolveMaterialLinksForCreate(
            dto,
            productType,
        )
        const primaryMaterialId = materialLinks[0]?.materialId
        const category =
            (await this.materialCategoryName(primaryMaterialId)) ??
            (dto.category?.trim() || DEFAULT_PRODUCT_CATEGORY)
        this.assertVideos(dto.attributes)
        const attributes = this.mergeProductAttributes(
            dto.attributes,
            dto.imageGallery,
            {
                primaryMaterialId,
                materialLinkMode:
                    dto.materialLinkMode ??
                    (materialLinks.length > 1 ? 'multiple' : 'single'),
            },
        )

        try {
            return await this.prisma.$transaction(async (tx) => {
                const product = await tx.sdProduct.create({
                    data: {
                        divisionId: dto.divisionId,
                        sku,
                        name: dto.name,
                        description: dto.description ?? '',
                        price: new Decimal(dto.price),
                        originalPrice:
                            dto.originalPrice == null
                                ? null
                                : new Decimal(dto.originalPrice),
                        category,
                        imageUrl: dto.imageUrl ?? '',
                        badge: dto.badge ?? null,
                        isActive: status === 'ACTIVE',
                        status,
                        sortOrder: dto.sortOrder ?? 0,
                        productType,
                        ...(materialLinks[0]?.salesUomId
                            ? {
                                  salesUom: {
                                      connect: {
                                          id: materialLinks[0].salesUomId,
                                      },
                                  },
                              }
                            : dto.salesUomId
                              ? {
                                    salesUom: {
                                        connect: { id: dto.salesUomId },
                                    },
                                }
                              : {}),
                        attributes: this.toJson(attributes),
                        createdBy: dto.createdBy,
                        updatedBy: dto.createdBy,
                    },
                })

                for (const link of materialLinks) {
                    await tx.sdProductMaterialAssignment.create({
                        data: {
                            productId: product.id,
                            materialId: link.materialId,
                            companyId: link.companyId,
                            divisionId: dto.divisionId,
                            salesUomId: link.salesUomId,
                            materialUomId: link.materialUomId,
                            fulfillmentType: 'WAREHOUSE',
                            inventoryRelevant: true,
                            atpRelevant: true,
                            reservationRelevant: true,
                            status: 'ACTIVE',
                        },
                    })
                }

                if (dto.brand?.trim()) {
                    await this.applyLinkedMaterialBrand(
                        product.id,
                        dto.brand,
                        tx,
                    )
                }

                return product
            })
        } catch (error) {
            throw this.mapUniqueViolation(error, dto.divisionId, sku)
        }
    }

    async update(
        id: string,
        dto: UpdateProductDto,
        image?: Buffer | null,
        gallery: Buffer[] = [],
    ) {
        const current = await this.findOne(id)
        const { updatedBy: _updatedBy, ...changes } = dto
        if (
            !image &&
            gallery.length === 0 &&
            Object.values(changes).every((value) => value === undefined)
        ) {
            throw new BadRequestException('No changes supplied')
        }

        const galleryChange =
            dto.galleryImages !== undefined || gallery.length > 0
        if (!galleryChange) {
            return this.withUploadedImage(image, dto, () =>
                this.applyUpdate(current, dto),
            )
        }

        const currentImages = this.galleryOf(current.attributes)
        const kept = dto.galleryImages ?? currentImages
        const unknown = kept.find((url) => !currentImages.includes(url))
        if (unknown !== undefined) {
            throw new BadRequestException(`Unknown gallery image: ${unknown}`)
        }
        if (new Set(kept).size !== kept.length) {
            throw new BadRequestException('Gallery images must not repeat')
        }
        if (kept.length + gallery.length > PRODUCT_GALLERY_MAX) {
            throw new BadRequestException(
                `A product can have at most ${PRODUCT_GALLERY_MAX} gallery photos`,
            )
        }

        const added: string[] = []
        try {
            for (const buffer of gallery) added.push(saveProductImage(buffer))
        } catch (error) {
            added.forEach(deleteProductImageByUrl)
            throw new BadRequestException(
                error instanceof Error
                    ? error.message
                    : 'Invalid gallery image',
            )
        }

        const baseAttributes =
            dto.attributes !== undefined
                ? dto.attributes
                : this.asObject(current.attributes)
        dto.attributes = {
            ...(baseAttributes ?? {}),
            images: [...kept, ...added],
        }

        let updated: Awaited<ReturnType<ProductService['applyUpdate']>>
        try {
            updated = await this.withUploadedImage(image, dto, () =>
                this.applyUpdate(current, dto),
            )
        } catch (error) {
            added.forEach(deleteProductImageByUrl)
            throw error
        }
        currentImages
            .filter((url) => !kept.includes(url) && url !== updated.imageUrl)
            .forEach(deleteProductImageByUrl)
        return updated
    }

    private asObject(
        value: Prisma.JsonValue | null,
    ): Record<string, unknown> | null {
        return value !== null &&
            typeof value === 'object' &&
            !Array.isArray(value)
            ? (value as Record<string, unknown>)
            : null
    }

    /** Gallery photo URLs kept in `attributes.images`. */
    private galleryOf(attributes: Prisma.JsonValue | null): string[] {
        const images = this.asObject(attributes)?.images
        return Array.isArray(images)
            ? images.filter((url): url is string => typeof url === 'string')
            : []
    }

    private async applyUpdate(
        current: Awaited<ReturnType<ProductService['findOne']>>,
        dto: UpdateProductDto,
    ) {
        const { id } = current
        const { updatedBy } = dto
        this.assertOriginalPrice(
            dto.price ?? Number(current.price),
            dto.originalPrice === undefined
                ? current.originalPrice === null
                    ? null
                    : Number(current.originalPrice)
                : dto.originalPrice,
        )

        const data: Prisma.SdProductUpdateInput = { updatedBy }
        if (dto.name !== undefined) data.name = dto.name
        if (dto.description !== undefined) data.description = dto.description
        if (dto.price !== undefined) data.price = new Decimal(dto.price)
        if (dto.originalPrice !== undefined) {
            data.originalPrice =
                dto.originalPrice === null
                    ? null
                    : new Decimal(dto.originalPrice)
        }
        if ((dto.productType ?? current.productType) === 'STOCK_ITEM') {
            data.category = current.category
        } else if (dto.category !== undefined) {
            data.category = dto.category
        }
        if (dto.imageUrl !== undefined) data.imageUrl = dto.imageUrl
        if (dto.badge !== undefined) data.badge = dto.badge
        if (dto.isActive !== undefined) data.isActive = dto.isActive
        if (dto.productType !== undefined) data.productType = dto.productType
        // One lifecycle flag pair: status is authoritative, isActive mirrors it.
        if (dto.status !== undefined) {
            data.status = dto.status
            data.isActive = dto.status === 'ACTIVE'
        } else if (dto.isActive !== undefined) {
            data.status = dto.isActive ? 'ACTIVE' : 'INACTIVE'
        }
        if (dto.salesUomId !== undefined) {
            data.salesUom = dto.salesUomId
                ? { connect: { id: dto.salesUomId } }
                : { disconnect: true }
        }
        if (dto.sortOrder !== undefined) data.sortOrder = dto.sortOrder
        if (dto.attributes !== undefined || dto.imageGallery !== undefined) {
            this.assertVideos(dto.attributes)
            const baseAttrs =
                dto.attributes ??
                (current.attributes && typeof current.attributes === 'object'
                    ? (current.attributes as Record<string, unknown>)
                    : {})
            data.attributes = this.toJson(
                this.mergeProductAttributes(baseAttrs, dto.imageGallery),
            )
        }

        await this.prisma.sdProduct.update({ where: { id }, data })
        await this.applyLinkedMaterialBrand(id, dto.brand)
        const updated = await this.findOne(id)
        if (updated.imageUrl !== current.imageUrl) {
            deleteProductImageByUrl(current.imageUrl)
        }
        const keptVideos = this.videosOf(updated.attributes)
        this.videosOf(current.attributes)
            .filter((url) => !keptVideos.includes(url))
            .forEach(deleteProductImageByUrl)
        return updated
    }

    private videosOf(attributes: Prisma.JsonValue | null): string[] {
        const videos = this.asObject(attributes)?.videos
        return Array.isArray(videos) ? videos.filter(isProductVideoUrl) : []
    }

    /** `attributes.videos` may only list files uploaded through `uploadVideo`. */
    private assertVideos(
        attributes: Record<string, unknown> | null | undefined,
    ) {
        const videos = attributes?.videos
        if (videos === undefined) return
        if (!Array.isArray(videos) || !videos.every(isProductVideoUrl)) {
            throw new BadRequestException(
                'attributes.videos must list uploaded product videos',
            )
        }
        if (new Set(videos).size !== videos.length) {
            throw new BadRequestException('Product videos must not repeat')
        }
        if (videos.length > PRODUCT_VIDEO_MAX) {
            throw new BadRequestException(
                `A product can have at most ${PRODUCT_VIDEO_MAX} videos`,
            )
        }
    }

    /**
     * Saves `image` (if any) to public/uploads/products, sets `dto.imageUrl` to its
     * public URL, then runs the write; the new file is removed if the write fails.
     */
    private async withUploadedImage<T>(
        image: Buffer | null | undefined,
        dto: { imageUrl?: string },
        write: () => Promise<T>,
    ): Promise<T> {
        if (!image) return write()
        let imageUrl: string
        try {
            imageUrl = saveProductImage(image)
        } catch (error) {
            throw new BadRequestException(
                error instanceof Error ? error.message : 'Invalid image',
            )
        }
        dto.imageUrl = imageUrl
        try {
            return await write()
        } catch (error) {
            deleteProductImageByUrl(imageUrl)
            throw error
        }
    }

    /**
     * Authoritative selling prices for a division, keyed by SKU. Only active
     * products are sellable.
     */
    async activePriceMap(divisionId: string, skus: string[]) {
        const rows = await this.prisma.sdProduct.findMany({
            where: {
                divisionId,
                isActive: true,
                status: 'ACTIVE',
                sku: { in: skus },
            },
            select: { sku: true, price: true },
        })
        return new Map(rows.map((row) => [row.sku, new Decimal(row.price)]))
    }

    /** Hard delete; past orders keep their own SKU/description/price snapshot. */
    async remove(id: string) {
        const current = await this.findOne(id)
        const references = await this.productUsageReferences(id, current)
        if (references.length > 0) {
            throw new ConflictException({
                message: PRODUCT_IN_USE_MESSAGE,
                references,
            })
        }
        await this.prisma.sdProduct.delete({ where: { id } })
        deleteProductImageByUrl(current.imageUrl)
        this.galleryOf(current.attributes).forEach(deleteProductImageByUrl)
        this.videosOf(current.attributes).forEach(deleteProductImageByUrl)
        return { id, deleted: true }
    }

    /**
     * Lifecycle transition (Deactivate / Archive / Reactivate). INACTIVE and
     * ARCHIVED also clear `isActive`, so storefront, POS, ATP and order search
     * — all filtered on `isActive` — hide the product in one place, while the
     * admin catalog keeps it (with its history) until it is deleted.
     */
    async setStatus(id: string, status: string, updatedBy?: string) {
        if (!(PRODUCT_STATUSES as readonly string[]).includes(status)) {
            throw new BadRequestException(
                `status must be one of ${PRODUCT_STATUSES.join(', ')}`,
            )
        }
        const current = await this.findOne(id)
        if (current.status === status) return current
        await this.prisma.sdProduct.update({
            where: { id },
            data: {
                status,
                isActive: status === 'ACTIVE',
                updatedBy: updatedBy ?? current.updatedBy ?? null,
            },
        })
        return this.findOne(id)
    }

    /**
     * Operational records that still reference this product. A hard delete
     * would leave them pointing at a product row that no longer exists, so the
     * caller must archive/deactivate instead. Sales order lines, cart items,
     * picking, packing, packages, shipments, invoices, returns, reservations,
     * and inventory activity on a linked MM material all count. A merely
     * configured variant/material assignment does not block deletion until it
     * has operational history.
     */
    private async productUsageReferences(
        productId: string,
        product: { sku: string; divisionId: string },
    ): Promise<string[]> {
        const [variants, assignments] = await Promise.all([
            this.prisma.sdProductVariant.findMany({
                where: { productId },
                select: { id: true, materialId: true },
            }),
            this.prisma.sdProductMaterialAssignment.findMany({
                where: { productId },
                select: { materialId: true },
            }),
        ])
        const variantIds = variants.map((variant) => variant.id)
        const materialIds = [
            ...new Set(
                [
                    ...assignments.map((assignment) => assignment.materialId),
                    ...variants
                        .map((variant) => variant.materialId)
                        .filter((id): id is string => Boolean(id)),
                ].filter(Boolean),
            ),
        ]
        const orderLines = await this.prisma.sdSalesOrderLine.findMany({
            where: {
                OR: [
                    { productId },
                    ...(variantIds.length
                        ? [{ variantId: { in: variantIds } }]
                        : []),
                ],
            },
            select: { id: true, salesOrderId: true, reservationHeaderId: true },
        })
        const orderLineIds = orderLines.map((line) => line.id)
        const orderIds = [
            ...new Set(orderLines.map((line) => line.salesOrderId)),
        ]
        const counts = await Promise.all([
            Promise.resolve(orderLines.length),
            this.prisma.sdFulfillmentLine.count({
                where: {
                    OR: [
                        { productId },
                        ...(orderLineIds.length
                            ? [{ salesOrderLineId: { in: orderLineIds } }]
                            : []),
                    ],
                },
            }),
            orderIds.length
                ? this.prisma.sdShipment.count({
                      where: { salesOrderId: { in: orderIds } },
                  })
                : Promise.resolve(0),
            orderIds.length
                ? this.prisma.wmPackingSession.count({
                      where: { salesOrderId: { in: orderIds } },
                  })
                : Promise.resolve(0),
            orderIds.length || materialIds.length
                ? this.prisma.wmPackage.count({
                      where: {
                          OR: [
                              ...(orderIds.length
                                  ? [{ salesOrderId: { in: orderIds } }]
                                  : []),
                              ...(materialIds.length
                                  ? [
                                        {
                                            items: {
                                                some: {
                                                    materialId: {
                                                        in: materialIds,
                                                    },
                                                },
                                            },
                                        },
                                    ]
                                  : []),
                          ],
                      },
                  })
                : Promise.resolve(0),
            orderLineIds.length || materialIds.length
                ? this.prisma.wmPickingTask.count({
                      where: {
                          OR: [
                              ...(orderLineIds.length
                                  ? [
                                        {
                                            salesOrderLineId: {
                                                in: orderLineIds,
                                            },
                                        },
                                    ]
                                  : []),
                              ...(materialIds.length
                                  ? [{ materialId: { in: materialIds } }]
                                  : []),
                          ],
                      },
                  })
                : Promise.resolve(0),
            orderLineIds.length
                ? this.prisma.sdSalesInvoiceLine.count({
                      where: { salesOrderLineId: { in: orderLineIds } },
                  })
                : Promise.resolve(0),
            orderLineIds.length
                ? this.prisma.sdSalesReturnLine.count({
                      where: { salesOrderLineId: { in: orderLineIds } },
                  })
                : Promise.resolve(0),
            orderLineIds.length
                ? this.prisma.sdReturnRequestLine.count({
                      where: { salesOrderLineId: { in: orderLineIds } },
                  })
                : Promise.resolve(0),
            materialIds.length
                ? this.prisma.mmInventoryReservationHeader.count({
                      where: {
                          lines: {
                              some: { materialId: { in: materialIds } },
                          },
                      },
                  })
                : Promise.resolve(0),
            materialIds.length
                ? this.prisma.mmInventoryReservation.count({
                      where: { materialId: { in: materialIds } },
                  })
                : Promise.resolve(0),
            materialIds.length
                ? this.prisma.mmInventoryTransaction.count({
                      where: { materialId: { in: materialIds } },
                  })
                : Promise.resolve(0),
            this.prisma.retailCartItem.count({
                where: { sku: product.sku },
            }),
        ])

        const labels = [
            'sales order lines',
            'fulfillment lines',
            'shipments',
            'packing sessions',
            'packages',
            'picking task lines',
            'sales invoice lines',
            'sales return lines',
            'return request lines',
            'inventory reservations',
            'legacy inventory reservations',
            'inventory transactions',
            'active cart items',
        ]
        return labels.filter((_, index) => counts[index] > 0)
    }

    /** Stores an uploaded product video and returns the URL to list in `attributes.videos`. */
    uploadVideo(buffer: Buffer | null) {
        if (!buffer?.length) throw new BadRequestException('No video uploaded')
        if (buffer.length > PRODUCT_VIDEO_MAX_BYTES) {
            throw new BadRequestException('Video exceeds the 50 MB limit')
        }
        try {
            return { videoUrl: saveProductVideo(buffer) }
        } catch (error) {
            throw new BadRequestException(
                error instanceof Error ? error.message : 'Invalid video',
            )
        }
    }

    /** Stores an uploaded product photo and returns the `imageUrl` to save on the product. */
    uploadImage(buffer: Buffer | null) {
        if (!buffer?.length) throw new BadRequestException('No image uploaded')
        if (buffer.length > PRODUCT_IMAGE_MAX_BYTES) {
            throw new BadRequestException('Image exceeds the 5 MB limit')
        }
        try {
            return { imageUrl: saveProductImage(buffer) }
        } catch (error) {
            throw new BadRequestException(
                error instanceof Error ? error.message : 'Invalid image',
            )
        }
    }

    private async resolveMaterialLinksForCreate(
        dto: CreateProductDto,
        productType: string,
    ): Promise<
        Array<{
            materialId: string
            companyId: string
            salesUomId: string
            materialUomId: string
        }>
    > {
        const needsMaterial = productType === 'STOCK_ITEM'
        const rawIds = [
            ...(dto.materialIds ?? []),
            ...(dto.materialId?.trim() ? [dto.materialId.trim()] : []),
        ]
        const materialIds = [
            ...new Set(rawIds.map((id) => id.trim()).filter(Boolean)),
        ]

        if (!needsMaterial) {
            if (materialIds.length || dto.companyId?.trim()) {
                throw new BadRequestException(
                    'materialId and companyId apply only to STOCK_ITEM products',
                )
            }
            return []
        }

        if (!materialIds.length || !dto.companyId?.trim()) {
            throw new BadRequestException(
                'Stock products must link at least one MM material (materialIds and companyId)',
            )
        }

        if (dto.materialLinkMode === 'single' && materialIds.length > 1) {
            throw new BadRequestException(
                'Single-material mode allows only one MM material',
            )
        }

        await this.prisma.company.findUniqueOrThrow({
            where: { id: dto.companyId.trim() },
        })

        const links: Array<{
            materialId: string
            companyId: string
            salesUomId: string
            materialUomId: string
        }> = []

        for (const materialId of materialIds) {
            const material = await this.prisma.mmMaterial.findUnique({
                where: { id: materialId },
                select: {
                    id: true,
                    materialCode: true,
                    status: true,
                    baseUomId: true,
                    salesUomId: true,
                    taxClassification: true,
                    taxCodeId: true,
                    priceTaxTreatment: true,
                    taxStatus: true,
                    taxEffectiveFrom: true,
                    taxEffectiveTo: true,
                    taxDescription: true,
                    taxCode: { include: { taxRates: true } },
                },
            })
            if (!material) {
                throw new BadRequestException(
                    `MM material not found: ${materialId}`,
                )
            }
            if (material.status !== 'ACTIVE') {
                throw new BadRequestException(
                    'Only ACTIVE MM materials can be linked to SD products',
                )
            }
            if (!dto.allowIncompleteTaxSetup) {
                const tax = buildMaterialTaxProjection(material as any)
                if (!tax.readyForSale) {
                    throw new BadRequestException(
                        `MM material ${material.materialCode} has no sale-ready tax configuration (${tax.effectiveStatus}). ` +
                            'Configure Tax Information in Material Master, or submit with allowIncompleteTaxSetup for an explicit incomplete-setup product.',
                    )
                }
            }
            const salesUomId =
                links.length === 0
                    ? (dto.salesUomId ??
                      material.salesUomId ??
                      material.baseUomId)
                    : (material.salesUomId ?? material.baseUomId)
            links.push({
                materialId: material.id,
                companyId: dto.companyId.trim(),
                salesUomId,
                materialUomId: material.baseUomId,
            })
        }

        return links
    }

    private assertOriginalPrice(price: number, originalPrice?: number | null) {
        if (originalPrice != null && originalPrice <= price) {
            throw new BadRequestException(
                'originalPrice must be higher than price (leave it empty when there is no discount)',
            )
        }
    }

    private async generateNextProductSku(divisionId: string): Promise<string> {
        const prefix = DIVISION_SKU_PREFIX[divisionId] ?? 'PRD'
        const pattern = `${prefix}-PRD-`
        const rows = await this.prisma.sdProduct.findMany({
            where: { divisionId, sku: { startsWith: pattern } },
            select: { sku: true },
        })
        let max = 0
        for (const row of rows) {
            const tail = row.sku.slice(pattern.length)
            const n = parseInt(tail, 10)
            if (!Number.isNaN(n) && n > max) max = n
        }
        return `${pattern}${String(max + 1).padStart(6, '0')}`
    }

    private mergeProductAttributes(
        attributes: Record<string, unknown> | null | undefined,
        imageGallery?: string[],
        mmMeta?: {
            primaryMaterialId?: string
            materialLinkMode?: 'single' | 'multiple'
        },
    ): Record<string, unknown> | null | undefined {
        if (imageGallery === undefined && !mmMeta)
            return attributes ?? undefined
        const next = { ...(attributes ?? {}) }
        if (imageGallery !== undefined) {
            const cleaned = imageGallery
                .map((url) => url.trim())
                .filter((url) => url.length > 0)
            if (cleaned.length) next.gallery = cleaned
            else delete next.gallery
        }
        if (mmMeta?.primaryMaterialId) {
            next.primaryMaterialId = mmMeta.primaryMaterialId
        }
        if (mmMeta?.materialLinkMode) {
            next.materialLinkMode = mmMeta.materialLinkMode
        }
        return next
    }

    /**
     * Public storefront projection of MM company logos. Only brand identity is
     * exposed; no address, TIN or internal ids leave the ERP.
     */
    async listStorefrontBrands() {
        const companies = await this.prisma.company.findMany({
            where: { logoUrl: { not: null } },
            select: { code: true, name: true, logoUrl: true },
            orderBy: { code: 'asc' },
        })
        const brands = [
            { divisionId: 'DIV_RETAIL', match: /AWIC/i },
            { divisionId: 'DIV_LPG', match: /LPG/i },
            { divisionId: 'DIV_APPLIANCES', match: /MCONPINCO/i },
        ]
        return brands.flatMap(({ divisionId, match }) => {
            const company = companies.find(
                (row) => match.test(row.code) || match.test(row.name),
            )
            return company?.logoUrl
                ? [
                      {
                          divisionId,
                          companyName: company.name,
                          logoUrl: company.logoUrl,
                      },
                  ]
                : []
        })
    }

    private toJson(value: Record<string, unknown> | null | undefined) {
        if (value === undefined) return undefined
        return value === null ? Prisma.DbNull : (value as Prisma.InputJsonValue)
    }

    private mapUniqueViolation(
        error: unknown,
        divisionId: string,
        sku: string,
    ) {
        if (
            error instanceof Prisma.PrismaClientKnownRequestError &&
            error.code === 'P2002'
        ) {
            return new ConflictException(
                `SKU ${sku} already exists in ${divisionId}`,
            )
        }
        return error
    }
}
