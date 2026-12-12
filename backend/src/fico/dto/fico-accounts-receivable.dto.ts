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
import { Transform, Type } from 'class-transformer'

export class FicoArCompanyQueryDto {
    @IsString()
    @IsNotEmpty()
    companyId!: string
}

export class FicoArDashboardQueryDto extends FicoArCompanyQueryDto {
    @IsOptional()
    @IsDateString()
    asOfDate?: string

    @IsOptional()
    @IsDateString()
    fromDate?: string

    @IsOptional()
    @IsDateString()
    toDate?: string
}

export class FicoArOpenItemQueryDto extends FicoArCompanyQueryDto {
    @IsOptional()
    @IsString()
    customerId?: string

    @IsOptional()
    @IsString()
    branchId?: string

    @IsOptional()
    @IsString()
    salesSourceId?: string

    @IsOptional()
    @IsString()
    @MaxLength(120)
    search?: string

    @IsOptional()
    @IsString()
    status?: string

    @IsOptional()
    @IsBoolean()
    @Transform(({ value }) => value === true || value === 'true')
    overdueOnly?: boolean

    @IsOptional()
    @IsDateString()
    asOfDate?: string
}

export class FicoArDocumentQueryDto extends FicoArCompanyQueryDto {
    @IsOptional()
    @IsString()
    customerId?: string

    @IsOptional()
    @IsString()
    branchId?: string

    @IsOptional()
    @IsString()
    salesSourceId?: string

    @IsOptional()
    @IsString()
    status?: string

    @IsOptional()
    @IsString()
    documentType?: string

    @IsOptional()
    @IsString()
    @MaxLength(120)
    search?: string
}

export class FicoArAgingQueryDto extends FicoArCompanyQueryDto {
    @IsOptional()
    @IsDateString()
    asOfDate?: string
}

export class FicoArPaymentAllocationDto {
    @IsString()
    @IsNotEmpty()
    openItemId!: string

    @IsNumber()
    @Min(0.0001)
    amount!: number
}

export class UploadFicoArPaymentAttachmentDto {
    @IsString()
    @IsNotEmpty()
    @MaxLength(240)
    fileName!: string

    @IsString()
    @IsNotEmpty()
    contentBase64!: string

    @IsOptional()
    @IsString()
    @MaxLength(40)
    documentType?: string

    @IsOptional()
    @IsString()
    @MaxLength(120)
    mimeType?: string
}

/** Declared before CreateFicoArAdjustmentDto so emitDecoratorMetadata does not hit TDZ. */
export class UploadFicoArDocumentAttachmentDto {
    @IsString()
    @IsNotEmpty()
    @MaxLength(240)
    fileName!: string

    @IsString()
    @IsNotEmpty()
    contentBase64!: string

    @IsOptional()
    @IsString()
    @MaxLength(40)
    documentType?: string

    @IsOptional()
    @IsString()
    @MaxLength(120)
    mimeType?: string
}

export class CreateFicoArCollectionDto extends FicoArCompanyQueryDto {
    @IsString()
    @IsNotEmpty()
    customerId!: string

    /** Collection / receipt date. */
    @IsDateString()
    paymentDate!: string

    /** Accounting posting date; defaults to paymentDate when omitted. */
    @IsOptional()
    @IsDateString()
    postingDate?: string

    @IsString()
    @IsNotEmpty()
    @MaxLength(3)
    currencyCode!: string

    @IsNumber()
    @Min(0.0001)
    totalAmount!: number

    @IsOptional()
    @IsString()
    paymentMethodCode?: string

    @IsOptional()
    @IsString()
    bankAccountId?: string

    @IsOptional()
    @IsString()
    treasuryAccountId?: string

    @IsOptional()
    @IsString()
    @MaxLength(160)
    paymentReference?: string

    @IsOptional()
    @IsString()
    @MaxLength(1000)
    remarks?: string

    @IsOptional()
    @IsString()
    @MaxLength(240)
    idempotencyKey?: string

    @IsOptional()
    @IsArray()
    @ValidateNested({ each: true })
    @Type(() => FicoArPaymentAllocationDto)
    allocations?: FicoArPaymentAllocationDto[]

    @IsOptional()
    @ValidateNested()
    @Type(() => UploadFicoArPaymentAttachmentDto)
    attachment?: UploadFicoArPaymentAttachmentDto
}

export class FicoArPaymentQueryDto extends FicoArCompanyQueryDto {
    @IsOptional()
    @IsString()
    customerId?: string

    @IsOptional()
    @IsString()
    status?: string
}

export class CreateFicoArAdjustmentDto extends FicoArCompanyQueryDto {
    @IsIn(['CREDIT_MEMO', 'DEBIT_MEMO', 'ADVANCE', 'WRITE_OFF'])
    documentType!: 'CREDIT_MEMO' | 'DEBIT_MEMO' | 'ADVANCE' | 'WRITE_OFF'

    @IsString()
    @IsNotEmpty()
    customerId!: string

    @IsDateString()
    documentDate!: string

    @IsDateString()
    postingDate!: string

    @IsOptional()
    @IsDateString()
    dueDate?: string

    @IsString()
    @IsNotEmpty()
    @MaxLength(3)
    currencyCode!: string

    /** Net / base amount before tax (except ADVANCE / WRITE_OFF total). */
    @IsNumber()
    @Min(0.0001)
    amount!: number

    @IsOptional()
    @IsNumber()
    @Min(0)
    taxAmount?: number

    @IsOptional()
    @IsString()
    taxCodeId?: string

    @IsOptional()
    @IsString()
    @MaxLength(160)
    referenceNumber?: string

    @IsOptional()
    @IsString()
    @MaxLength(40)
    reasonCode?: string

    @IsOptional()
    @IsString()
    @MaxLength(1000)
    reason?: string

    @IsOptional()
    @IsString()
    referencedDocumentId?: string

    @IsOptional()
    @IsString()
    bankAccountId?: string

    @IsOptional()
    @IsString()
    treasuryAccountId?: string

    @IsOptional()
    @IsString()
    @MaxLength(120)
    approvedBy?: string

    @IsOptional()
    @IsString()
    @MaxLength(240)
    idempotencyKey?: string

    @IsOptional()
    @ValidateNested()
    @Type(() => UploadFicoArDocumentAttachmentDto)
    attachment?: UploadFicoArDocumentAttachmentDto
}

export class FicoArAdjustmentReasonQueryDto {
    @IsIn(['CREDIT_MEMO', 'DEBIT_MEMO', 'ADVANCE', 'WRITE_OFF'])
    documentType!: 'CREDIT_MEMO' | 'DEBIT_MEMO' | 'ADVANCE' | 'WRITE_OFF'
}

export class UpsertCustomerCompanyAccountDto {
    @IsString()
    @IsNotEmpty()
    companyId!: string

    @IsOptional()
    @IsString()
    @MaxLength(80)
    customerAccountGroup?: string

    @IsOptional()
    @IsString()
    reconciliationAccountId?: string | null

    @IsOptional()
    @IsString()
    paymentTermsId?: string | null

    @IsOptional()
    @IsNumber()
    @Min(0)
    creditLimit?: number | null

    @IsOptional()
    @IsBoolean()
    postingBlocked?: boolean

    @IsOptional()
    @IsBoolean()
    collectionBlocked?: boolean

    @IsOptional()
    @IsBoolean()
    creditBlocked?: boolean

    @IsOptional()
    @IsIn(['ACTIVE', 'INACTIVE'])
    status?: 'ACTIVE' | 'INACTIVE'
}

export class FicoArCustomerAccountQueryDto extends FicoArCompanyQueryDto {
    @IsOptional()
    @IsString()
    @MaxLength(120)
    search?: string

    @IsOptional()
    @IsIn(['ACTIVE', 'INACTIVE', 'UNCONFIGURED'])
    status?: 'ACTIVE' | 'INACTIVE' | 'UNCONFIGURED'

    @IsOptional()
    @IsDateString()
    asOfDate?: string

    @IsOptional()
    @Type(() => Number)
    @IsNumber()
    @Min(1)
    page?: number

    @IsOptional()
    @Type(() => Number)
    @IsNumber()
    @Min(1)
    pageSize?: number
}

export class GenerateFicoArCollectionProposalDto extends FicoArCompanyQueryDto {
    @IsOptional()
    @IsString()
    customerId?: string

    @IsOptional()
    @IsDateString()
    asOfDate?: string

    @IsOptional()
    @IsDateString()
    dueDateFrom?: string

    @IsOptional()
    @IsDateString()
    dueDateTo?: string

    @IsOptional()
    @Type(() => Number)
    @IsNumber()
    @Min(0)
    minOverdueDays?: number

    @IsOptional()
    @IsIn(['CURRENT', '1_30', '31_60', '61_90', 'OVER_90'])
    agingBucket?: 'CURRENT' | '1_30' | '31_60' | '61_90' | 'OVER_90'

    @IsOptional()
    @Type(() => Number)
    @IsNumber()
    @Min(0.0001)
    minOutstandingAmount?: number

    @IsOptional()
    @IsDateString()
    expectedCollectionDate?: string

    @IsOptional()
    @IsString()
    @MaxLength(1000)
    remarks?: string

    @IsOptional()
    @IsArray()
    @IsString({ each: true })
    openItemIds?: string[]
}

export class UpdateFicoArCollectionProposalDto extends FicoArCompanyQueryDto {
    @IsOptional()
    @IsIn([
        'PENDING',
        'FOLLOWED_UP',
        'PROMISED_PAYMENT',
        'PARTIALLY_COLLECTED',
        'COLLECTED',
        'CANCELLED',
    ])
    status?:
        | 'PENDING'
        | 'FOLLOWED_UP'
        | 'PROMISED_PAYMENT'
        | 'PARTIALLY_COLLECTED'
        | 'COLLECTED'
        | 'CANCELLED'

    @IsOptional()
    @IsDateString()
    followUpDate?: string

    @IsOptional()
    @IsDateString()
    expectedCollectionDate?: string

    @IsOptional()
    @IsNumber()
    @Min(0)
    promisedAmount?: number

    @IsOptional()
    @IsString()
    @MaxLength(1000)
    remarks?: string

    @IsOptional()
    @IsString()
    assignedUserId?: string

    @IsOptional()
    @IsString()
    @MaxLength(500)
    cancelReason?: string

    @IsOptional()
    @IsArray()
    @ValidateNested({ each: true })
    @Type(() => FicoArCollectionProposalLineUpdateDto)
    lines?: FicoArCollectionProposalLineUpdateDto[]
}

export class FicoArCollectionProposalLineUpdateDto {
    @IsString()
    @IsNotEmpty()
    openItemId!: string

    @IsOptional()
    @IsBoolean()
    included?: boolean

    @IsOptional()
    @IsNumber()
    @Min(0.0001)
    proposedAmount?: number
}

export class FicoArCollectionProposalQueryDto extends FicoArCompanyQueryDto {
    @IsOptional()
    @IsString()
    customerId?: string

    @IsOptional()
    @IsString()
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
    pageSize?: number
}

export class FicoArClearingAllocationDto {
    @IsString()
    @IsNotEmpty()
    debitOpenItemId!: string

    @IsString()
    @IsNotEmpty()
    creditOpenItemId!: string

    @IsNumber()
    @Min(0.0001)
    amount!: number
}

/** Nets a customer credit / advance / unapplied receipt against receivable open items. */
export class CreateFicoArClearingDto extends FicoArCompanyQueryDto {
    @IsString()
    @IsNotEmpty()
    customerId!: string

    @IsDateString()
    clearingDate!: string

    @IsString()
    @IsNotEmpty()
    @MaxLength(3)
    currencyCode!: string

    @IsOptional()
    @IsIn(['CUSTOMER_PAYMENT', 'MARKETPLACE_SETTLEMENT', 'CREDIT_MEMO', 'WRITE_OFF', 'AUTHORIZED_ADJUSTMENT'])
    reasonCode?: 'CUSTOMER_PAYMENT' | 'MARKETPLACE_SETTLEMENT' | 'CREDIT_MEMO' | 'WRITE_OFF' | 'AUTHORIZED_ADJUSTMENT'

    @IsOptional()
    @IsString()
    @MaxLength(500)
    reasonDetail?: string

    @IsOptional()
    @IsString()
    @MaxLength(160)
    reference?: string

    @IsOptional()
    @IsString()
    @MaxLength(240)
    idempotencyKey?: string

    @IsArray()
    @ArrayMinSize(1)
    @ValidateNested({ each: true })
    @Type(() => FicoArClearingAllocationDto)
    allocations!: FicoArClearingAllocationDto[]
}

export class ReverseFicoArDocumentDto extends FicoArCompanyQueryDto {
    @IsString()
    @IsNotEmpty()
    @MaxLength(500)
    reason!: string

    @IsOptional()
    @IsDateString()
    postingDate?: string
}

export class FicoArClearingQueryDto extends FicoArCompanyQueryDto {
    @IsOptional()
    @IsString()
    customerId?: string

    @IsOptional()
    @IsString()
    status?: string
}
