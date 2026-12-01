import {
    IsString,
    IsNotEmpty,
    IsOptional,
    IsNumber,
    IsArray,
    ValidateNested,
    IsDateString,
    IsBoolean,
    IsIn,
    Min,
    MaxLength,
} from 'class-validator'
import { Type } from 'class-transformer'

export const SUPPLIER_INVOICE_TYPES = [
    'PO_BASED',
    'GR_BASED',
    'SERVICE',
    'EXPENSE',
    'ASSET',
    'FREIGHT',
    'PARTIAL',
    'SUBSEQUENT_DEBIT',
    'CREDIT_MEMO',
] as const

export const SUPPLIER_INVOICE_MATCHING_MODES = ['THREE_WAY', 'TWO_WAY'] as const

export const SUPPLIER_INVOICE_ATTACHMENT_TYPES = [
    'SUPPLIER_INVOICE',
    'DELIVERY_RECEIPT',
    'PURCHASE_ORDER',
    'GOODS_RECEIPT',
    'SERVICE_ACCEPTANCE',
    'BILLING_STATEMENT',
    'OTHER',
] as const

export class InvoiceLineReceiptDto {
    @IsString()
    @IsNotEmpty()
    goodsReceiptLineId!: string

    @IsNumber()
    @Min(0.000001)
    allocatedQuantity!: number
}

export class CreateSupplierInvoiceLineDto {
    @IsString()
    @IsNotEmpty()
    materialId!: string

    @IsString()
    @IsNotEmpty()
    purchaseOrderLineId!: string

    @IsString()
    @IsNotEmpty()
    uomId!: string

    @IsOptional()
    @IsString()
    @MaxLength(500)
    description?: string

    @IsNumber()
    @Min(0.000001)
    invoicedQuantity!: number

    @IsNumber()
    @Min(0)
    unitPrice!: number

    @IsOptional()
    @IsNumber()
    @Min(0)
    discountAmount?: number

    @IsOptional()
    @IsNumber()
    @Min(0)
    taxAmount?: number

    @IsOptional()
    @IsString()
    taxCodeId?: string

    @IsOptional()
    @IsIn(['EXPENSE', 'ASSET', 'INVENTORY', 'SERVICE', 'FREIGHT', 'OTHER'])
    expenseClassification?: string

    @IsOptional()
    @IsString()
    @MaxLength(64)
    costCenterCode?: string

    @IsOptional()
    @IsString()
    @MaxLength(64)
    profitCenterCode?: string

    @IsOptional()
    @IsString()
    @MaxLength(64)
    projectCode?: string

    @IsOptional()
    @IsString()
    remarks?: string

    @IsOptional()
    @IsArray()
    @ValidateNested({ each: true })
    @Type(() => InvoiceLineReceiptDto)
    receipts?: InvoiceLineReceiptDto[]
}

export class CreateSupplierInvoiceDto {
    @IsString()
    @IsNotEmpty()
    companyId!: string

    @IsOptional()
    @IsString()
    branchId?: string

    @IsString()
    @IsNotEmpty()
    supplierId!: string

    @IsString()
    @IsNotEmpty()
    purchaseOrderId!: string

    @IsString()
    @IsNotEmpty()
    @MaxLength(160)
    supplierInvoiceReference!: string

    @IsOptional()
    @IsIn([...SUPPLIER_INVOICE_TYPES])
    invoiceType?: (typeof SUPPLIER_INVOICE_TYPES)[number]

    @IsOptional()
    @IsIn([...SUPPLIER_INVOICE_MATCHING_MODES])
    matchingMode?: (typeof SUPPLIER_INVOICE_MATCHING_MODES)[number]

    @IsOptional()
    @IsString()
    currencyId?: string

    @IsOptional()
    @IsNumber()
    @Min(0)
    exchangeRate?: number

    @IsDateString()
    invoiceDate!: string

    @IsOptional()
    @IsDateString()
    documentDate?: string

    @IsOptional()
    @IsDateString()
    postingDate?: string

    @IsOptional()
    @IsDateString()
    baselineDate?: string

    @IsOptional()
    @IsDateString()
    dueDate?: string

    @IsOptional()
    @IsString()
    paymentTermsId?: string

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
    @IsNumber()
    @Min(0)
    taxAmount?: number

    @IsOptional()
    @IsNumber()
    @Min(0)
    discountAmount?: number

    @IsOptional()
    @IsString()
    @MaxLength(500)
    description?: string

    @IsOptional()
    @IsString()
    @MaxLength(160)
    externalReference?: string

    @IsOptional()
    @IsString()
    createdBy?: string

    @IsOptional()
    @IsString()
    remarks?: string

    /** Authorized duplicate of an existing supplier reference. */
    @IsOptional()
    @IsBoolean()
    allowDuplicateReference?: boolean

    @IsOptional()
    @IsString()
    @MaxLength(500)
    duplicateOverrideReason?: string

    @IsArray()
    @ValidateNested({ each: true })
    @Type(() => CreateSupplierInvoiceLineDto)
    lines!: CreateSupplierInvoiceLineDto[]
}

export class UpdateSupplierInvoiceDto {
    @IsOptional()
    @IsString()
    @MaxLength(160)
    supplierInvoiceReference?: string

    @IsOptional()
    @IsIn([...SUPPLIER_INVOICE_TYPES])
    invoiceType?: (typeof SUPPLIER_INVOICE_TYPES)[number]

    @IsOptional()
    @IsIn([...SUPPLIER_INVOICE_MATCHING_MODES])
    matchingMode?: (typeof SUPPLIER_INVOICE_MATCHING_MODES)[number]

    @IsOptional()
    @IsDateString()
    invoiceDate?: string

    @IsOptional()
    @IsDateString()
    documentDate?: string

    @IsOptional()
    @IsDateString()
    postingDate?: string

    @IsOptional()
    @IsDateString()
    baselineDate?: string

    @IsOptional()
    @IsDateString()
    dueDate?: string

    @IsOptional()
    @IsString()
    taxCodeId?: string | null

    @IsOptional()
    @IsString()
    withholdingTaxCodeId?: string | null

    @IsOptional()
    @IsBoolean()
    paymentBlocked?: boolean

    @IsOptional()
    @IsNumber()
    @Min(0)
    taxAmount?: number

    @IsOptional()
    @IsNumber()
    @Min(0)
    discountAmount?: number

    @IsOptional()
    @IsString()
    @MaxLength(500)
    description?: string

    @IsOptional()
    @IsString()
    @MaxLength(160)
    externalReference?: string

    @IsOptional()
    @IsString()
    remarks?: string

    @IsOptional()
    @IsString()
    currencyId?: string

    @IsOptional()
    @IsBoolean()
    allowDuplicateReference?: boolean

    @IsOptional()
    @IsString()
    @MaxLength(500)
    duplicateOverrideReason?: string

    @IsOptional()
    @IsArray()
    @ValidateNested({ each: true })
    @Type(() => CreateSupplierInvoiceLineDto)
    lines?: CreateSupplierInvoiceLineDto[]
}

export class SupplierInvoiceQueryDto {
    @IsOptional()
    @IsString()
    companyId?: string

    @IsOptional()
    @IsString()
    supplierId?: string

    @IsOptional()
    @IsString()
    purchaseOrderId?: string

    @IsOptional()
    @IsString()
    status?: string

    @IsOptional()
    @IsString()
    lifecycleStatus?: string

    @IsOptional()
    @IsString()
    matchingStatus?: string

    @IsOptional()
    @IsString()
    search?: string

    @IsOptional()
    @Type(() => Number)
    @IsNumber()
    page?: number

    @IsOptional()
    @Type(() => Number)
    @IsNumber()
    limit?: number
}

export class ApproveInvoiceDto {
    @IsOptional()
    @IsString()
    approvedBy?: string
}

export class UploadSupplierInvoiceAttachmentDto {
    @IsString()
    @IsNotEmpty()
    fileName!: string

    @IsString()
    @IsNotEmpty()
    contentBase64!: string

    @IsOptional()
    @IsString()
    mimeType?: string

    @IsOptional()
    @IsIn([...SUPPLIER_INVOICE_ATTACHMENT_TYPES])
    documentType?: (typeof SUPPLIER_INVOICE_ATTACHMENT_TYPES)[number]
}

export class MatchExceptionQueryDto {
    @IsOptional()
    @IsString()
    companyId?: string

    @IsOptional()
    @IsString()
    invoiceId?: string

    @IsOptional()
    @IsString()
    status?: string

    @IsOptional()
    @IsString()
    varianceType?: string

    @IsOptional()
    @Type(() => Number)
    @IsNumber()
    page?: number

    @IsOptional()
    @Type(() => Number)
    @IsNumber()
    limit?: number
}

export class ResolveExceptionDto {
    @IsOptional()
    @IsString()
    resolvedBy?: string

    @IsOptional()
    @IsString()
    @MaxLength(500)
    resolutionNote?: string
}

export class UpsertMatchToleranceDto {
    @IsString()
    @IsNotEmpty()
    companyId!: string

    @IsOptional()
    @IsNumber()
    @Min(0)
    overDeliveryPct?: number

    @IsOptional()
    @IsNumber()
    @Min(0)
    underDeliveryPct?: number

    @IsOptional()
    @IsNumber()
    @Min(0)
    priceTolerancePct?: number

    @IsOptional()
    @IsNumber()
    @Min(0)
    quantityTolerancePct?: number

    @IsOptional()
    @IsNumber()
    @Min(0)
    absoluteToleranceAmount?: number

    @IsOptional()
    @IsNumber()
    @Min(0)
    taxTolerancePct?: number

    @IsOptional()
    @IsNumber()
    @Min(0)
    freightToleranceAmount?: number

    @IsOptional()
    @IsNumber()
    @Min(0)
    roundingToleranceAmount?: number

    @IsOptional()
    @IsString()
    @MaxLength(40)
    toleranceGroup?: string

    @IsOptional()
    @IsBoolean()
    requireApprovalOutsideTolerance?: boolean
}
