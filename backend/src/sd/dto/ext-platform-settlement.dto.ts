import { Type } from 'class-transformer'
import { UploadFicoArDocumentAttachmentDto } from '../../fico/dto/fico-accounts-receivable.dto'
import {
    IsArray,
    IsDateString,
    IsNotEmpty,
    IsNumber,
    IsOptional,
    IsString,
    MaxLength,
    Min,
    ValidateNested,
} from 'class-validator'

export class ActualExternalPlatformDeductionDto {
    @IsString()
    @IsNotEmpty()
    snapshotId!: string

    @IsString()
    @IsNotEmpty()
    classification!: string

    @IsNumber()
    @Min(0)
    amount!: number

    @IsOptional()
    @IsString()
    description?: string
}

/** Record marketplace payout (settlement policy A — fees at payout). */
export class RecordExtPlatformSettlementDto {
    @IsString()
    @IsNotEmpty()
    companyId!: string

    @IsString()
    @IsNotEmpty()
    treasuryAccountId!: string

    @IsDateString()
    settlementDate!: string

    @IsOptional()
    @IsDateString()
    postingDate?: string

    @Type(() => Number)
    @IsNumber()
    @Min(0.01)
    settlementAmount!: number

    @IsOptional()
    @Type(() => Number)
    @IsNumber()
    @Min(0)
    actualPlatformFees?: number

    @Type(() => Number)
    @IsNumber()
    @Min(0)
    actualPayout!: number

    /** Optional actual statement breakdown. When omitted, matching snapshots are used when their GL accounts are configured. */
    @IsOptional()
    @IsArray()
    @ValidateNested({ each: true })
    @Type(() => ActualExternalPlatformDeductionDto)
    actualDeductions?: ActualExternalPlatformDeductionDto[]

    @IsString()
    @IsNotEmpty()
    @MaxLength(120)
    settlementReference!: string

    @IsOptional()
    @IsString()
    @MaxLength(240)
    settlementEvidenceReference?: string

    @IsOptional()
    @IsString()
    @MaxLength(1000)
    remarks?: string

    @IsOptional()
    @ValidateNested()
    @Type(() => UploadFicoArDocumentAttachmentDto)
    attachment?: UploadFicoArDocumentAttachmentDto

    @IsOptional()
    @IsString()
    @MaxLength(200)
    idempotencyKey?: string
}
