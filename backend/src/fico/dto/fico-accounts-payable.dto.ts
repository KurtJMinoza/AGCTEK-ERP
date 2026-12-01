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

export class FicoApCompanyQueryDto {
    @IsString()
    @IsNotEmpty()
    companyId!: string
}

export class UpsertSupplierCompanyAccountDto {
    @IsString()
    @IsNotEmpty()
    companyId!: string

    @IsOptional()
    @IsString()
    @MaxLength(80)
    supplierAccountGroup?: string

    @IsOptional()
    @IsString()
    reconciliationAccountId?: string | null

    @IsOptional()
    @IsString()
    paymentTermsId?: string | null

    @IsOptional()
    @IsString()
    @MaxLength(80)
    defaultPaymentMethodCode?: string | null

    @IsOptional()
    @IsString()
    @MaxLength(3)
    transactionCurrencyCode?: string | null

    @IsOptional()
    @IsString()
    defaultPurchaseTaxCodeId?: string | null

    @IsOptional()
    @IsString()
    withholdingTaxCodeId?: string | null

    @IsOptional()
    @IsString()
    taxIdentificationNumber?: string | null

    @IsOptional()
    @IsString()
    taxClassification?: string | null

    @IsOptional()
    @IsNumber()
    @Min(0)
    invoiceToleranceAmount?: number | null

    @IsOptional()
    @IsNumber()
    @Min(0)
    invoiceTolerancePercent?: number | null

    @IsOptional()
    @IsString()
    @MaxLength(40)
    invoiceToleranceGroup?: string | null

    @IsOptional()
    @IsBoolean()
    vatApplicable?: boolean

    @IsOptional()
    @IsString()
    @MaxLength(80)
    financialClassification?: string | null

    @IsOptional()
    @IsBoolean()
    postingBlocked?: boolean

    @IsOptional()
    @IsBoolean()
    paymentBlocked?: boolean

    @IsOptional()
    @IsString()
    alternativePayeeSupplierId?: string | null

    @IsOptional()
    @IsBoolean()
    alternativePayeeAuthorized?: boolean

    @IsOptional()
    @IsIn(['ACTIVE', 'INACTIVE'])
    status?: 'ACTIVE' | 'INACTIVE'
}

export class UpsertSupplierBankApprovalDto extends FicoApCompanyQueryDto {
    @IsOptional()
    @IsIn(['ACTIVE', 'INACTIVE', 'REVOKED'])
    status?: 'ACTIVE' | 'INACTIVE' | 'REVOKED'

    @IsOptional()
    @IsBoolean()
    isDefault?: boolean

    @IsOptional()
    @IsString()
    remarks?: string

    @IsOptional()
    @IsIn(['UNVERIFIED', 'VERIFIED', 'REJECTED'])
    verificationStatus?: 'UNVERIFIED' | 'VERIFIED' | 'REJECTED'

    @IsOptional()
    @IsString()
    verifiedBy?: string | null

    @IsOptional()
    @IsDateString()
    verifiedAt?: string | null

    @IsOptional()
    @IsDateString()
    effectiveFrom?: string | null
}

export class ChangeFicoApDueDateDto extends FicoApCompanyQueryDto {
    @IsDateString()
    dueDate!: string

    @IsString()
    @IsNotEmpty()
    @MaxLength(500)
    reason!: string
}

export class FicoApOpenItemQueryDto extends FicoApCompanyQueryDto {
    @IsOptional()
    @IsString()
    supplierId?: string

    @IsOptional()
    @IsString()
    branchId?: string

    @IsOptional()
    @IsString()
    currencyCode?: string

    /**
     * OPEN | PARTIALLY_CLEARED | CLEARED | REVERSED | ALL
     * Comma-separated lists are accepted (e.g. OPEN,PARTIALLY_CLEARED).
     */
    @IsOptional()
    @IsString()
    status?: string

    @IsOptional()
    @IsBoolean()
    @Transform(({ value }) => value === true || value === 'true')
    overdueOnly?: boolean

    @IsOptional()
    @IsBoolean()
    @Transform(({ value }) => value === true || value === 'true')
    paymentBlocked?: boolean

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
    @IsDateString()
    postingDateFrom?: string

    @IsOptional()
    @IsDateString()
    postingDateTo?: string
}

export class FicoApStatementQueryDto extends FicoApCompanyQueryDto {
    @IsString()
    @IsNotEmpty()
    supplierId!: string

    @IsOptional()
    @IsDateString()
    fromDate?: string

    @IsOptional()
    @IsDateString()
    toDate?: string
}

export class FicoApDashboardQueryDto extends FicoApCompanyQueryDto {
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

/** Non-PO and expense supplier invoices posted directly in FICO (no MM procurement document). */
export class CreateFicoApDirectInvoiceDto extends FicoApCompanyQueryDto {
    @IsString()
    @IsNotEmpty()
    supplierId!: string

    @IsIn(['EXPENSE_INVOICE', 'NON_PO_INVOICE'])
    invoiceKind!: 'EXPENSE_INVOICE' | 'NON_PO_INVOICE'

    @IsString()
    @IsNotEmpty()
    @MaxLength(160)
    supplierInvoiceNumber!: string

    @IsDateString()
    documentDate!: string

    @IsDateString()
    postingDate!: string

    @IsOptional()
    @IsDateString()
    baselineDate?: string

    @IsOptional()
    @IsDateString()
    dueDate?: string

    @IsString()
    @IsNotEmpty()
    @MaxLength(3)
    currencyCode!: string

    @IsNumber()
    @Min(0.0001)
    grossAmount!: number

    @IsOptional()
    @IsNumber()
    @Min(0)
    taxAmount?: number

    @IsOptional()
    @IsString()
    taxCodeId?: string

    @IsOptional()
    @IsString()
    withholdingTaxCodeId?: string

    @IsOptional()
    @IsBoolean()
    paymentBlocked?: boolean

    @IsOptional()
    @IsString()
    @MaxLength(500)
    reason?: string

    @IsOptional()
    @IsString()
    @MaxLength(240)
    idempotencyKey?: string
}

export class FicoApPaymentAllocationDto {
    @IsString()
    @IsNotEmpty()
    openItemId!: string

    @IsNumber()
    @Min(0.0001)
    amount!: number

    /**
     * PARTIAL — leave remainder on the same open item.
     * RESIDUAL_ITEM — close original and create a residual open item for the remainder.
     * FULL — allocate the entire remaining open amount (inferred when amount equals open).
     */
    @IsOptional()
    @IsIn(['FULL', 'PARTIAL', 'RESIDUAL_ITEM'])
    allocationMode?: 'FULL' | 'PARTIAL' | 'RESIDUAL_ITEM'
}

export class CreateFicoApPaymentDto extends FicoApCompanyQueryDto {
    @IsString()
    @IsNotEmpty()
    supplierId!: string

    @IsDateString()
    paymentDate!: string

    @IsOptional()
    @IsDateString()
    postingDate?: string

    @IsString()
    @IsNotEmpty()
    @MaxLength(3)
    currencyCode!: string

    @IsOptional()
    @IsNumber()
    @Min(0.00000001)
    exchangeRate?: number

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
    branchId?: string

    @IsOptional()
    @IsString()
    supplierBankApprovalId?: string

    @IsOptional()
    @IsString()
    @MaxLength(160)
    paymentReference?: string

    @IsOptional()
    @IsString()
    @MaxLength(160)
    bankTransactionReference?: string

    @IsOptional()
    @IsString()
    @MaxLength(80)
    checkNumber?: string

    @IsOptional()
    @IsString()
    @MaxLength(160)
    externalPaymentReference?: string

    @IsOptional()
    @IsNumber()
    @Min(0)
    withholdingAmount?: number

    @IsOptional()
    @IsNumber()
    @Min(0)
    discountAmount?: number

    /**
     * Explicit authorized excess over invoice allocations.
     * Posted as supplier advance / on-account — never as negative open item.
     */
    @IsOptional()
    @IsNumber()
    @Min(0.0001)
    onAccountAmount?: number

    /** When true, create DRAFT payment + PLANNED allocations with no journal. */
    @IsOptional()
    @IsBoolean()
    draftOnly?: boolean

    /** Post an existing approved draft in place (Phase 12). */
    @IsOptional()
    @IsString()
    draftPaymentId?: string

    /** Client retry key. When omitted, the exact allocation payload is used. */
    @IsOptional()
    @IsString()
    @MaxLength(240)
    idempotencyKey?: string

    /** Optional Phase 10 payment proposal provenance (no posting effect by itself). */
    @IsOptional()
    @IsString()
    paymentProposalId?: string

    @IsArray()
    @ArrayMinSize(1)
    @ValidateNested({ each: true })
    @Type(() => FicoApPaymentAllocationDto)
    allocations!: FicoApPaymentAllocationDto[]
}

export class MatchApPaymentBankStatementDto extends FicoApCompanyQueryDto {
    @IsString()
    @IsNotEmpty()
    bankStatementLineId!: string

    @IsOptional()
    @IsString()
    treasuryAccountId?: string
}

/** AP-originated document types that must create an immutable supplier open item. */
export class CreateFicoApAdjustmentDto extends FicoApCompanyQueryDto {
    @IsIn(['CREDIT_MEMO', 'DEBIT_ADJUSTMENT', 'ADVANCE'])
    documentType!: 'CREDIT_MEMO' | 'DEBIT_ADJUSTMENT' | 'ADVANCE'

    @IsString()
    @IsNotEmpty()
    supplierId!: string

    @IsDateString()
    documentDate!: string

    @IsDateString()
    postingDate!: string

    @IsOptional()
    @IsDateString()
    baselineDate?: string

    @IsOptional()
    @IsDateString()
    dueDate?: string

    @IsString()
    @IsNotEmpty()
    @MaxLength(3)
    currencyCode!: string

    /**
     * Net amount before purchase tax (Phase 14).
     * Liability / open-item amount = amount + taxAmount (when tax applied).
     */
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

    /**
     * Phase 14 reason catalog (required for CREDIT_MEMO / DEBIT_ADJUSTMENT):
     * RETURNED_GOODS | OVERBILLING | PRICE_CORRECTION | SUPPLIER_DISCOUNT |
     * TAX_CORRECTION | SERVICE_CANCELLATION | OTHER | ADDITIONAL_CHARGE
     */
    @IsOptional()
    @IsString()
    @MaxLength(40)
    reasonCode?: string

    /**
     * SUPPLIER_CREDIT_MEMO | BUYER_DEBIT_MEMO | SUPPLIER_ADDITIONAL_CHARGE
     * Buyer debit memos must use CREDIT_MEMO documentType (liability reduction).
     */
    @IsOptional()
    @IsIn(['SUPPLIER_CREDIT_MEMO', 'BUYER_DEBIT_MEMO', 'SUPPLIER_ADDITIONAL_CHARGE'])
    memoOrigin?: 'SUPPLIER_CREDIT_MEMO' | 'BUYER_DEBIT_MEMO' | 'SUPPLIER_ADDITIONAL_CHARGE'

    /** Free-text detail (required for OTHER / TAX_CORRECTION / ADDITIONAL_CHARGE). */
    @IsOptional()
    @IsString()
    @MaxLength(500)
    reason?: string

    /** Original AP invoice / liability document when applicable. */
    @IsOptional()
    @IsString()
    referencedDocumentId?: string

    /** Posted MM supplier return — required for RETURNED_GOODS (inventory already reduced). */
    @IsOptional()
    @IsString()
    supplierReturnId?: string

    /**
     * When amount exceeds eligible residual on the referenced invoice, require a
     * separately approved override (approver must differ from poster).
     */
    @IsOptional()
    @IsBoolean()
    overrideEligible?: boolean

    @IsOptional()
    @IsString()
    @MaxLength(120)
    overrideEligibleApprovedBy?: string

    @IsOptional()
    @IsString()
    @MaxLength(500)
    overrideEligibleReason?: string

    @IsOptional()
    @IsBoolean()
    paymentBlocked?: boolean

    /** Required for advances when the approved bank determination is dimensioned by method. */
    @IsOptional()
    @IsString()
    @MaxLength(80)
    paymentMethodCode?: string

    @IsOptional()
    @IsString()
    bankAccountId?: string

    @IsOptional()
    @IsString()
    @MaxLength(240)
    idempotencyKey?: string
}

export class UploadFicoApDocumentAttachmentDto {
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

export class FicoApClearingAllocationDto {
    @IsString()
    @IsNotEmpty()
    debitOpenItemId!: string

    @IsString()
    @IsNotEmpty()
    creditOpenItemId!: string

    @IsNumber()
    @Min(0.0001)
    amount!: number

    @IsOptional()
    @IsIn(['FULL', 'PARTIAL', 'RESIDUAL_ITEM'])
    allocationMode?: 'FULL' | 'PARTIAL' | 'RESIDUAL_ITEM'
}

/** Clears a supplier credit memo or advance against one or more supplier liabilities. */
export class CreateFicoApClearingDto extends FicoApCompanyQueryDto {
    @IsString()
    @IsNotEmpty()
    supplierId!: string

    @IsDateString()
    clearingDate!: string

    @IsString()
    @IsNotEmpty()
    @MaxLength(3)
    currencyCode!: string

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
    @Type(() => FicoApClearingAllocationDto)
    allocations!: FicoApClearingAllocationDto[]
}

export class CreateFicoApHistoricalMigrationRunDto extends FicoApCompanyQueryDto {
    @IsOptional()
    @IsDateString()
    fromDate?: string

    @IsOptional()
    @IsDateString()
    toDate?: string
}

/** One supplier payable balance in an approved, controlled AP migration run. */
export class CreateFicoApHistoricalBalanceDto extends FicoApCompanyQueryDto {
    @IsString()
    @IsNotEmpty()
    supplierId!: string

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

    @IsNumber()
    @Min(0.0001)
    amount!: number

    @IsString()
    @IsNotEmpty()
    @MaxLength(160)
    referenceNumber!: string

    @IsOptional()
    @IsBoolean()
    paymentBlocked?: boolean

    @IsOptional()
    @IsString()
    @MaxLength(240)
    idempotencyKey?: string
}

export class ReverseFicoApDocumentDto extends FicoApCompanyQueryDto {
    @IsString()
    @IsNotEmpty()
    @MaxLength(500)
    reason!: string

    @IsOptional()
    @IsDateString()
    postingDate?: string
}

export class FicoApDocumentQueryDto extends FicoApCompanyQueryDto {
    @IsOptional()
    @IsString()
    supplierId?: string

    @IsOptional()
    @IsString()
    documentType?: string

    @IsOptional()
    @IsString()
    status?: string

    @IsOptional()
    @IsString()
    search?: string
}

export class FicoApPaymentQueryDto extends FicoApCompanyQueryDto {
    @IsOptional()
    @IsString()
    supplierId?: string

    @IsOptional()
    @IsString()
    status?: string
}

export class FicoApClearingQueryDto extends FicoApCompanyQueryDto {
    @IsOptional()
    @IsString()
    supplierId?: string

    @IsOptional()
    @IsString()
    status?: string
}

export class SetFicoApPaymentBlockDto extends FicoApCompanyQueryDto {
    @IsBoolean()
    blocked!: boolean

    @IsOptional()
    @IsString()
    @MaxLength(500)
    reason?: string
}
