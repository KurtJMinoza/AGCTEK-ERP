import ErpAxiosBase from '@/services/axios/ErpAxiosBase'
import { toApiError as toError } from './apiError'
import type { OptionsVariantsDraft } from './productOptionVariantsService'

export type ProductAttributes = Record<string, unknown>

/** MM company from the primary active product ↔ material assignment. */
export type SdProductCompany = {
    id: string
    name: string
    code: string
    logoUrl: string | null
}

export type SdProductRecord = {
    id: string
    divisionId: string
    /** Linked MM company (stock items); null when not mapped to material. */
    company?: SdProductCompany | null
    sku: string
    name: string
    description: string
    price: number
    originalPrice: number | null
    /** MM material standard cost from the primary product ↔ material link. */
    standardCost?: number | null
    category: string
    /** Brand of the primary linked MM material; null when none is set. */
    brand?: string | null
    /** Distinct brands across linked materials (variant products can differ). */
    brands?: string[]
    /** Category image from the linked MM material category (storefront). */
    categoryImageUrl?: string | null
    imageUrl: string
    badge: string | null
    isActive: boolean
    /** ACTIVE | INACTIVE | ARCHIVED. Only ACTIVE products are sellable. */
    status: ProductLifecycleStatus
    /** STOCK_ITEM | NON_STOCK_ITEM | SERVICE — server-owned item nature. */
    productType?: SdProductType
    /** SIMPLE = one hidden variant; VARIABLE = customer-selectable options. */
    productConfig?: 'SIMPLE' | 'VARIABLE'
    sortOrder: number
    /** Division-specific storefront content (features, specs, reviews, …). */
    attributes: ProductAttributes | null
    /** Number of child variants (0 when the product has no variants yet). */
    variantCount?: number
    /** Sellable variants shown on the storefront card (names only, no placeholders). */
    variants?: StorefrontProductVariant[]
    createdAt: string
    updatedAt: string
}

export type StorefrontProductVariant = {
    id: string
    name: string
    sku: string
    price: number | null
    imageUrl: string
    isDefault: boolean
}

export type ProductLifecycleStatus = 'ACTIVE' | 'INACTIVE' | 'ARCHIVED'

export type ProductListParams = {
    divisionId?: string
    companyId?: string
    activeOnly?: boolean
    status?: ProductLifecycleStatus
    sku?: string
    search?: string
}

export type SdProductType = 'STOCK_ITEM' | 'NON_STOCK_ITEM' | 'SERVICE'

export type ProductInput = {
    divisionId: string
    sku: string
    name: string
    description?: string
    price: number
    originalPrice?: number | null
    /** Stock items take the linked MM material's category server-side. */
    category?: string
    /** Written to the linked MM material. Blank clears the material brand. */
    brand?: string | null
    imageUrl?: string
    badge?: string | null
    isActive?: boolean
    status?: ProductLifecycleStatus
    sortOrder?: number
    attributes?: ProductAttributes | null
    productType?: SdProductType
    /** SIMPLE = one hidden variant; VARIABLE = customer-selectable options. */
    productConfig?: 'SIMPLE' | 'VARIABLE'
    /** Required for STOCK_ITEM — explicit SD ↔ MM link at creation. */
    materialIds?: string[]
    materialLinkMode?: 'single' | 'multiple'
    companyId?: string
    autoGenerateSku?: boolean
    imageGallery?: string[]
    /** Existing gallery photos to keep, in order; new ones are uploaded as files. */
    galleryImages?: string[]
    /** Options + variants draft; saved via the product options endpoint after the product row exists. */
    optionsVariants?: OptionsVariantsDraft | null
    /**
     * The existing Material Master item this product links. The Product
     * Catalog never creates a material.
     */
    materialId?: string
    /**
     * Explicit incomplete-setup workflow: allow linking a material without a
     * sale-ready tax configuration. Without it the API rejects the product.
     */
    allowIncompleteTaxSetup?: boolean
    /** SD catalog override (YYYY-MM-DD) for the default / simple variant. */
    catalogExpiryDate?: string | null
}

/** Stock ownership for the product (variants link existing materials). */
export type ProductMaterialDefaults = {
    companyId: string
    /** Optional: only used to label the product category when sent. */
    materialCategoryId?: string
}

/** Matches the server's PRODUCT_GALLERY_MAX. */
export const PRODUCT_GALLERY_MAX = 8

/** Extra storefront photos kept in `attributes.images`. */
export const productGallery = (record: Pick<SdProductRecord, 'attributes'>) =>
    productAttribute<unknown[]>(record, 'images', []).filter(
        (url): url is string => typeof url === 'string' && url.trim() !== '',
    )

const stringList = (value: unknown) =>
    Array.isArray(value)
        ? value.filter(
              (u): u is string => typeof u === 'string' && u.trim().length > 0,
          )
        : []

/**
 * Cover first, then every extra photo — `attributes.images` plus the
 * `attributes.gallery` list the Product Catalog form saves — without duplicates.
 */
export function productImageGallery(
    record: Pick<SdProductRecord, 'imageUrl' | 'attributes'>,
): string[] {
    const cover = record.imageUrl?.trim() ?? ''
    return [
        ...new Set([
            ...(cover ? [cover] : []),
            ...productGallery(record),
            ...stringList(record.attributes?.gallery),
        ]),
    ]
}

/** Matches the server's PRODUCT_VIDEO_MAX. */
export const PRODUCT_VIDEO_MAX = 4

/** Product videos kept in `attributes.videos`. */
export const productVideos = (record: Pick<SdProductRecord, 'attributes'>) =>
    stringList(record.attributes?.videos)

/** Reads one storefront attribute, falling back when absent. */
export function productAttribute<T>(
    record: Pick<SdProductRecord, 'attributes'>,
    key: string,
    fallback: T,
): T {
    const value = record.attributes?.[key]
    return value === undefined || value === null ? fallback : (value as T)
}

type ApiProduct = Omit<
    SdProductRecord,
    'price' | 'originalPrice' | 'standardCost'
> & {
    price: string | number
    originalPrice: string | number | null
    standardCost?: string | number | null
}

const fromApi = (p: ApiProduct): SdProductRecord => ({
    ...p,
    price: Number(p.price),
    originalPrice: p.originalPrice === null ? null : Number(p.originalPrice),
    standardCost:
        p.standardCost === null || p.standardCost === undefined
            ? null
            : Number(p.standardCost),
    variants: p.variants?.map((variant) => ({
        ...variant,
        price: variant.price == null ? null : Number(variant.price),
    })),
})

export async function listProducts(
    params: ProductListParams = {},
): Promise<SdProductRecord[]> {
    try {
        const { data } = await ErpAxiosBase.get<ApiProduct[]>('/sd/products', {
            params: {
                divisionId: params.divisionId || undefined,
                companyId: params.companyId || undefined,
                activeOnly: params.activeOnly ? 'true' : undefined,
                status: params.status,
                sku: params.sku || undefined,
                search: params.search?.trim() || undefined,
            },
        })
        return data.map(fromApi)
    } catch (error) {
        throw toError(error, 'Unable to load products')
    }
}

export type StorefrontAvailability = {
    sku: string
    /** Commercial ATP (Product Catalog "Stock available"). */
    availableQuantity: number
    reservedQuantity: number
    /** Company on-hand across warehouses (MM ledger). */
    physicalStock: number
    /** Company available across warehouses (MM ledger). */
    ledgerAvailable?: number
    /** Live MM ledger fields. */
    hasVariants?: boolean
    variantId?: string | null
    materialId?: string | null
    primaryBatchNumber?: string | null
    primaryLotNumber?: string | null
    /** Variant barcode, else the material's primary MM barcode. */
    barcode?: string | null
    state?:
        | 'IN_STOCK'
        | 'LOW_STOCK'
        | 'OUT_OF_STOCK'
        | 'NOT_MAPPED'
        | 'NON_INVENTORY'
}

/** Storefront stock for one product, computed server-side by SD ↔ MM ATP. */
export async function fetchStorefrontAvailability(
    divisionId: string,
    sku: string,
    variantId?: string,
): Promise<StorefrontAvailability> {
    const empty: StorefrontAvailability = {
        sku,
        availableQuantity: 0,
        reservedQuantity: 0,
        physicalStock: 0,
        ledgerAvailable: 0,
        state: 'OUT_OF_STOCK',
    }
    try {
        const { data } = await ErpAxiosBase.get<StorefrontAvailability>(
            '/sd/products/storefront/availability',
            {
                params: {
                    divisionId,
                    sku,
                    variantId: variantId?.trim() || undefined,
                },
            },
        )
        return {
            ...empty,
            ...data,
            ledgerAvailable:
                data.ledgerAvailable ?? data.availableQuantity ?? 0,
        }
    } catch (error: unknown) {
        const payload =
            typeof error === 'object' &&
            error !== null &&
            'response' in error &&
            typeof (error as { response?: { data?: StorefrontAvailability } })
                .response?.data === 'object'
                ? (error as { response: { data: StorefrontAvailability } })
                      .response.data
                : null
        if (payload?.sku) return { ...empty, ...payload }
        throw toError(error, 'Unable to load stock')
    }
}

/**
 * Live ATP for MANY products in one call — the POS terminal polls its whole
 * cart here instead of one request per line. The backend answers in the same
 * order as the requested items.
 */
export async function fetchStorefrontAvailabilityBatch(
    divisionId: string,
    items: Array<{ sku: string; variantId?: string | null }>,
): Promise<StorefrontAvailability[]> {
    if (!items.length) return []
    try {
        const { data } = await ErpAxiosBase.post<StorefrontAvailability[]>(
            '/sd/products/availability/batch',
            {
                divisionId,
                items: items.map((item) => ({
                    sku: item.sku,
                    variantId: item.variantId ?? undefined,
                })),
            },
        )
        return data ?? []
    } catch (error) {
        throw toError(error, 'Unable to load stock')
    }
}

export async function suggestProductSku(divisionId: string): Promise<string> {    try {
        const { data } = await ErpAxiosBase.get<{ sku: string }>(
            '/sd/products/suggested-sku',
            { params: { divisionId } },
        )
        return data.sku
    } catch (error) {
        throw toError(error, 'Unable to suggest SKU')
    }
}

/**
 * Multipart body: `data` carries the text fields as JSON, `image` the optional
 * main photo and `gallery` any new gallery photos. The server stores the files
 * and sets `imageUrl` / `attributes.images` itself.
 */
const toProductFormData = (
    input: Partial<ProductInput>,
    image?: File | null,
    gallery: File[] = [],
): FormData => {
    const formData = new FormData()
    formData.append('data', JSON.stringify(input))
    if (image) formData.append('image', image)
    for (const file of gallery) formData.append('gallery', file)
    return formData
}

export async function createProduct(
    input: ProductInput,
): Promise<SdProductRecord> {
    const {
        materialId,
        materialIds,
        materialLinkMode,
        companyId,
        productType,
        autoGenerateSku,
        imageGallery,
        galleryImages: _galleryImages,
        ...rest
    } = input
    const body: Record<string, unknown> = {
        ...rest,
        productType,
        autoGenerateSku,
        imageGallery,
        materialLinkMode,
    }
    if (productType === 'STOCK_ITEM' && companyId?.trim()) {
        body.companyId = companyId.trim()
        const ids =
            materialIds?.filter(Boolean) ??
            (materialId?.trim() ? [materialId.trim()] : [])
        if (ids.length) body.materialIds = ids
    }
    if (autoGenerateSku) {
        delete body.sku
    }
    try {
        const { data } = await ErpAxiosBase.post<ApiProduct>(
            '/sd/products',
            body as ProductInput,
        )
        return fromApi(data)
    } catch (error) {
        throw toError(error, 'Unable to create product')
    }
}

/**
 * Unified product-family creation: parent product + options + variants +
 * auto-created MM materials — all in one atomic transaction.
 */
export async function createProductFamily(
    input: CreateProductFamilyInput,
): Promise<SdProductRecord> {
    try {
        const { data } = await ErpAxiosBase.post<ApiProduct>(
            '/sd/products/family',
            input,
        )
        return fromApi(data)
    } catch (error) {
        throw toError(error, 'Unable to create product family')
    }
}

/** Input for the unified product-family creation endpoint. */
export type CreateProductFamilyInput = {
    divisionId: string
    name: string
    description?: string
    brand?: string
    category?: string
    price: number
    originalPrice?: number
    imageUrl?: string
    badge?: string
    productConfig: 'SIMPLE' | 'VARIABLE'
    salesUomId?: string
    sku?: string
    idempotencyKey?: string
    materialDefaults: {
        companyId: string
        /** Optional: only used to label the product category when sent. */
        materialCategoryId?: string
    }
    /** SIMPLE products: the existing material the hidden default links to. */
    existingMaterialId?: string
    catalogExpiryDate?: string
    options?: Array<{
        name: string
        displayStyle?: string
        isRequired?: boolean
        sortOrder?: number
        values: Array<{
            value: string
            swatchColor?: string
            imageUrl?: string
            sortOrder?: number
        }>
    }>
    variants?: Array<{
        enabled: boolean
        sku?: string
        barcode?: string
        price?: number
        compareAtPrice?: number
        imageUrl?: string
        weight?: number
        optionValues: string[]
        materialOverrides?: Record<string, unknown>
        existingMaterialId?: string
        catalogExpiryDate?: string
    }>
}

/** Per-product variant count and the availability across its variants. */
export type CatalogVariantsSummary = {
    productId: string
    sku: string
    name: string
    productConfig: string
    variantCount: number
    onHandQty: number
    reservedQty: number
    availableQty: number
    displayExpiryDate: string | null
}

/**
 * Variant count and combined availability per product — the Product Catalog
 * list shows one parent product with "N Variants" and the availability summed
 * across its variants. Stock is read from Materials Management.
 */
export async function fetchCatalogVariantsSummary(params?: {
    divisionId?: string
    companyId?: string
}): Promise<CatalogVariantsSummary[]> {
    try {
        const { data } = await ErpAxiosBase.get<CatalogVariantsSummary[]>(
            '/sd/products/variants-summary',
            {
                params: {
                    divisionId: params?.divisionId || undefined,
                    companyId: params?.companyId || undefined,
                },
            },
        )
        return data ?? []
    } catch (error) {
        throw toError(error, 'Unable to load the variant summary')
    }
}

/** A Material Master item that may back a Product Catalog variant. */
export type LinkableMaterial = {
    id: string
    materialCode: string
    materialName: string
    /** Stock Keeping Unit — read from Materials Management, never generated. */
    sku: string | null
    barcode: string | null
    status: string
    sellable: boolean
    companyId: string | null
    companyName: string | null
    uomCode: string | null
    uomName: string | null
    warehouseId: string | null
    warehouseName: string | null
    /** Live stock, read from the MM ledger. */
    onHandQty: number
    reservedQty: number
    availableQty: number
}

/**
 * Materials that may back a variant: same company, active, sellable, with a
 * Stock Keeping Unit and not linked to another active variant.
 */
export async function fetchLinkableMaterials(params?: {
    productId?: string
    companyId?: string
    search?: string
}): Promise<LinkableMaterial[]> {
    try {
        const { data } = await ErpAxiosBase.get<LinkableMaterial[]>(
            '/sd/products/linkable-materials',
            {
                params: {
                    productId: params?.productId || undefined,
                    companyId: params?.companyId || undefined,
                    search: params?.search || undefined,
                },
            },
        )
        return data ?? []
    } catch (error) {
        throw toError(error, 'Unable to load Materials Management items')
    }
}

/**
 * Add ONE child variant to an existing product.
 *
 * The variant links an existing Material Master item — the request carries no
 * material payload, no opening stock and no material SKU.
 */
export async function addVariantToProduct(
    productId: string,
    input: {
        materialId: string
        optionValues: string[]
        variantName?: string
        price?: number | null
        barcode?: string | null
        weight?: number | null
        imageUrl?: string
        isDefault?: boolean
        isPublished?: boolean
        idempotencyKey?: string
    },
): Promise<SdProductRecord> {
    try {
        const { data } = await ErpAxiosBase.post<ApiProduct>(
            `/sd/products/${encodeURIComponent(productId)}/variants`,
            input,
        )
        return fromApi(data)
    } catch (error) {
        throw toError(error, 'Variant was not added')
    }
}

/** Edit a child variant (option values, name, price, image, material link). */
export async function updateProductVariant(
    productId: string,
    variantId: string,
    input: {
        materialId?: string
        optionValues?: string[]
        variantName?: string
        price?: number | null
        barcode?: string | null
        weight?: number | null
        imageUrl?: string
        isActive?: boolean
        isPublished?: boolean
        isDefault?: boolean
        catalogExpiryDate?: string | null
    },
): Promise<SdProductRecord> {
    try {
        const { data } = await ErpAxiosBase.patch<ApiProduct>(
            `/sd/products/${encodeURIComponent(productId)}/variants/${encodeURIComponent(variantId)}`,
            input,
        )
        return fromApi(data)
    } catch (error) {
        throw toError(error, 'Variant was not updated')
    }
}

/** Add new variant combinations to an existing variable product. */
export async function addVariantsToProduct(
    productId: string,
    input: {
        newOptionValues: { optionName: string; values: string[] }[]
        newVariants: Array<{
            enabled: boolean
            sku?: string
            barcode?: string
            price?: number
            compareAtPrice?: number
            imageUrl?: string
            weight?: number
            optionValues: string[]
            existingMaterialId?: string
        }>
    },
): Promise<SdProductRecord> {
    try {
        const { data } = await ErpAxiosBase.post<ApiProduct>(
            `/sd/products/${encodeURIComponent(productId)}/variants`,
            input,
        )
        return fromApi(data)
    } catch (error) {
        throw toError(error, 'Unable to add variants')
    }
}

export async function updateProduct(
    id: string,
    input: Partial<ProductInput>,
    image?: File | null,
    gallery: File[] = [],
): Promise<SdProductRecord> {
    try {
        const { data } = await ErpAxiosBase.patch<ApiProduct>(
            `/sd/products/${encodeURIComponent(id)}`,
            toProductFormData(input, image, gallery),
        )
        return fromApi(data)
    } catch (error) {
        throw toError(error, 'Unable to update product')
    }
}

export async function deleteProduct(id: string): Promise<void> {
    try {
        await ErpAxiosBase.delete(`/sd/products/${encodeURIComponent(id)}`)
    } catch (error) {
        throw toError(error, 'Unable to delete product')
    }
}

/** Archive/deactivate/reactivate while retaining all historical records. */
export async function setProductStatus(
    id: string,
    status: ProductLifecycleStatus,
): Promise<SdProductRecord> {
    try {
        const { data } = await ErpAxiosBase.patch<ApiProduct>(
            `/sd/products/${encodeURIComponent(id)}/status`,
            { status },
        )
        return fromApi(data)
    } catch (error) {
        throw toError(error, 'Unable to change product status')
    }
}

/**
 * Archive a variant: it disappears from the shop and stops being sellable,
 * while its material, stock and order history are preserved.
 */
export async function archiveVariant(variantId: string): Promise<void> {
    try {
        await ErpAxiosBase.patch(
            `/sd/products/variants/${encodeURIComponent(variantId)}/archive`,
        )
    } catch (error) {
        throw toError(error, 'Unable to archive variant')
    }
}

/** @deprecated Prefer multipart update; kept for legacy gallery URL uploads. */
export async function uploadProductImage(file: File): Promise<string> {
    const formData = new FormData()
    formData.append('file', file)
    try {
        const { data } = await ErpAxiosBase.post<{ imageUrl: string }>(
            '/sd/products/images',
            formData,
        )
        return data.imageUrl
    } catch (error) {
        throw toError(error, 'Unable to upload image')
    }
}

/** MM stock snapshot for one catalog product (never a silent fake zero). */
export type CatalogStockSnapshot = {
    /** null means the MM stock request failed; it is never a real zero. */
    availableQty: number | null
    state: string
    error?: string
    /** Live MM ledger context from the availability endpoint. */
    onHandQty?: number
    reservedQty?: number
    hasVariants?: boolean
    variantId?: string | null
    materialId?: string | null
    primaryBatchNumber?: string | null
    primaryLotNumber?: string | null
    barcode?: string | null
}

/** MM-backed available qty per product (storefront ATP by division + SKU). */
export async function fetchProductCatalogStock(
    products: SdProductRecord[],
): Promise<Record<string, CatalogStockSnapshot>> {
    if (!products.length) return {}
    const pairs = await Promise.all(
        products.map(async (product) => {
            try {
                const { data } = await ErpAxiosBase.get<StorefrontAvailability>(
                    '/sd/products/storefront/availability',
                    {
                        params: {
                            divisionId: product.divisionId,
                            sku: product.sku,
                        },
                    },
                )
                return [
                    product.id,
                    {
                        availableQty: data.availableQuantity ?? 0,
                        state: data.state ?? 'OUT_OF_STOCK',
                        onHandQty: data.physicalStock,
                        reservedQty: data.reservedQuantity,
                        hasVariants: data.hasVariants ?? false,
                        variantId: data.variantId ?? null,
                        materialId: data.materialId ?? null,
                        primaryBatchNumber: data.primaryBatchNumber ?? null,
                        primaryLotNumber: data.primaryLotNumber ?? null,
                        barcode: data.barcode ?? null,
                    },
                ] as const
            } catch (error) {
                return [
                    product.id,
                    {
                        availableQty: null,
                        state: 'ERROR',
                        error: toError(error, 'Unable to load MM stock').message,
                    },
                ] as const
            }
        }),
    )
    return Object.fromEntries(pairs)
}

export async function uploadProductVideo(file: File): Promise<string> {
    const formData = new FormData()
    formData.append('file', file)
    try {
        const { data } = await ErpAxiosBase.post<{ videoUrl: string }>(
            '/sd/products/videos',
            formData,
            { timeout: 10 * 60_000 },
        )
        return data.videoUrl
    } catch (error) {
        throw toError(error, 'Unable to upload video')
    }
}
