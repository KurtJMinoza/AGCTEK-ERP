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
    MaxLength,
    Min,
    ValidateNested,
} from 'class-validator'
import { Type } from 'class-transformer'
import { FicoApCompanyQueryDto } from './fico-accounts-payable.dto'

export class CreateFicoApPaymentProposalDto extends FicoApCompanyQueryDto {
    @IsDateString()
    paymentDate!: string

    @IsString()
    @IsNotEmpty()
    @MaxLength(3)
    currencyCode!: string

    @IsOptional()
    @IsString()
    supplierId?: string

    @IsOptional()
    @IsString()
    branchId?: string

    @IsOptional()
    @IsString()
    @MaxLength(80)
    paymentMethodCode?: string

    @IsOptional()
    @IsString()
    bankAccountId?: string

    @IsOptional()
    @IsString()
    supplierBankApprovalId?: string

    @IsOptional()
    @IsDateString()
    dueDateFrom?: string

    @IsOptional()
    @IsDateString()
    dueDateTo?: string

    @IsOptional()
    @IsNumber()
    @Min(0)
    minAmount?: number

    @IsOptional()
    @IsNumber()
    @Min(0)
    maxAmount?: number

    @IsOptional()
    @IsBoolean()
    includeCredits?: boolean

    @IsOptional()
    @IsBoolean()
    includeAdvances?: boolean

    @IsOptional()
    @IsBoolean()
    applyCashDiscount?: boolean

    @IsOptional()
    @IsDateString()
    asOfDate?: string

    /** When true, generate + reserve immediately after create. */
    @IsOptional()
    @IsBoolean()
    generateImmediately?: boolean
}

export class FicoApPaymentProposalListQueryDto extends FicoApCompanyQueryDto {
    @IsOptional()
    @IsString()
    status?: string

    @IsOptional()
    @IsString()
    supplierId?: string
}

export class FicoApPaymentProposalPreviewQueryDto extends FicoApCompanyQueryDto {
    @IsOptional()
    @IsDateString()
    asOfDate?: string

    @IsOptional()
    @IsString()
    supplierId?: string

    @IsOptional()
    @IsString()
    branchId?: string

    @IsOptional()
    @IsString()
    @MaxLength(3)
    currencyCode?: string

    @IsOptional()
    @IsDateString()
    dueDateFrom?: string

    @IsOptional()
    @IsDateString()
    dueDateTo?: string
}

export class UpdateFicoApPaymentProposalLineDto {
    @IsString()
    @IsNotEmpty()
    lineId!: string

    @IsOptional()
    @IsBoolean()
    included?: boolean

    @IsOptional()
    @IsNumber()
    @Min(0.0001)
    proposedAmount?: number

    @IsOptional()
    @IsString()
    @MaxLength(500)
    overrideReason?: string
}

export class UpdateFicoApPaymentProposalLinesDto extends FicoApCompanyQueryDto {
    @IsArray()
    @ArrayMinSize(1)
    @ValidateNested({ each: true })
    @Type(() => UpdateFicoApPaymentProposalLineDto)
    lines!: UpdateFicoApPaymentProposalLineDto[]
}

export class RejectFicoApPaymentProposalDto extends FicoApCompanyQueryDto {
    @IsString()
    @IsNotEmpty()
    @MaxLength(500)
    reason!: string
}

export class CancelFicoApPaymentProposalDto extends FicoApCompanyQueryDto {
    @IsOptional()
    @IsString()
    @MaxLength(500)
    reason?: string
}
