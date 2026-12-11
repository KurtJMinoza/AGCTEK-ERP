import {
    ArrayMinSize,
    IsArray,
    IsBoolean,
    IsDateString,
    IsIn,
    IsNotEmpty,
    IsNumber,
    IsOptional,
    IsString,
    Max,
    MaxLength,
    Min,
    ValidateNested,
} from 'class-validator'
import { Transform, Type } from 'class-transformer'
import {
    EXTERNAL_PLATFORM_FEE_BASES,
    EXTERNAL_PLATFORM_FEE_CLASSIFICATIONS,
    EXTERNAL_PLATFORM_FEE_METHODS,
    EXTERNAL_PLATFORM_FEE_OFFSET_KEYS,
    EXTERNAL_PLATFORM_FEE_SCOPES,
    EXTERNAL_PLATFORM_FEE_TREATMENTS,
    EXTERNAL_PLATFORM_FEE_RECOGNITION_MODES,
    EXTERNAL_PLATFORM_FEE_RECOGNITION_POLICIES,
    EXTERNAL_PLATFORM_FEE_TAX_CALCULATION_METHODS,
    EXTERNAL_PLATFORM_PRICING_METHODS,
} from '../external-platform-configuration.constants'

const trim = ({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value

export class CreateExternalPlatformShopDto {
    @IsString()
    @MaxLength(40)
    @Transform(trim)
    code!: string

    @IsString()
    @MaxLength(120)
    @Transform(trim)
    name!: string

    @IsString()
    companyId!: string

    @IsOptional()
    @IsString()
    @MaxLength(500)
    description?: string

    @IsOptional()
    @IsIn(EXTERNAL_PLATFORM_PRICING_METHODS)
    defaultPricingMethod?: (typeof EXTERNAL_PLATFORM_PRICING_METHODS)[number]

    @IsOptional()
    @IsNumber({ maxDecimalPlaces: 4 })
    @Min(0)
    @Max(9999999999999999)
    defaultPricingValue?: number

    @IsOptional()
    @IsString()
    defaultSettlementTreasuryAccountId?: string | null

    @IsOptional()
    @IsBoolean()
    isActive?: boolean
}

export class UpdateExternalPlatformShopDto {
    @IsOptional()
    @IsString()
    @MaxLength(120)
    @Transform(trim)
    name?: string

    @IsOptional()
    @IsString()
    @MaxLength(500)
    description?: string

    @IsOptional()
    @IsString()
    companyId?: string

    @IsOptional()
    @IsIn(EXTERNAL_PLATFORM_PRICING_METHODS)
    defaultPricingMethod?: (typeof EXTERNAL_PLATFORM_PRICING_METHODS)[number]

    @IsOptional()
    @IsNumber({ maxDecimalPlaces: 4 })
    @Min(0)
    @Max(9999999999999999)
    defaultPricingValue?: number

    @IsOptional()
    @IsBoolean()
    isActive?: boolean

    @IsOptional()
    @IsString()
    marketplaceCustomerId?: string | null

    @IsOptional()
    @IsString()
    defaultSettlementTreasuryAccountId?: string | null
}

export class CreateExternalPlatformShopPriceDto {
    @IsString()
    shopId!: string

    @IsString()
    productId!: string

    @IsOptional()
    @IsString()
    variantId?: string

    @IsNumber({ maxDecimalPlaces: 2 })
    @Min(0)
    @Max(9999999999999999.99)
    price!: number

    @IsOptional()
    @IsIn(EXTERNAL_PLATFORM_PRICING_METHODS)
    pricingMethod?: (typeof EXTERNAL_PLATFORM_PRICING_METHODS)[number]

    @IsDateString()
    validFrom!: string

    @IsOptional()
    @IsDateString()
    validTo?: string

    @IsOptional()
    @IsBoolean()
    isActive?: boolean
}

export class UpdateExternalPlatformShopPriceDto {
    @IsOptional()
    @IsString()
    variantId?: string | null

    @IsOptional()
    @IsNumber({ maxDecimalPlaces: 2 })
    @Min(0)
    price?: number

    @IsOptional()
    @IsIn(EXTERNAL_PLATFORM_PRICING_METHODS)
    pricingMethod?: (typeof EXTERNAL_PLATFORM_PRICING_METHODS)[number]

    @IsOptional()
    @IsDateString()
    validFrom?: string

    @IsOptional()
    @IsDateString()
    validTo?: string

    @IsOptional()
    @IsBoolean()
    isActive?: boolean
}

export class BulkExternalPlatformShopPriceDto {
    @IsOptional()
    @IsString()
    shopId?: string

    @IsOptional()
    @IsString()
    salesSourceId?: string

    @IsOptional()
    @IsString()
    companyId?: string

    @IsDateString()
    validFrom!: string

    @IsOptional()
    @IsDateString()
    validTo?: string

    @IsOptional()
    @IsBoolean()
    isActive?: boolean

    @IsArray()
    @ArrayMinSize(1)
    @ValidateNested({ each: true })
    @Type(() => ExternalPlatformShopPriceBulkItemDto)
    items!: ExternalPlatformShopPriceBulkItemDto[]
}

export class ExternalPlatformShopPriceBulkItemDto {
    @IsString()
    productId!: string

    @IsOptional()
    @IsString()
    variantId?: string

    @IsNumber({ maxDecimalPlaces: 2 })
    @Min(0)
    price!: number

    @IsOptional()
    @IsIn(EXTERNAL_PLATFORM_PRICING_METHODS)
    pricingMethod?: (typeof EXTERNAL_PLATFORM_PRICING_METHODS)[number]
}

export class ListExternalPlatformShopPricesQueryDto {
    @IsOptional()
    @IsString()
    shopId?: string

    @IsOptional()
    @IsString()
    salesSourceId?: string

    @IsOptional()
    @IsString()
    companyId?: string

    @IsOptional()
    @IsString()
    productId?: string

    @IsOptional()
    @IsBoolean()
    activeOnly?: boolean
}

export class ExternalPlatformFeeRuleInputDto {
    @IsOptional()
    @IsString()
    companyId?: string
    @IsOptional()
    @IsString()
    @MaxLength(40)
    @Transform(trim)
    code?: string

    @IsString()
    @MaxLength(120)
    @Transform(trim)
    name!: string

    @IsOptional()
    @IsIn(EXTERNAL_PLATFORM_FEE_CLASSIFICATIONS)
    classification?: (typeof EXTERNAL_PLATFORM_FEE_CLASSIFICATIONS)[number]

    @IsIn(EXTERNAL_PLATFORM_FEE_METHODS)
    calculationMethod!: (typeof EXTERNAL_PLATFORM_FEE_METHODS)[number]

    @IsOptional()
    @IsIn(EXTERNAL_PLATFORM_FEE_BASES)
    calculationBasis?: (typeof EXTERNAL_PLATFORM_FEE_BASES)[number]

    @IsOptional()
    @IsIn(EXTERNAL_PLATFORM_FEE_SCOPES)
    applicationScope?: (typeof EXTERNAL_PLATFORM_FEE_SCOPES)[number]

    @IsOptional()
    @IsNumber({ maxDecimalPlaces: 6 })
    @Min(0)
    @Max(100)
    rate?: number

    @IsOptional()
    @IsNumber({ maxDecimalPlaces: 4 })
    @Min(0)
    @Max(9999999999999999)
    fixedAmount?: number

    @IsOptional()
    @IsNumber({ maxDecimalPlaces: 4 })
    @Min(0)
    minimumAmount?: number

    @IsOptional()
    @IsNumber({ maxDecimalPlaces: 4 })
    @Min(0)
    maximumAmount?: number

    @IsOptional()
    @IsString()
    productId?: string

    @IsOptional()
    @IsString()
    @MaxLength(120)
    productCategory?: string

    @IsOptional()
    @IsIn(EXTERNAL_PLATFORM_FEE_TREATMENTS)
    taxTreatment?: (typeof EXTERNAL_PLATFORM_FEE_TREATMENTS)[number]

    @IsOptional()
    @IsNumber({ maxDecimalPlaces: 6 })
    @Min(0)
    @Max(100)
    taxRate?: number

    @IsString()
    @IsNotEmpty()
    glAccountId!: string

    @IsString()
    @IsNotEmpty()
    offsetAccountId!: string

    @IsOptional()
    @IsIn(EXTERNAL_PLATFORM_FEE_OFFSET_KEYS)
    offsetDeterminationKey?: (typeof EXTERNAL_PLATFORM_FEE_OFFSET_KEYS)[number]

    @IsOptional()
    @IsString()
    taxCodeId?: string

    @IsOptional()
    @IsIn(EXTERNAL_PLATFORM_FEE_TAX_CALCULATION_METHODS)
    taxCalculationMethod?: (typeof EXTERNAL_PLATFORM_FEE_TAX_CALCULATION_METHODS)[number]

    @IsOptional()
    @IsIn(EXTERNAL_PLATFORM_FEE_RECOGNITION_POLICIES)
    recognitionPolicy?: (typeof EXTERNAL_PLATFORM_FEE_RECOGNITION_POLICIES)[number]

    @IsOptional()
    @IsIn(EXTERNAL_PLATFORM_FEE_RECOGNITION_MODES)
    recognitionMode?: (typeof EXTERNAL_PLATFORM_FEE_RECOGNITION_MODES)[number]

    @IsOptional()
    @IsBoolean()
    settlementDeductible?: boolean

    @IsDateString()
    validFrom!: string

    @IsOptional()
    @IsDateString()
    validTo?: string

    @IsOptional()
    @IsBoolean()
    isActive?: boolean
}

export class ExternalPlatformFeePreviewLineDto {
    @IsString()
    productId!: string

    @IsOptional()
    @IsString()
    productCategory?: string

    @IsNumber({ maxDecimalPlaces: 4 })
    @Min(0)
    quantity!: number

    @IsNumber({ maxDecimalPlaces: 4 })
    @Min(0)
    unitPrice!: number

    @IsNumber({ maxDecimalPlaces: 4 })
    @Min(0)
    lineSubtotal!: number

    @IsNumber({ maxDecimalPlaces: 4 })
    @Min(0)
    grossAmount!: number
}

export class ExternalPlatformFeePreviewDto {
    @IsString()
    salesSourceId!: string

    @IsOptional()
    @IsString()
    shopId?: string

    @IsOptional()
    @IsString()
    companyId?: string

    @IsOptional()
    @IsString()
    templateId?: string

    @IsDateString()
    transactionDate!: string

    @IsArray()
    @ArrayMinSize(1)
    @ValidateNested({ each: true })
    @Type(() => ExternalPlatformFeePreviewLineDto)
    lines!: ExternalPlatformFeePreviewLineDto[]
}

export class BulkExternalPlatformFeeRulesDto {
    @IsString()
    salesSourceId!: string

    @IsOptional()
    @IsString()
    companyId?: string

    @IsOptional()
    @IsString()
    shopId?: string

    @IsArray()
    @ArrayMinSize(1)
    @ValidateNested({ each: true })
    @Type(() => ExternalPlatformFeeRuleInputDto)
    items!: ExternalPlatformFeeRuleInputDto[]
}

export class ListExternalPlatformFeeRulesQueryDto {
    @IsString()
    salesSourceId!: string

    @IsOptional()
    @IsString()
    companyId?: string

    @IsOptional()
    @IsString()
    shopId?: string

    @IsOptional()
    @IsBoolean()
    activeOnly?: boolean
}

export class ExternalPlatformPricingTemplateFeeDto extends ExternalPlatformFeeRuleInputDto {
    @IsOptional()
    @IsArray()
    @IsString({ each: true })
    productIds?: string[]
}

export class SaveExternalPlatformPricingTemplateDto {
    @IsString()
    @MaxLength(120)
    @Transform(trim)
    name!: string

    @IsOptional()
    @IsString()
    @MaxLength(500)
    @Transform(trim)
    description?: string

    @IsString()
    companyId!: string

    @IsString()
    salesSourceId!: string

    @IsOptional()
    @IsString()
    shopId?: string

    @IsIn(EXTERNAL_PLATFORM_PRICING_METHODS)
    pricingMethod!: (typeof EXTERNAL_PLATFORM_PRICING_METHODS)[number]

    @IsNumber({ maxDecimalPlaces: 4 })
    @Min(0)
    pricingValue!: number

    @IsDateString()
    effectiveFrom!: string

    @IsOptional()
    @IsDateString()
    effectiveTo?: string

    @IsArray()
    @ValidateNested({ each: true })
    @Type(() => ExternalPlatformPricingTemplateFeeDto)
    feeRules!: ExternalPlatformPricingTemplateFeeDto[]
}

export class ListExternalPlatformPricingTemplatesQueryDto {
    @IsOptional()
    @IsString()
    companyId?: string

    @IsOptional()
    @IsString()
    salesSourceId?: string

    @IsOptional()
    @IsString()
    shopId?: string

    @IsOptional()
    @IsIn(['DRAFT', 'ACTIVE', 'INACTIVE', 'ARCHIVED'])
    status?: 'DRAFT' | 'ACTIVE' | 'INACTIVE' | 'ARCHIVED'
}

export class UpdateExternalPlatformPricingTemplateStatusDto {
    @IsIn(['ACTIVE', 'INACTIVE', 'ARCHIVED'])
    status!: 'ACTIVE' | 'INACTIVE' | 'ARCHIVED'
}

export class ApplyExternalPlatformPricingTemplateDto {
    @IsString()
    companyId!: string

    @IsOptional()
    @IsString()
    shopId?: string

    @IsArray()
    @IsOptional()
    @IsString({ each: true })
    productIds?: string[]

    @IsArray()
    @IsOptional()
    @IsString({ each: true })
    categories?: string[]

    @IsOptional()
    @IsBoolean()
    allEligible?: boolean

    @IsOptional()
    @IsArray()
    @ValidateNested({ each: true })
    @Type(() => ExternalPlatformProductPriceOverrideDto)
    productPriceOverrides?: ExternalPlatformProductPriceOverrideDto[]

    @IsDateString()
    effectiveFrom!: string
}

export class ExternalPlatformProductPriceOverrideDto {
    @IsString()
    productId!: string

    @IsNumber({ maxDecimalPlaces: 2 })
    @Min(0)
    @Max(9999999999999999.99)
    price!: number
}

export class PreviewExternalPlatformPricingTemplateDto extends ApplyExternalPlatformPricingTemplateDto {
    @IsOptional()
    @IsString()
    templateId?: string

    @IsOptional()
    @ValidateNested()
    @Type(() => SaveExternalPlatformPricingTemplateDto)
    configuration?: SaveExternalPlatformPricingTemplateDto
}
