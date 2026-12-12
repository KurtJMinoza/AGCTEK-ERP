export interface ListMeta {
    total: number
    page: number
    limit: number
    totalPages: number
}

export interface SupplierInvoice {
    id: string
    invoiceNumber: string
    supplierInvoiceReference?: string | null
    companyId: string
    company?: {
        id: string
        code?: string
        name?: string
        logoUrl?: string | null
        address?: string | null
        tin?: string | null
    }
    supplierId: string
    purchaseOrderId: string
    invoiceType?: string
    matchingMode?: 'THREE_WAY' | 'TWO_WAY' | string
    currencyId?: string | null
    invoiceDate: string
    documentDate?: string | null
    postingDate?: string | null
    baselineDate?: string | null
    dueDate?: string | null
    taxAmount: string | number
    totalAmount: string | number
    discountAmount?: string | number
    description?: string | null
    externalReference?: string | null
    status: string
    lifecycleStatus?: string
    matchingStatus?: string
    postingStatus?: string
    settlementStatus?: string
    paymentControlStatus?: string
    matchStatus?: string | null
    paymentEligible: boolean
    paymentBlocked?: boolean
    overdue?: boolean
    approvedBy?: string | null
    approvedAt?: string | null
    matchedAt?: string | null
    postedBy?: string | null
    postedAt?: string | null
    remarks?: string | null
    createdAt: string
    supplier?: {
        id: string
        supplierCode: string
        supplierName: string
        billingAddress?: string | null
        shippingAddress?: string | null
        taxId?: string | null
        email?: string | null
        phone?: string | null
    }
    purchaseOrder?: { id: string; poNumber: string }
    currency?: { id: string; code: string } | null
    lines?: SupplierInvoiceLine[]
    exceptions?: MatchException[]
    attachments?: SupplierInvoiceAttachment[]
    ficoApDocuments?: Array<{
        id: string
        status: string
        journalEntry?: { id: string; documentNumber: string; status: string } | null
        paymentBlocked?: boolean
    }>
    _count?: { lines: number; exceptions: number; attachments?: number }
}

export interface SupplierInvoiceAttachment {
    id: string
    documentType: string
    fileName: string
    version: number
    mimeType?: string | null
    fileSize?: number | null
    uploadedAt: string
}

export interface MatchPreviewResult {
    invoiceId: string
    matchingMode?: string
    headerStatus: string
    matchingStatus?: string
    lines: Array<{
        lineId: string
        matchStatus: string
        matchedQuantity: string | number
        quantityVariance: string | number
        priceVariance: string | number
        taxVariance: string | number
        exceptions: Array<{
            varianceType: string
            severity: string
            message: string
        }>
    }>
    comparison?: {
        quantityRows: Array<{
            lineId: string
            lineNumber: number
            materialCode?: string | null
            materialName?: string | null
            poQuantity: number
            receivedQuantity: number
            previouslyInvoiced: number
            currentInvoiceQuantity: number
            remainingInvoiceable: number
            quantityVariance: number
            matchStatus: string
        }>
        amountRows: Array<{
            lineId: string
            lineNumber: number
            poUnitPrice: number
            invoiceUnitPrice: number
            grValuation: number
            invoiceNet: number
            priceVariance: number
            taxVariance: number
            lineTotal: number
        }>
    }
    paymentBlockReason?: string | null
    requiredActions?: string[]
}

export interface SupplierInvoiceLine {
    id: string
    lineNumber: number
    materialId: string
    purchaseOrderLineId: string
    uomId: string
    invoicedQuantity: string | number
    unitPrice: string | number
    taxAmount: string | number
    lineTotal: string | number
    matchedQuantity: string | number
    matchStatus: string
    quantityVariance?: string | number
    priceVariance?: string | number
    taxVariance?: string | number
    material?: { materialCode: string; materialName: string }
    uom?: { id: string; code: string; name?: string }
    receipts?: Array<{
        id: string
        goodsReceiptLineId: string
        allocatedQuantity: string | number
        goodsReceiptLine?: {
            quantity: string | number
            receipt?: { documentNumber: string; status: string }
        }
    }>
}

export interface MatchException {
    id: string
    invoiceId: string
    invoiceLineId?: string | null
    purchaseOrderId: string
    varianceType: string
    severity: string
    message: string
    status: string
    paymentBlocked: boolean
    poSnapshot?: unknown
    grSnapshot?: unknown
    invoiceSnapshot?: unknown
    createdAt: string
    invoice?: {
        invoiceNumber: string
        supplier?: { supplierName: string }
        purchaseOrder?: { poNumber: string }
    }
    purchaseOrder?: { poNumber: string }
}
