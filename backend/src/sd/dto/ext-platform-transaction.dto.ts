import {
    ArrayMaxSize,
    ArrayMinSize,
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
    MaxLength,
    Min,
    ValidateNested,
} from 'class-validator'
import { Transform, Type } from 'class-transformer'
import { SD_SALE_TAX_POLICIES } from '../sd-sale-tax-policy'

const trim = ({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value

// ── Sales Source CRUD ──

export class CreateSalesSourceDto {
    @IsString()
    @IsNotEmpty()
    @MaxLength(30)
    @Transform(trim)
    code!: string

    @IsString()
    @IsNotEmpty()
    @MaxLength(100)
    @Transform(trim)
    name!: string

    @IsOptional()
    @IsString()
    @MaxLength(500)
    description?: string

    @IsOptional()
    @IsString()
    @MaxLength(30)
    badgeColor?: string

    @IsOptional()
    @IsIn(['ON_SHIPMENT', 'ON_DELIVERY', 'ON_COMPLETION'])
    revenueRecognitionPolicy?: 'ON_SHIPMENT' | 'ON_DELIVERY' | 'ON_COMPLETION'

    /** Whether the marketplace payout right is unconditional at revenue recognition. */
    @IsOptional()
    @IsIn(['UNCONDITIONAL_AT_REVENUE', 'CONDITIONAL'])
    paymentEntitlementPolicy?: 'UNCONDITIONAL_AT_REVENUE' | 'CONDITIONAL'
}

export class UpdateSalesSourceDto {
    @IsOptional()
    @IsString()
    @IsNotEmpty()
    @MaxLength(100)
    @Transform(trim)
    name?: string

    @IsOptional()
    @IsString()
    @MaxLength(500)
    description?: string

    @IsOptional()
    @IsString()
    @MaxLength(30)
    badgeColor?: string

    @IsOptional()
    @IsBoolean()
    isActive?: boolean

    @IsOptional()
    @IsInt()
    sortOrder?: number

    /** FOLLOW_MATERIAL (default) or NON_VAT_OUTPUT for this marketplace channel. */
    @IsOptional()
    @IsIn(SD_SALE_TAX_POLICIES)
    saleTaxPolicy?: (typeof SD_SALE_TAX_POLICIES)[number]

    /** ON_SHIPMENT | ON_DELIVERY (default) | ON_COMPLETION */
    @IsOptional()
    @IsIn(['ON_SHIPMENT', 'ON_DELIVERY', 'ON_COMPLETION'])
    revenueRecognitionPolicy?: 'ON_SHIPMENT' | 'ON_DELIVERY' | 'ON_COMPLETION'

    /** CONDITIONAL uses the configured contract-asset account until entitlement is unconditional. */
    @IsOptional()
    @IsIn(['UNCONDITIONAL_AT_REVENUE', 'CONDITIONAL'])
    paymentEntitlementPolicy?: 'UNCONDITIONAL_AT_REVENUE' | 'CONDITIONAL'
}

// ── Ext Platform Transaction CRUD ──

/** A sold SD Product Catalog item; the MM material is resolved server-side. */
export class ExtPlatformTransactionLineDto {
    @IsString()
    @IsNotEmpty()
    productId!: string

    /** Required for VARIABLE products (the sold option combination). */
    @IsOptional()
    @IsString()
    variantId?: string

    @IsNumber()
    @Min(0.0001)
    quantity!: number

    @IsOptional()
    @IsString()
    uomId?: string

    /** Omit to use active platform pricing, then the catalog SRP. */
    @IsOptional()
    @IsNumber()
    @Min(0)
    unitPrice?: number

    /** Optional legacy audit note for an explicit manual price. */
    @IsOptional()
    @IsString()
    @MaxLength(500)
    @Transform(trim)
    manualOverrideReason?: string

    @IsOptional()
    @IsNumber()
    @Min(0)
    discount?: number

    @IsOptional()
    @IsString()
    description?: string

    @IsOptional()
    @IsString()
    @MaxLength(80)
    @Transform(trim)
    batchNumber?: string

    @IsOptional()
    @IsString()
    @MaxLength(80)
    @Transform(trim)
    lotNumber?: string

    /** Calendar expiry (YYYY-MM-DD); overrides MM batch when set. */
    @IsOptional()
    @IsDateString()
    expiryDate?: string
}

export class CreateExtPlatformTransactionDto {
    @IsString()
    @IsNotEmpty()
    salesSourceId!: string

    @IsOptional()
    @IsString()
    shopId?: string

    @IsOptional()
    @IsString()
    @MaxLength(200)
    @Transform(trim)
    externalPlatformName?: string

    @IsOptional()
    @IsString()
    @MaxLength(200)
    @Transform(trim)
    externalOrderRef?: string

    @IsString()
    @IsNotEmpty()
    transactionDate!: string

    @IsString()
    @IsNotEmpty()
    companyId!: string

    @IsOptional()
    @IsString()
    branchId?: string

    @IsOptional()
    @IsString()
    warehouseId?: string

    @IsOptional()
    @IsString()
    customerId?: string

    @IsOptional()
    @IsString()
    @MaxLength(200)
    @Transform(trim)
    customerName?: string

    @IsOptional()
    @IsString()
    @MaxLength(10)
    currency?: string

    @IsOptional()
    @IsString()
    @MaxLength(100)
    paymentMethod?: string

    @IsOptional()
    @IsString()
    @MaxLength(200)
    @Transform(trim)
    settlementReference?: string

    @IsOptional()
    @IsNumber()
    @Min(0)
    platformFees?: number

    @IsOptional()
    @IsString()
    @MaxLength(2000)
    remarks?: string

    @IsOptional()
    @IsBoolean()
    isCompanyInventory?: boolean

    @IsArray()
    @ArrayMinSize(1)
    @ValidateNested({ each: true })
    @Type(() => ExtPlatformTransactionLineDto)
    lines!: ExtPlatformTransactionLineDto[]

    @IsOptional()
    @IsString()
    createdBy?: string
}

export class UpdateExtPlatformTransactionDto {
    @IsOptional()
    @IsString()
    salesSourceId?: string

    @IsOptional()
    @IsString()
    shopId?: string

    @IsOptional()
    @IsString()
    @MaxLength(200)
    @Transform(trim)
    externalPlatformName?: string

    @IsOptional()
    @IsString()
    @MaxLength(200)
    @Transform(trim)
    externalOrderRef?: string

    @IsOptional()
    @IsString()
    transactionDate?: string

    @IsOptional()
    @IsString()
    branchId?: string

    @IsOptional()
    @IsString()
    warehouseId?: string

    @IsOptional()
    @IsString()
    customerId?: string

    @IsOptional()
    @IsString()
    @MaxLength(200)
    @Transform(trim)
    customerName?: string

    @IsOptional()
    @IsString()
    @MaxLength(100)
    paymentMethod?: string

    @IsOptional()
    @IsString()
    @MaxLength(200)
    @Transform(trim)
    settlementReference?: string

    @IsOptional()
    @IsNumber()
    @Min(0)
    platformFees?: number

    @IsOptional()
    @IsString()
    @MaxLength(2000)
    remarks?: string

    @IsOptional()
    @IsBoolean()
    isCompanyInventory?: boolean

    @IsOptional()
    @IsArray()
    @ValidateNested({ each: true })
    @Type(() => ExtPlatformTransactionLineDto)
    lines?: ExtPlatformTransactionLineDto[]

    @IsOptional()
    @IsString()
    updatedBy?: string
}

export class ExtPlatformStockItemDto {
    @IsString()
    @IsNotEmpty()
    productId!: string

    @IsOptional()
    @IsString()
    variantId?: string
}

/** Live MM availability of catalog items for the entry form. */
export class ExtPlatformStockQueryDto {
    @IsOptional()
    @IsString()
    companyId?: string

    @IsOptional()
    @IsString()
    branchId?: string

    @IsOptional()
    @IsString()
    warehouseId?: string

    @IsArray()
    @ArrayMinSize(1)
    @ArrayMaxSize(2000)
    @ValidateNested({ each: true })
    @Type(() => ExtPlatformStockItemDto)
    items!: ExtPlatformStockItemDto[]
}

/** Tax determination dry-run for the entry form; nothing is persisted. */
export class PreviewExtPlatformTransactionDto {
    @IsString()
    @IsNotEmpty()
    companyId!: string

    @IsOptional()
    @IsString()
    salesSourceId?: string

    @IsOptional()
    @IsString()
    shopId?: string

    /** Company-owned stock is limited by MM availability; third-party stock is not. */
    @IsOptional()
    @IsBoolean()
    isCompanyInventory?: boolean

    @IsOptional()
    @IsString()
    branchId?: string

    @IsOptional()
    @IsString()
    warehouseId?: string

    @IsString()
    @IsNotEmpty()
    transactionDate!: string

    @IsOptional()
    @IsNumber()
    @Min(0)
    platformFees?: number

    @IsArray()
    @ArrayMinSize(1)
    @ValidateNested({ each: true })
    @Type(() => ExtPlatformTransactionLineDto)
    lines!: ExtPlatformTransactionLineDto[]
}

export const EXT_PLATFORM_REVENUE_POLICIES = [
    'ON_SHIPMENT',
    'ON_DELIVERY',
    'ON_COMPLETION',
] as const
export type ExtPlatformRevenuePolicy =
    (typeof EXT_PLATFORM_REVENUE_POLICIES)[number]

export const EXT_PLATFORM_TX_STATUSES = [
    'DRAFT',
    'CONFIRMED',
    'PICKING',
    'PICKED',
    'PACKING',
    'PACKED',
    'SHIPPED',
    'DELIVERED',
    'COMPLETED',
    'APPROVED',
    'CANCELLED',
] as const
export type ExtPlatformTxStatus = (typeof EXT_PLATFORM_TX_STATUSES)[number]

export const EXT_PLATFORM_FULFILLMENT_STATUSES = [
    'UNFULFILLED',
    'RESERVED',
    'PICKING',
    'PICKED',
    'PACKING',
    'PACKED',
    'PARTIALLY_SHIPPED',
    'READY_FOR_SHIPMENT',
    'SHIPPED',
    'IN_TRANSIT',
    'OUT_FOR_DELIVERY',
    'PARTIALLY_DELIVERED',
    'DELIVERED',
    'DELIVERY_EXCEPTION',
    'RETURNING',
    'RETURNED',
    'COMPLETED',
    'CANCELLED',
] as const
export type ExtPlatformFulfillmentStatus =
    (typeof EXT_PLATFORM_FULFILLMENT_STATUSES)[number]

export class UpdateExtPlatformTransactionStatusDto {
    /** Cancelling a sale is a void: it needs a reason, so it has its own endpoint. */
    @IsIn([
        'CONFIRMED',
        'PICKING',
        'PICKED',
        'PACKING',
        'PACKED',
        'SHIPPED',
        'DELIVERED',
        'COMPLETED',
        'APPROVED',
    ])
    status!: Exclude<ExtPlatformTxStatus, 'DRAFT' | 'CANCELLED'>

    @IsOptional()
    @IsString()
    updatedBy?: string
}

export class ConfirmExtPlatformOrderDto {
    @IsOptional()
    @IsString()
    warehouseId?: string

    @IsOptional()
    @IsBoolean()
    allowPartialReservation?: boolean

    @IsOptional()
    @IsString()
    @MaxLength(500)
    notes?: string
}

export class StartExtPlatformPickingDto {
    @IsOptional()
    @IsString()
    @MaxLength(500)
    notes?: string
}

export class ExtPlatformPickLineDto {
    @IsString()
    @IsNotEmpty()
    lineId!: string

    @IsNumber()
    @Min(0)
    pickedQuantity!: number

    @IsOptional()
    @IsString()
    warehouseId?: string

    @IsOptional()
    @IsString()
    storageBinId?: string

    @IsOptional()
    @IsString()
    batchId?: string

    @IsOptional()
    @IsString()
    @MaxLength(80)
    @Transform(trim)
    batchNumber?: string

    @IsOptional()
    @IsString()
    @MaxLength(80)
    @Transform(trim)
    lotNumber?: string
}

export class RecordExtPlatformPickDto {
    @IsArray()
    @ArrayMinSize(1)
    @ValidateNested({ each: true })
    @Type(() => ExtPlatformPickLineDto)
    lines!: ExtPlatformPickLineDto[]

    @IsOptional()
    @IsBoolean()
    completePicking?: boolean

    @IsOptional()
    @IsString()
    @MaxLength(500)
    notes?: string
}

export class StartExtPlatformPackingDto {
    @IsOptional()
    @IsString()
    @MaxLength(500)
    notes?: string
}

export class ExtPlatformPackLineDto {
    @IsString()
    @IsNotEmpty()
    lineId!: string

    @IsNumber()
    @Min(0)
    packedQuantity!: number
}

export class VerifyExtPlatformPackingDto {
    @IsBoolean()
    verified!: boolean

    @IsOptional()
    @IsString()
    @MaxLength(120)
    @Transform(trim)
    packageReference?: string

    @IsOptional()
    @IsString()
    @MaxLength(500)
    packingNotes?: string

    @IsOptional()
    @IsArray()
    @ValidateNested({ each: true })
    @Type(() => ExtPlatformPackLineDto)
    lines?: ExtPlatformPackLineDto[]
}

/**
 * How the order reaches the customer. The method decides which shipping fields
 * are mandatory — a customer pickup never needs a courier or tracking number.
 */
export const EXT_PLATFORM_FULFILLMENT_METHODS = [
    'PLATFORM_MANAGED',
    'THIRD_PARTY_COURIER',
    'COMPANY_DELIVERY',
    'CUSTOMER_PICKUP',
    'OTHER',
] as const
export type ExtPlatformFulfillmentMethod =
    (typeof EXT_PLATFORM_FULFILLMENT_METHODS)[number]

/** Package + logistics information entered in External Platform Sales. */
export class ExtPlatformDispatchLogisticsDto {
    @IsOptional()
    @IsIn(EXT_PLATFORM_FULFILLMENT_METHODS)
    fulfillmentMethod?: ExtPlatformFulfillmentMethod

    @IsOptional()
    @IsString()
    @MaxLength(120)
    @Transform(trim)
    courierName?: string

    /** SCM Carrier Master id used when fulfillment is THIRD_PARTY_COURIER. */
    @IsOptional()
    @IsString()
    @MaxLength(80)
    @Transform(trim)
    carrierId?: string

    @IsOptional()
    @IsString()
    @MaxLength(120)
    @Transform(trim)
    trackingNumber?: string

    /** Attached shipping label / waybill reference. */
    @IsOptional()
    @IsString()
    @MaxLength(500)
    @Transform(trim)
    shippingLabelRef?: string

    @IsOptional()
    @IsNumber()
    @Min(0)
    weight?: number

    @IsOptional()
    @IsNumber()
    @Min(0)
    length?: number

    @IsOptional()
    @IsNumber()
    @Min(0)
    width?: number

    @IsOptional()
    @IsNumber()
    @Min(0)
    height?: number

    @IsOptional()
    @IsString()
    @MaxLength(200)
    @Transform(trim)
    shipToName?: string

    @IsOptional()
    @IsString()
    @MaxLength(500)
    @Transform(trim)
    shipToAddress?: string
}

/** Marks the packed MM package READY_FOR_DISPATCH and releases it to SCM. */
export class ReadyForDispatchExtPlatformOrderDto extends ExtPlatformDispatchLogisticsDto {
    @IsOptional()
    @IsString()
    @MaxLength(500)
    notes?: string
}

export class ShipExtPlatformOrderDto extends ExtPlatformDispatchLogisticsDto {
    @IsOptional()
    @IsBoolean()
    partialShipment?: boolean

    @IsOptional()
    @IsString()
    @MaxLength(500)
    notes?: string
}

export class DeliverExtPlatformOrderDto {
    @IsOptional()
    @IsString()
    @MaxLength(200)
    @Transform(trim)
    proofOfDeliveryRef?: string

    @IsOptional()
    @IsString()
    @MaxLength(500)
    notes?: string
}

export class CompleteExtPlatformOrderDto {
    @IsOptional()
    @IsString()
    @MaxLength(500)
    notes?: string
}

export class VoidExtPlatformTransactionDto {
    @IsString()
    @IsNotEmpty({ message: 'Enter why the sale is voided.' })
    @MaxLength(500)
    @Transform(trim)
    reason!: string
}

export class ListExtPlatformTransactionsQueryDto {
    @IsOptional()
    @IsString()
    companyId?: string

    @IsOptional()
    @IsString()
    salesSourceId?: string

    @IsOptional()
    @IsString()
    branchId?: string

    @IsOptional()
    @IsIn(EXT_PLATFORM_TX_STATUSES)
    status?: ExtPlatformTxStatus

    @IsOptional()
    @IsIn(EXT_PLATFORM_FULFILLMENT_STATUSES)
    fulfillmentStatus?: ExtPlatformFulfillmentStatus

    @IsOptional()
    @IsString()
    @MaxLength(200)
    search?: string

    @IsOptional()
    @IsString()
    from?: string

    @IsOptional()
    @IsString()
    to?: string

    @IsOptional()
    @IsInt()
    @Min(1)
    @Max(500)
    limit?: number

    @IsOptional()
    @IsInt()
    @Min(0)
    offset?: number
}

export class ReconcileExtPlatformShipmentsDto {
    @IsOptional()
    @IsArray()
    @ArrayMinSize(1)
    @ArrayMaxSize(500)
    @IsString({ each: true })
    transactionNumbers?: string[]

    /** Defaults to true so an operator must explicitly opt into corrections. */
    @IsOptional()
    @IsBoolean()
    dryRun?: boolean
}
