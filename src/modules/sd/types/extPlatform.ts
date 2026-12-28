// Types for External Platform Sales feature

export type SdSaleTaxPolicy = 'FOLLOW_MATERIAL' | 'NON_VAT_OUTPUT'
export type ExtPlatformRevenuePolicy =
    | 'ON_SHIPMENT'
    | 'ON_DELIVERY'
    | 'ON_COMPLETION'
export type ExtPlatformPaymentEntitlementPolicy =
    | 'UNCONDITIONAL_AT_REVENUE'
    | 'CONDITIONAL'
export type ExternalPlatformPricingMethod =
    | 'STANDARD_SRP'
    | 'FIXED'
    | 'PERCENT_MARKUP'
    | 'FIXED_MARKUP'
    | 'PERCENT_DISCOUNT'
    | 'FIXED_DISCOUNT'
    | 'MANUAL'

export type ExternalPlatformPricingTemplate = {
    id: string
    companyId: string
    salesSourceId: string
    shopId: string | null
    name: string
    description?: string | null
    pricingMethod: ExternalPlatformPricingMethod
    pricingValue: number | string
    effectiveFrom: string
    effectiveTo: string | null
    status: 'DRAFT' | 'ACTIVE' | 'INACTIVE' | 'ARCHIVED'
    currentVersion: number
    feeRules: ExternalPlatformFeeRule[]
    assignmentCount?: number
    versions?: Array<{ version: number; effectiveFrom: string; effectiveTo: string | null; createdAt: string; createdBy: string | null }>
    auditLogs?: Array<{ id: string; action: string; performedBy: string | null; createdAt: string; previousValues?: unknown; newValues?: unknown }>
}

export type ExtPlatformOrderStatus =
    | 'DRAFT'
    | 'CONFIRMED'
    | 'PICKING'
    | 'PICKED'
    | 'PACKING'
    | 'PACKED'
    | 'SHIPPED'
    | 'DELIVERED'
    | 'COMPLETED'
    | 'APPROVED'
    | 'CANCELLED'

export type ExtPlatformFulfillmentStatus =
    | 'UNFULFILLED'
    | 'RESERVED'
    | 'PICKING'
    | 'PICKED'
    | 'PACKING'
    | 'PACKED'
    | 'PARTIALLY_SHIPPED'
    | 'READY_FOR_SHIPMENT'
    | 'SHIPPED'
    | 'IN_TRANSIT'
    | 'OUT_FOR_DELIVERY'
    | 'PARTIALLY_DELIVERED'
    | 'DELIVERED'
    | 'DELIVERY_EXCEPTION'
    | 'RETURNING'
    | 'RETURNED'
    | 'COMPLETED'
    | 'CANCELLED'

export type ExtPlatformStatusHistoryEntry = {
    id: string
    transactionId: string
    fromStatus: string | null
    toStatus: string
    fromFulfillmentStatus: string | null
    toFulfillmentStatus: string | null
    action: string
    actorId: string | null
    actorName: string | null
    notes: string | null
    metadata?: Record<string, unknown> | null
    createdAt: string
}

export type SalesSource = {
    id: string
    code: string
    name: string
    description: string | null
    badgeColor: string | null
    origin: string
    isActive: boolean
    sortOrder: number
    saleTaxPolicy: SdSaleTaxPolicy
    revenueRecognitionPolicy?: ExtPlatformRevenuePolicy
    paymentEntitlementPolicy?: ExtPlatformPaymentEntitlementPolicy
}

export type ExternalPlatformShop = {
    id: string
    salesSourceId: string
    companyId: string
    code: string
    name: string
    description?: string | null
    defaultPricingMethod: ExternalPlatformPricingMethod
    defaultPricingValue: number | string
    isActive: boolean
    marketplaceCustomerId?: string | null
    defaultSettlementTreasuryAccountId?: string | null
    defaultSettlementTreasuryAccount?: {
        id: string
        accountCode: string
        accountName: string
        accountKind: string
        status: string
        postingBlocked: boolean
    } | null
    marketplaceCustomer?: {
        id: string
        customerNumber: string
        companyName: string
        status: string
        ficoCustomerCompanyAccounts?: Array<{
            id: string
            companyId: string
            reconciliationAccountId: string | null
            paymentTermsId: string | null
            status: string
        }>
    } | null
    salesSource?: { id: string; code: string; name: string }
    company?: {
        id: string
        code: string
        name: string
        logoUrl?: string | null
    }
}

export type ExternalPlatformFeeRule = {
    id: string
    salesSourceId: string
    shopId: string | null
    code: string
    name: string
    classification: string
    calculationMethod: 'PERCENTAGE' | 'FIXED_AMOUNT' | string
    calculationBasis: string
    applicationScope: 'PER_ITEM' | 'PER_ORDER' | string
    rate: number | string
    fixedAmount: number | string
    minimumAmount?: number | string | null
    maximumAmount?: number | string | null
    productId?: string | null
    productIds?: string[]
    productCategory?: string | null
    product?: { id: string; sku: string; name: string; category?: string }
    taxTreatment: string
    taxRate: number | string
    taxCode?: { id: string; code: string; name?: string } | null
    glAccountId?: string | null
    glAccountCode?: string | null
    glAccount?: { id: string; accountCode: string; accountName: string } | null
    companyId?: string | null
    offsetDeterminationKey?: string
    offsetAccountId?: string | null
    offsetAccount?: { id: string; accountCode: string; accountName: string } | null
    taxCodeId?: string | null
    taxCalculationMethod?: string
    recognitionPolicy?: string
    recognitionMode?: string
    settlementDeductible?: boolean
    validFrom: string
    validTo: string | null
    isActive: boolean
}

export type ExternalPlatformShopPrice = {
    id: string
    salesSourceId: string
    companyId: string
    shopId: string | null
    productId: string
    variantId?: string | null
    price: number | string
    pricingMethod: ExternalPlatformPricingMethod
    validFrom: string
    validTo: string | null
    isActive: boolean
    shop?: { id: string; code: string; name: string; salesSourceId?: string } | null
    product?: { id: string; sku: string; name: string; category?: string }
    variant?: { id: string; sku: string; variantName: string } | null
}

export type ExternalPlatformFeeSnapshot = {
    id: string
    transactionId?: string
    sourceRuleId: string | null
    lineNumber: number | null
    productId: string | null
    code: string
    name: string
    classification: string
    calculationMethod: string
    calculationBasis: string
    applicationScope: string
    rate: number | string
    fixedAmount: number | string
    estimatedAmount: number | string
    actualAmount?: number | string | null
    taxAmount: number | string
    taxTreatment: string
    taxRate: number | string
    glAccountId?: string | null
    glAccountCode?: string | null
    configurationVersion?: number
    companyId?: string | null
    calculationBase?: number | string
    offsetDeterminationKey?: string
    offsetAccountId?: string | null
    offsetAccountCode?: string | null
    taxCodeId?: string | null
    taxCalculationMethod?: string
    recognitionPolicy?: string
    recognitionMode?: string
    settlementDeductible?: boolean
    postingStatus?: string
    accountingEventId?: string | null
    journalEntryId?: string | null
}

export type ExtPlatformTransactionLine = {
    id: string
    lineNumber: number
    /** Sold SD Product Catalog item; null on lines recorded before catalog linking. */
    productId: string | null
    variantId: string | null
    productName: string | null
    variantName: string | null
    /** MM material resolved from the catalog item; owns the tax setup. */
    materialId: string
    materialCode: string | null
    materialName: string | null
    sku: string | null
    description: string | null
    quantity: number
    reservedQuantity?: number
    pickedQuantity?: number
    packedQuantity?: number
    shippedQuantity?: number
    warehouseId?: string | null
    storageBinId?: string | null
    reservationLineId?: string | null
    uomId: string | null
    uom: { id: string; code: string; name: string } | null
    unitPrice: number
    /** Catalog SRP captured before source pricing or a manual override. */
    originalSrp?: number | null
    /** Active company/platform or connected-shop price captured at transaction time. */
    configuredPlatformPrice?: number | null
    pricingRuleId?: string | null
    pricingTemplateId?: string | null
    pricingTemplateVersion?: number | null
    pricingTemplateName?: string | null
    pricingSource?:
        | 'DEFAULT_SRP'
        | 'SHOP_PRICE'
        | 'SHOP_DEFAULT'
        | 'COMPANY_PRICE'
        | 'PLATFORM_PRICE'
        | 'MANUAL_OVERRIDE'
        | string
    manualOverrideReason?: string | null
    discount: number
    lineSubtotal: number
    taxClassification: string | null
    taxCodeId: string | null
    taxCode: string | null
    taxRate: number | null
    calculationMethod: string | null
    taxableAmount: number
    taxAmount: number
    exemptAmount: number
    zeroRatedAmount: number
    netAmount: number
    grossAmount: number
    batchId: string | null
    batchNumber: string | null
    lotNumber: string | null
    /** MM picking task that owns this line's physical pick. */
    pickingTaskId?: string | null
    /** Barcode at sale time: the variant's, else the material's primary MM barcode. */
    barcode: string | null
    /** Product / batch expiry at sale time (ISO date). */
    expiryDate: string | null
}

export type ExtPlatformTransaction = {
    id: string
    transactionNumber: string
    salesSourceId: string
    salesSource: SalesSource
    shopId?: string | null
    shop?: ExternalPlatformShop | null
    externalPlatformName: string | null
    externalOrderRef: string | null
    transactionDate: string
    companyId: string
    company: { id: string; code: string; name: string }
    branchId: string | null
    branch: { id: string; code: string; name: string } | null
    customerId: string | null
    customer: {
        id: string
        companyName: string
        customerNumber: string | null
    } | null
    customerName: string | null
    currency: string
    status: string
    fulfillmentStatus?: string
    paymentStatus?: string
    buyerPaymentStatus?: string
    accountingStatus?: string
    accountingPostingStatus?: string
    financialSettlementStatus?: string
    marketplaceFeeRecognitionStatus?: string
    arClearingStatus?: string
    warehouseId?: string | null
    subtotal: number
    discountTotal: number
    taxTotal: number
    grandTotal: number
    paymentMethod: string | null
    settlementReference: string | null
    platformFees: number
    platformFeesSource?: string
    feeSnapshots?: ExternalPlatformFeeSnapshot[]
    settlementStatus?: string
    actualPlatformFees?: number | null
    actualPayout?: number | null
    settledAt?: string | null
    remarks: string | null
    isCompanyInventory: boolean
    /** MM warehouse fulfillment references. */
    reservationHeaderId?: string | null
    pickingTaskIds?: string[]
    packageId?: string | null
    shipmentId?: string | null
    mmFulfillment?: {
        pickingTasks: Array<{
            id: string
            taskNumber: string
            status: string
            requiredQty: number
            pickedQty: number
            warehouse?: { code: string; name: string } | null
            sourceBin?: { code: string } | null
        }>
        package: {
            id: string
            packageNumber: string
            status: string
            packingListNumber?: string | null
            fulfillmentMethod?: string | null
            carrier?: string | null
            trackingNumber?: string | null
            shippingLabelRef?: string | null
            labelsAppliedAt?: string | null
            weight?: number | string | null
            length?: number | string | null
            width?: number | string | null
            height?: number | string | null
            shipToName?: string | null
            shipToAddress?: string | null
            warehouse?: { code: string; name: string } | null
            shipment?: {
                id: string
                reference: string
                status?: string
                goodsIssueId?: string | null
                destAddress?: string | null
                deliveredAt?: string | null
                courierConsignment?: {
                    id: string
                    status: string
                    nextStatuses?: string[]
                    trackingNumber: string | null
                    labelUrl?: string | null
                    podUrl?: string | null
                    bookedAt?: string | null
                    pickedUpAt?: string | null
                    deliveredAt?: string | null
                    externalBookingId?: string | null
                    carrier: { name: string }
                    events?: Array<{
                        id: string
                        status: string
                        occurredAt: string
                        source: string
                        rawStatus?: string | null
                        note?: string | null
                    }>
                } | null
            } | null
        } | null
    }
    createdBy: string | null
    confirmedBy?: string | null
    confirmedAt?: string | null
    pickingStartedAt?: string | null
    pickedBy?: string | null
    pickedAt?: string | null
    packingStartedAt?: string | null
    packedBy?: string | null
    packedAt?: string | null
    packingVerifiedBy?: string | null
    packingVerifiedAt?: string | null
    packageReference?: string | null
    packingNotes?: string | null
    shippedBy?: string | null
    shippedAt?: string | null
    trackingNumber?: string | null
    courierName?: string | null
    /** PLATFORM_MANAGED | THIRD_PARTY_COURIER | COMPANY_DELIVERY | CUSTOMER_PICKUP | OTHER */
    fulfillmentMethod?: string | null
    /** Attached shipping label / waybill reference. */
    shippingLabelRef?: string | null
    deliveredBy?: string | null
    deliveredAt?: string | null
    proofOfDeliveryRef?: string | null
    completedBy?: string | null
    completedAt?: string | null
    approvedBy: string | null
    approvedAt: string | null
    /** Set when a confirmed / approved sale was voided (status CANCELLED). */
    voidedAt: string | null
    voidedBy: string | null
    voidReason: string | null
    createdAt: string
    updatedAt: string
    lines: ExtPlatformTransactionLine[]
    /** MM goods issues posted when a company-owned sale was shipped (REVERSED after a cancel). */
    goodsIssues?: Array<{ documentNumber: string; status: string }>
    statusHistory?: ExtPlatformStatusHistoryEntry[]
}

export type ExtPlatformTransactionListResult = {
    data: ExtPlatformTransaction[]
    total: number
    limit: number
    offset: number
}

export type ExtPlatformReportSummary = {
    totalTransactions: number
    totalSales: number
    totalSubtotal: number
    totalDiscount: number
    totalTax: number
    totalPlatformFees: number
    netSettlement: number
    bySource: Array<{
        salesSourceId: string
        salesSourceCode: string
        salesSourceName: string
        transactions: number
        totalSales: number
        totalTax: number
        totalDiscount: number
        platformFees: number
    }>
    taxBreakdown: Array<{
        taxClassification: string
        taxableAmount: number
        taxAmount: number
        exemptAmount: number
        zeroRatedAmount: number
    }>
}

/** A sold SD Product Catalog item; the backend resolves its MM material. */
export type CreateExtPlatformTransactionLineInput = {
    productId: string
    variantId?: string
    quantity: number
    uomId?: string
    /** Omit to use active shop pricing, then the default catalog SRP. */
    unitPrice?: number
    manualOverrideReason?: string
    discount?: number
    description?: string
    batchNumber?: string
    lotNumber?: string
    /** Product expiry YYYY-MM-DD; overrides batch when set. */
    expiryDate?: string
}

/** Live MM availability of one catalog item (same ATP the POS uses). */
export type ExtPlatformStock = {
    productId: string
    variantId: string | null
    availableQuantity: number
    /** IN_STOCK | LOW_STOCK | OUT_OF_STOCK | NOT_MAPPED | NON_INVENTORY */
    state: string
    /** Latest MM batch on the resolved material (catalog ATP path). */
    primaryBatchNumber?: string | null
    primaryLotNumber?: string | null
    /** FEFO batch expiry for auto-fill (YYYY-MM-DD). */
    primaryProductExpiry?: string | null
    /** Variant barcode, else the material's primary MM barcode. */
    barcode?: string | null
}

export type ExtPlatformTaxPreviewLine =
    | {
          lineNumber: number
          /** The catalog item could not be linked to an MM material. */
          error: string
      }
    | {
          lineNumber: number
          error?: undefined
          materialId: string
          materialCode: string
          unitPrice: number
          originalSrp: number | null
          configuredPlatformPrice: number | null
          pricingSource: string
          manualOverrideReason: string | null
          taxClassification: string | null
          taxCode: string | null
          taxRate: number
          calculationMethod: string | null
          lineSubtotal: number
          taxableAmount: number
          taxAmount: number
          exemptAmount: number
          zeroRatedAmount: number
          netAmount: number
          grossAmount: number
      }

export type ExtPlatformTaxPreview = {
    lines: ExtPlatformTaxPreviewLine[]
    totals: {
        grossSales: number
        discount: number
        taxableSales: number
        vatAmount: number
        exemptSales: number
        zeroRatedSales: number
        nonTaxableSales: number
        taxUnconfiguredSales: number
        netAmount: number
        grandTotal: number
        platformFees: number
        netSettlement: number
        platformFeesSource?: string
        feeBreakdown?: Array<{
            sourceRuleId: string | null
            lineNumber: number | null
            lineNumbers?: number[]
            productId: string | null
            code: string
            name: string
            classification: string
            calculationMethod: string
            calculationBasis: string
            applicationScope: string
            rate: number
            fixedAmount: number
            estimatedAmount: number
            taxAmount: number
            taxTreatment: string
            taxRate: number
            glAccountId: string | null
            glAccountCode: string | null
        }>
    }
}

export type UpdateExtPlatformTransactionInput = Partial<
    Omit<
        CreateExtPlatformTransactionInput,
        'companyId' | 'branchId' | 'customerId'
    >
> & {
    /** null clears the value. */
    branchId?: string | null
    customerId?: string | null
}

export type CreateExtPlatformTransactionInput = {
    salesSourceId: string
    shopId?: string
    externalPlatformName?: string
    externalOrderRef?: string
    transactionDate: string
    companyId: string
    branchId?: string
    customerId?: string
    customerName?: string
    currency?: string
    paymentMethod?: string
    settlementReference?: string
    platformFees?: number
    remarks?: string
    isCompanyInventory?: boolean
    lines: CreateExtPlatformTransactionLineInput[]
}
