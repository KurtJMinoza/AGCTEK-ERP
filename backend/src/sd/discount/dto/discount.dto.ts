import {
    ArrayUnique,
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
    MinLength,
} from 'class-validator'
import { Type } from 'class-transformer'

export class CreateDiscountTemplateDto {
    @IsString()
    @IsNotEmpty()
    @MinLength(2)
    @MaxLength(160)
    name!: string

    @IsOptional()
    @IsString()
    @MaxLength(1000)
    description?: string

    @IsIn(['PERCENT', 'FIXED_AMOUNT'])
    discountType!: 'PERCENT' | 'FIXED_AMOUNT'

    @IsNumber()
    @Min(0.0001)
    @Max(999999999)
    value!: number

    @IsString()
    @IsNotEmpty()
    companyId!: string

    @IsOptional()
    @IsArray()
    @ArrayUnique()
    @IsString({ each: true })
    branchIds?: string[]

    @IsOptional()
    @IsDateString()
    validFrom?: string

    @IsOptional()
    @IsDateString()
    validTo?: string

    @IsOptional()
    @IsIn(['ACTIVE', 'INACTIVE'])
    status?: 'ACTIVE' | 'INACTIVE'
}

export class UpdateDiscountTemplateDto {
    @IsOptional()
    @IsString()
    @MinLength(2)
    @MaxLength(160)
    name?: string

    @IsOptional()
    @IsString()
    @MaxLength(1000)
    description?: string

    @IsOptional()
    @IsIn(['PERCENT', 'FIXED_AMOUNT'])
    discountType?: 'PERCENT' | 'FIXED_AMOUNT'

    @IsOptional()
    @IsNumber()
    @Min(0.0001)
    @Max(999999999)
    value?: number

    @IsOptional()
    @IsArray()
    @ArrayUnique()
    @IsString({ each: true })
    branchIds?: string[]

    @IsOptional()
    @IsDateString()
    validFrom?: string | null

    @IsOptional()
    @IsDateString()
    validTo?: string | null
}

export class SetDiscountStatusDto {
    @IsIn(['ACTIVE', 'INACTIVE', 'ARCHIVED'])
    status!: 'ACTIVE' | 'INACTIVE' | 'ARCHIVED'
}

export class DiscountListQueryDto {
    @IsString()
    @IsNotEmpty()
    companyId!: string

    @IsOptional()
    @IsString()
    search?: string

    @IsOptional()
    @IsIn(['ACTIVE', 'INACTIVE', 'ARCHIVED'])
    status?: string

    @IsOptional()
    @Type(() => Number)
    @IsNumber()
    @Min(1)
    page?: number

    @IsOptional()
    @Type(() => Number)
    @IsNumber()
    @Min(1)
    @Max(200)
    pageSize?: number
}

export class AssignProductsDto {
    @IsString()
    @IsNotEmpty()
    companyId!: string

    @IsArray()
    @ArrayUnique()
    @IsString({ each: true })
    @MinLength(1, { each: true })
    productIds!: string[]
}

export class AssignCategoriesDto {
    @IsString()
    @IsNotEmpty()
    companyId!: string

    @IsArray()
    @ArrayUnique()
    @IsString({ each: true })
    categoryCodes!: string[]
}

export class ExcludeProductsFromCategoryDto {
    @IsArray()
    @ArrayUnique()
    @IsString({ each: true })
    productIds!: string[]
}

export class ResolveDiscountDto {
    @IsString()
    @IsNotEmpty()
    companyId!: string

    @IsOptional()
    @IsString()
    branchId?: string

    @IsString()
    @IsNotEmpty()
    productId!: string

    @IsOptional()
    @IsNumber()
    @Min(0)
    listUnitPrice?: number

    @IsOptional()
    @IsNumber()
    @Min(0)
    unitCost?: number

    @IsOptional()
    @IsBoolean()
    belowCostApproved?: boolean

    @IsOptional()
    @IsDateString()
    at?: string
}

export class PreviewDiscountDto {
    @IsString()
    @IsNotEmpty()
    companyId!: string

    @IsOptional()
    @IsString()
    branchId?: string

    @IsArray()
    @IsString({ each: true })
    productIds!: string[]
}
