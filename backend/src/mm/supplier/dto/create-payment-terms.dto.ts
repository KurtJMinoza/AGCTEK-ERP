import {
    IsArray,
    IsBoolean,
    IsDateString,
    IsIn,
    IsInt,
    IsNotEmpty,
    IsNumber,
    IsOptional,
    IsString,
    Max,
    Min,
    ValidateNested,
} from 'class-validator'
import { Type } from 'class-transformer'

export class PaymentTermsInstallmentDto {
    @IsInt()
    @Min(1)
    sequence!: number

    @IsNumber()
    @Min(0.0001)
    @Max(100)
    percent!: number

    @IsInt()
    @Min(0)
    dueOffsetDays!: number
}

export class CreatePaymentTermsDto {
    @IsOptional()
    @IsString()
    code?: string

    @IsString()
    @IsNotEmpty()
    name!: string

    @IsOptional()
    @IsString()
    description?: string

    @IsOptional()
    @IsIn(['IMMEDIATE', 'COD', 'NET', 'CUSTOM', 'INSTALLMENT'])
    kind?: 'IMMEDIATE' | 'COD' | 'NET' | 'CUSTOM' | 'INSTALLMENT'

    @IsOptional()
    @IsIn(['INVOICE_DATE', 'GOODS_RECEIPT_DATE', 'POSTING_DATE', 'CONTRACTUAL'])
    baselineMethod?:
        | 'INVOICE_DATE'
        | 'GOODS_RECEIPT_DATE'
        | 'POSTING_DATE'
        | 'CONTRACTUAL'

    @IsOptional()
    @IsIn(['NET_DAYS', 'END_OF_MONTH'])
    calendarRule?: 'NET_DAYS' | 'END_OF_MONTH'

    @IsInt()
    @Min(0)
    dueDays!: number

    @IsOptional()
    @IsInt()
    @Min(0)
    discountDays?: number

    @IsOptional()
    @IsNumber()
    @Min(0)
    @Max(100)
    discountPercent?: number

    @IsOptional()
    @IsDateString()
    effectiveFrom?: string

    @IsOptional()
    @IsDateString()
    effectiveTo?: string

    @IsOptional()
    @IsArray()
    @ValidateNested({ each: true })
    @Type(() => PaymentTermsInstallmentDto)
    installmentRules?: PaymentTermsInstallmentDto[]

    @IsOptional()
    @IsBoolean()
    isActive?: boolean
}
