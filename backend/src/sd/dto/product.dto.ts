import {
    ArrayMaxSize,
    ArrayMinSize,
    IsArray,
    IsBoolean,
    IsIn,
    IsInt,
    IsNotEmpty,
    IsNumber,
    IsObject,
    IsOptional,
    IsString,
    Matches,
    Max,
    MaxLength,
    Min,
    ValidateIf,
    ValidateNested,
} from 'class-validator'
import { Transform, Type } from 'class-transformer'
import { RETAIL_SALES_DIVISIONS } from './sales-order.dto'

const MAX_PRICE = 999_999_999.99

/** Extra storefront photos per product, stored in `attributes.images`. */
export const PRODUCT_GALLERY_MAX = 8

/** Empty, a site path (`/img/...`) or an absolute http(s) URL — what next/image can render. */
const IMAGE_URL = /^$|^\/(?!\/)|^https?:\/\//
const IMAGE_URL_MESSAGE =
    'imageUrl must be empty, a site path starting with / or an http(s) URL'

const trim = ({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value

const upperTrim = ({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toUpperCase() : value

const emptyToNull = ({ value }: { value: unknown }) =>
    typeof value === 'string' && value.trim() === '' ? null : value

export class ListProductsQueryDto {
    @IsOptional()
    @IsIn(RETAIL_SALES_DIVISIONS)
    divisionId?: string

    /** Filter by MM company on the product's active material assignment. */
    @IsOptional()
    @IsString()
    @MaxLength(64)
    companyId?: string

    /** `true` (storefronts) hides inactive products. Plain string: implicit conversion turns "false" into true. */
    @IsOptional()
    @IsIn(['true', 'false'])
    activeOnly?: 'true' | 'false'

    /** Lifecycle filter for the admin catalog: ACTIVE | INACTIVE | ARCHIVED. */
    @IsOptional()
    @IsIn(['ACTIVE', 'INACTIVE', 'ARCHIVED'])
    status?: string

    @IsOptional()
    @Transform(upperTrim)
    @IsString()
    @MaxLength(64)
    sku?: string

    /** Matches name, SKU, category, or linked material brand (case-insensitive). */
    @IsOptional()
    @IsString()
    @MaxLength(100)
    search?: string
}

export class CreateProductDto {
    @IsIn(RETAIL_SALES_DIVISIONS)
    divisionId!: string

    @IsOptional()
    @IsBoolean()
    autoGenerateSku?: boolean

    @ValidateIf((dto: CreateProductDto) => !dto.autoGenerateSku)
    @Transform(upperTrim)
    @IsString()
    @Matches(/^[A-Z0-9][A-Z0-9._-]*$/, {
        message:
            'sku may only contain letters, digits, dot, dash and underscore',
    })
    @MaxLength(64)
    sku?: string

    @Transform(trim)
    @IsString()
    @IsNotEmpty()
    @MaxLength(200)
    name!: string

    @IsOptional()
    @Transform(trim)
    @IsString()
    @MaxLength(2000)
    description?: string

    @IsNumber({ maxDecimalPlaces: 2 })
    @Min(0)
    @Max(MAX_PRICE)
    price!: number

    @IsOptional()
    @ValidateIf((_, value) => value !== null)
    @IsNumber({ maxDecimalPlaces: 2 })
    @Min(0)
    @Max(MAX_PRICE)
    originalPrice?: number | null

    /**
     * Brand of the linked MM material. Blank clears the material brand.
     * The catalog does not store a separate brand of its own.
     */
    @IsOptional()
    @Transform(emptyToNull)
    @ValidateIf((_, value) => value !== null)
    @IsString()
    @MaxLength(80)
    brand?: string | null

    /** Ignored for stock items: the linked MM material's category is used. */
    @IsOptional()
    @Transform(trim)
    @IsString()
    @IsNotEmpty()
    @MaxLength(80)
    category?: string

    @IsOptional()
    @Transform(trim)
    @IsString()
    @MaxLength(1000)
    @Matches(IMAGE_URL, { message: IMAGE_URL_MESSAGE })
    imageUrl?: string

    @IsOptional()
    @Transform(emptyToNull)
    @ValidateIf((_, value) => value !== null)
    @IsString()
    @MaxLength(60)
    badge?: string | null

    @IsOptional()
    @IsBoolean()
    isActive?: boolean

    /** Lifecycle status: ACTIVE | INACTIVE | ARCHIVED (defaults to ACTIVE). */
    @IsOptional()
    @IsIn(['ACTIVE', 'INACTIVE', 'ARCHIVED'])
    status?: string

    @IsOptional()
    @IsIn(['STOCK_ITEM', 'NON_STOCK_ITEM', 'SERVICE'])
    productType?: string

    @IsOptional()
    @IsString()
    salesUomId?: string

    @IsOptional()
    @IsInt()
    @Min(0)
    @Max(100_000)
    sortOrder?: number

    /** Division-specific storefront content; stored as-is. */
    @IsOptional()
    @ValidateIf((_, value) => value !== null)
    @IsObject()
    attributes?: Record<string, unknown> | null

    /** Extra product photos (cover is `imageUrl`); persisted under attributes.gallery. */
    @IsOptional()
    @IsString({ each: true })
    imageGallery?: string[]

    @IsOptional()
    @IsString()
    createdBy?: string

    /** MM material for fulfillment (required when productType is STOCK_ITEM). */
    @IsOptional()
    @IsString()
    materialId?: string

    @IsOptional()
    @IsString({ each: true })
    materialIds?: string[]

    @IsOptional()
    @IsIn(['single', 'multiple'])
    materialLinkMode?: 'single' | 'multiple'

    /** Company scope for the product–material assignment. */
    @IsOptional()
    @IsString()
    companyId?: string

    /**
     * Explicit incomplete-setup workflow: allow linking a material whose tax
     * configuration is missing, expired or inactive. Without this flag a
     * STOCK_ITEM product requires a sale-ready MM tax configuration.
     */
    @IsOptional()
    @IsBoolean()
    allowIncompleteTaxSetup?: boolean
}

/**
 * Sales data SD may change on an existing product. Division and SKU identify the
 * base product and are immutable here.
 */
export class UpdateProductDto {
    @IsOptional()
    @Transform(trim)
    @IsString()
    @IsNotEmpty()
    @MaxLength(200)
    name?: string

    @IsOptional()
    @Transform(trim)
    @IsString()
    @MaxLength(2000)
    description?: string

    /**
     * Brand of the linked MM material. Blank clears the material brand.
     */
    @IsOptional()
    @Transform(emptyToNull)
    @ValidateIf((_, value) => value !== null)
    @IsString()
    @MaxLength(80)
    brand?: string | null

    @IsOptional()
    @IsNumber({ maxDecimalPlaces: 2 })
    @Min(0)
    @Max(MAX_PRICE)
    price?: number

    @IsOptional()
    @ValidateIf((_, value) => value !== null)
    @IsNumber({ maxDecimalPlaces: 2 })
    @Min(0)
    @Max(MAX_PRICE)
    originalPrice?: number | null

    @IsOptional()
    @Transform(trim)
    @IsString()
    @IsNotEmpty()
    @MaxLength(80)
    category?: string

    @IsOptional()
    @Transform(trim)
    @IsString()
    @MaxLength(1000)
    @Matches(IMAGE_URL, { message: IMAGE_URL_MESSAGE })
    imageUrl?: string

    @IsOptional()
    @Transform(emptyToNull)
    @ValidateIf((_, value) => value !== null)
    @IsString()
    @MaxLength(60)
    badge?: string | null

    @IsOptional()
    @IsBoolean()
    isActive?: boolean

    /**
     * Lifecycle status. INACTIVE / ARCHIVED also set `isActive = false` so
     * storefront, POS and ATP filtering keep working through one flag.
     */
    @IsOptional()
    @IsIn(['ACTIVE', 'INACTIVE', 'ARCHIVED'])
    status?: string

    @IsOptional()
    @IsIn(['STOCK_ITEM', 'NON_STOCK_ITEM', 'SERVICE'])
    productType?: string

    @IsOptional()
    @IsString()
    salesUomId?: string

    @IsOptional()
    @IsInt()
    @Min(0)
    @Max(100_000)
    sortOrder?: number

    @IsOptional()
    @ValidateIf((_, value) => value !== null)
    @IsObject()
    attributes?: Record<string, unknown> | null

    /**
     * Existing gallery photos to keep, in display order. Must be a subset of the
     * product's current `attributes.images`; new photos arrive as `gallery` files.
     */
    @IsOptional()
    @IsArray()
    @ArrayMaxSize(PRODUCT_GALLERY_MAX)
    @IsString({ each: true })
    @MaxLength(1000, { each: true })
    galleryImages?: string[]

    @IsOptional()
    @IsString({ each: true })
    imageGallery?: string[]

    @IsOptional()
    @IsString()
    updatedBy?: string
}

/** Lifecycle transition: ACTIVE | INACTIVE | ARCHIVED (PATCH /sd/products/:id/status). */
export class UpdateProductStatusDto {
    @IsIn(['ACTIVE', 'INACTIVE', 'ARCHIVED'])
    status!: string

    @IsOptional()
    @IsString()
    updatedBy?: string
}

/** One stock question: a SKU and, for variant products, the chosen variant. */
export class ProductAvailabilityRequestDto {
    @IsString()
    @IsNotEmpty()
    @MaxLength(64)
    sku!: string

    /** Selected variant of the product (required once the product has variants). */
    @IsOptional()
    @IsString()
    @MaxLength(64)
    variantId?: string
}

/**
 * Batch live ATP (POST /sd/products/availability/batch). The POS terminal
 * polls its whole cart in one request instead of one request per line.
 */
export class ProductAvailabilityBatchDto {
    @IsString()
    @IsNotEmpty()
    @MaxLength(64)
    divisionId!: string

    @IsArray()
    @ArrayMinSize(1)
    @ArrayMaxSize(200)
    @ValidateNested({ each: true })
    @Type(() => ProductAvailabilityRequestDto)
    items!: ProductAvailabilityRequestDto[]
}
