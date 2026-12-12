export type ApSupplierRef = {
    id: string
    supplierCode: string
    supplierName: string
}

export type ApDocumentRef = {
    id: string
    documentType: string
    status: string
    referenceNumber: string | null
    postingDate: string
    journalEntryId: string | null
}

export type ApAllocationMode = 'FULL' | 'PARTIAL' | 'RESIDUAL_ITEM'

export type ApOpenItemAllocationEvent = {
    kind: 'PAYMENT' | 'CLEARING' | 'RESIDUAL_OUT' | 'RESIDUAL_IN'
    role?: 'DEBIT' | 'CREDIT'
    id: string
    amount: number | string
    status: string
    allocationMode?: ApAllocationMode | string
    residualOpenItemId?: string | null
    date: string
    reference: string | null
    journalEntryId: string | null
    createdBy?: string | null
    reversedBy?: string | null
    reversedAt?: string | null
    reversalJournalEntryId?: string | null
}

export type ApOpenItemRow = {
    id: string
    companyId: string
    branchId?: string | null
    supplierId: string
    documentId: string
    itemType: string
    direction: string
    originalAmount: number | string
    openAmount: number | string
    /** originalAmount − openAmount (derived). */
    clearedAmount?: number | string
    allocatedPayments?: number | string
    allocatedCredits?: number | string
    residualTransferredOut?: number | string
    parentOpenItemId?: string | null
    residualChildren?: Array<{
        id: string
        originalAmount: number | string
        openAmount: number | string
        status: string
        itemType?: string
    }>
    signedOpenAmount?: number | string
    currencyCode: string
    baselineDate: string
    dueDate: string | null
    paymentBlocked: boolean
    status: string
    clearingStatus?: string
    overdueDays?: number
    isOverdue?: boolean
    clearingDocumentReference?: string | null
    clearingDate?: string | null
    reversalReference?: string | null
    sourceDocumentType?: string | null
    sourceDocumentId?: string | null
    documentNumber?: string | null
    supplierInvoiceReference?: string | null
    journalEntryId?: string | null
    journalEntry?: { id: string; documentNumber: string | null; status: string } | null
    balanceIntegrityOk?: boolean
    allocationTimeline?: ApOpenItemAllocationEvent[]
    supplier: ApSupplierRef
    branch?: { id: string; code: string; name: string } | null
    reconciliationAccount?: {
        id: string
        accountCode: string
        accountName: string
    } | null
    document?: (ApDocumentRef & {
        documentDate?: string
        sourceSupplierInvoiceId?: string | null
        sourceSupplierInvoice?: { id: string; invoiceNumber: string } | null
        reversalJournalEntryId?: string | null
        journalEntry?: { id: string; documentNumber: string | null; status: string } | null
        reversalJournalEntry?: { id: string; documentNumber: string } | null
    }) | null
}

export type ApOpenItemClearingHistory = {
    openItem: {
        id: string
        companyId: string
        supplierId: string
        supplier: ApSupplierRef
        document?: {
            id: string
            documentType: string
            referenceNumber: string | null
            journalEntryId: string | null
            status: string
        } | null
        itemType: string
        direction: string
        originalAmount: number | string
        openAmount: number | string
        currencyCode: string
        status: string
        parentOpenItemId?: string | null
        residualChildren?: Array<{
            id: string
            originalAmount: number | string
            openAmount: number | string
            status: string
            parentOpenItemId?: string | null
        }>
    }
    events: ApOpenItemAllocationEvent[]
}

export type ApDocumentRow = {
    id: string
    companyId: string
    supplierId: string
    documentType: string
    status: string
    referenceNumber: string | null
    postingDate: string
    documentDate: string
    dueDate: string | null
    currencyCode: string
    netAmount: number | string
    taxAmount: number | string
    grossAmount: number | string
    supplier: ApSupplierRef
    journalEntry?: { id: string; documentNumber: string; status: string } | null
    reversalJournalEntry?: { id: string; documentNumber: string } | null
    sourceSupplierInvoice?: { id: string; invoiceNumber: string } | null
    openItem?: {
        id: string
        direction: string
        originalAmount: number | string
        openAmount: number | string
        status: string
        paymentBlocked: boolean
        dueDate: string | null
    } | null
}

export type ApPaymentRow = {
    id: string
    paymentNumber: string
    companyId: string
    supplierId: string
    paymentDate: string
    postingDate?: string | null
    currencyCode: string
    totalAmount: number | string
    allocatedAmount?: number | string
    onAccountAmount?: number | string
    netDisbursementAmount?: number | string
    status: string
    executionStatus?: string
    postingStatus?: string
    bankReconStatus?: string
    paymentMethodCode: string | null
    settlementPattern?: string | null
    checkNumber?: string | null
    paymentReference: string | null
    supplier: ApSupplierRef
    journalEntry?: { id: string; documentNumber: string; status: string } | null
    allocations?: Array<{
        id: string
        amount: number | string
        status?: string
        allocationMode?: ApAllocationMode | string
        residualOpenItemId?: string | null
        openItem?: {
            id: string
            itemType: string
            document?: { id: string; referenceNumber: string | null }
        }
    }>
}

export type ApClearingRow = {
    id: string
    clearingNumber: string
    companyId: string
    supplierId: string
    clearingDate: string
    currencyCode: string
    totalAmount: number | string
    status: string
    reference: string | null
    supplier: ApSupplierRef
    journalEntry?: { id: string; documentNumber: string; status: string } | null
    allocations?: Array<{
        id: string
        amount: number | string
        allocationMode?: ApAllocationMode | string
        residualOpenItemId?: string | null
        companyCurrencyAmount?: number | string | null
        debitOpenItem?: { id: string; itemType: string; document?: { id: string; referenceNumber: string | null } }
        creditOpenItem?: { id: string; itemType: string; document?: { id: string; referenceNumber: string | null } }
    }>
}

export type ApReferenceData = {
    companyId: string
    baseCurrency: string
    bankGlAccounts: Array<{ id: string; accountCode: string; accountName: string }>
    bankRules: Array<{
        id: string
        determinationCode: string
        name: string
        paymentMethodCode: string | null
        bankAccountId: string | null
    }>
    supplierBankAccounts: Array<{
        id: string
        bankName: string
        accountNumber: string
        isPrimary: boolean
    }>
    bankApprovals: Array<{
        id: string
        status: string
        isDefault: boolean
        supplierBankAccount?: { id: string; bankName: string; accountNumber: string }
    }>
    reconciliationAccounts?: Array<{ id: string; accountCode: string; accountName: string }>
    paymentTerms?: Array<{ id: string; code: string; name: string; dueDays: number }>
    purchaseTaxCodes?: Array<{ id: string; code: string; name: string }>
    withholdingTaxCodes?: Array<{ id: string; code: string; name: string }>
}

export type ApDashboard = {
    companyId: string
    baseCurrency: string
    asOfDate: string
    fromDate: string | null
    toDate: string | null
    totalOutstanding: string
    totalOverdue: string
    dueWithin7Days: string
    dueWithin30Days: string
    paymentsInPeriodAmount: string
    paymentsInPeriodCount: number
    blockedInvoices: number
    blockedOpenItems: number
    supplierAdvanceBalance: string
    postingExceptions: number
    agingBuckets: {
        current: string
        days1To30: string
        days31To60: string
        days61To90: string
        over90: string
        supplierCredits: string
    }
    totalPayable: string
}

export type ApAgingReport = {
    asOfDate: string
    buckets: {
        current: string | number
        days1To30: string | number
        days31To60: string | number
        days61To90: string | number
        over90: string | number
        supplierCredits: string | number
    }
    totalPayable: string | number
    items: Array<
        ApOpenItemRow & { overdueDays: number; signedOpenAmount: string | number }
    >
}

export type ApReconciliationReport = {
    companyId: string
    accounts: Array<{
        id: string
        accountCode: string
        accountName: string
        generalLedgerBalance: string | number
        subledgerBalance: string | number
        difference: string | number
    }>
    difference: string | number
    reconciled: boolean
}

/** Legacy eligibility preview row (GET …/payment-proposals/preview). */
export type ApPaymentProposalPreview = {
    supplierId: string
    supplier: ApSupplierRef
    currencyCode: string
    totalOpenAmount: string
    overdueAmount: string
    itemCount: number
    earliestDueDate: string | null
    items: Array<{
        id: string
        openAmount: string
        dueDate: string | null
        itemType: string
        document?: {
            id: string
            referenceNumber: string | null
            documentType: string
            journalEntryId: string | null
        } | null
    }>
}

/** @deprecated Use ApPaymentProposalPreview or ApPaymentRun */
export type ApPaymentProposal = ApPaymentProposalPreview

export type ApPaymentRunLine = {
    id: string
    openItemId: string
    lineRole: 'LIABILITY' | 'CREDIT_APPLY' | 'ADVANCE_APPLY' | string
    proposedAmount: string
    discountAmount: string
    withholdingAmount: string
    netPayAmount: string
    included: boolean
    overrideReason?: string | null
    reservationStatus: string
    paymentId?: string | null
    clearingId?: string | null
    openItem?: {
        id: string
        openAmount: string
        originalAmount: string
        dueDate: string | null
        itemType: string
        direction: string
        status: string
        paymentBlocked: boolean
        document?: {
            id: string
            referenceNumber: string | null
            documentType: string
            journalEntryId: string | null
        } | null
    }
}

export type ApPaymentRunSupplierGroup = {
    supplierId: string
    supplier: ApSupplierRef
    grossLiability: string
    creditApplied: string
    advanceApplied: string
    discountAmount: string
    netDisbursement: string
    lines: ApPaymentRunLine[]
}

export type ApPaymentRun = {
    id: string
    proposalNumber: string
    status: string
    companyId: string
    supplierId?: string | null
    supplier?: ApSupplierRef | null
    branchId?: string | null
    branch?: { id: string; code: string; name: string } | null
    currencyCode: string
    paymentMethodCode?: string | null
    bankAccountId?: string | null
    paymentDate: string
    dueDateFrom?: string | null
    dueDateTo?: string | null
    includeCredits: boolean
    includeAdvances: boolean
    applyCashDiscount: boolean
    grossLiability: string
    creditApplied: string
    advanceApplied: string
    discountAmount: string
    withholdingAmount: string
    netDisbursement: string
    lineCount: number
    supplierCount?: number
    createdAt?: string
    generatedAt?: string | null
    approvedAt?: string | null
    convertedAt?: string | null
    suppliers?: ApPaymentRunSupplierGroup[]
    lines?: Array<ApPaymentRunLine & { supplierId: string; supplier: ApSupplierRef }>
    paymentIds?: string[]
    clearingIds?: string[]
}

export type CreateApPaymentRunInput = {
    companyId: string
    paymentDate: string
    currencyCode: string
    supplierId?: string
    branchId?: string
    paymentMethodCode?: string
    bankAccountId?: string
    supplierBankApprovalId?: string
    dueDateFrom?: string
    dueDateTo?: string
    minAmount?: number
    maxAmount?: number
    includeCredits?: boolean
    includeAdvances?: boolean
    applyCashDiscount?: boolean
    asOfDate?: string
    generateImmediately?: boolean
}

export type ApSupplierStatement = {
    supplier: ApSupplierRef
    companyId: string
    summary: {
        openingBalance: string | number
        totalDebits: string | number
        totalCredits: string | number
        closingBalance: string | number
        openPayableBalance: string | number
        openCreditBalance: string | number
        netOpenBalance: string | number
    }
    entries: Array<{
        date: string
        documentType: string
        reference: string | null
        debitAmount: string | number
        creditAmount: string | number
        runningBalance: string | number
    }>
}

export type ApPaymentAllocationInput = {
    openItemId: string
    amount: number
    allocationMode?: ApAllocationMode
}

export type CreateApPaymentInput = {
    companyId: string
    supplierId: string
    paymentDate: string
    postingDate?: string
    currencyCode: string
    paymentMethodCode?: string
    bankAccountId?: string
    treasuryAccountId?: string
    branchId?: string
    supplierBankApprovalId?: string
    paymentReference?: string
    checkNumber?: string
    bankTransactionReference?: string
    externalPaymentReference?: string
    onAccountAmount?: number
    withholdingAmount?: number
    discountAmount?: number
    draftOnly?: boolean
    idempotencyKey?: string
    allocations: ApPaymentAllocationInput[]
}

export type CreateApClearingInput = {
    companyId: string
    supplierId: string
    clearingDate: string
    currencyCode: string
    reference?: string
    idempotencyKey?: string
    allocations: ApClearingAllocationInput[]
}

export type ApClearingAllocationInput = {
    debitOpenItemId: string
    creditOpenItemId: string
    amount: number
    allocationMode?: ApAllocationMode
}

export type ApAdjustmentReasonCode =
    | 'RETURNED_GOODS'
    | 'OVERBILLING'
    | 'PRICE_CORRECTION'
    | 'SUPPLIER_DISCOUNT'
    | 'TAX_CORRECTION'
    | 'SERVICE_CANCELLATION'
    | 'OTHER'
    | 'ADDITIONAL_CHARGE'

export type ApMemoOrigin =
    | 'SUPPLIER_CREDIT_MEMO'
    | 'BUYER_DEBIT_MEMO'
    | 'SUPPLIER_ADDITIONAL_CHARGE'

export type ApAdjustmentReasonOption = {
    code: ApAdjustmentReasonCode
    label: string
    allowsCreditMemo: boolean
    allowsDebitAdjustment: boolean
    offsetRoute: string
    requiresReferencedDocument: boolean
    requiresSupplierReturn: boolean
    requiresDetailReason: boolean
}

export type ApAdjustmentPreview = {
    preview: true
    posted: false
    documentType: string
    reasonCode: string | null
    memoOrigin: string | null
    offsetRoute: string | null
    currencyCode: string
    amounts: {
        netAmount: string
        taxAmount: string
        grossAmount: string
        liabilityAmount: string
    }
    eligible: {
        required: boolean
        eligibleAmount: string | null
        priorAdjustments: string
        exceeds: boolean
        overrideApplied: boolean
    }
    lines: Array<{
        transactionKey: string
        accountCode: string
        accountName: string
        debit: string
        credit: string
        description: string
    }>
    note?: string
}

export type CreateApAdjustmentInput = {
    companyId: string
    supplierId: string
    documentType: 'CREDIT_MEMO' | 'DEBIT_ADJUSTMENT' | 'ADVANCE'
    documentDate: string
    postingDate: string
    baselineDate?: string
    dueDate?: string
    currencyCode: string
    amount: number
    taxAmount?: number
    taxCodeId?: string
    referenceNumber?: string
    reasonCode?: ApAdjustmentReasonCode | string
    memoOrigin?: ApMemoOrigin
    reason?: string
    referencedDocumentId?: string
    supplierReturnId?: string
    overrideEligible?: boolean
    overrideEligibleApprovedBy?: string
    overrideEligibleReason?: string
    paymentBlocked?: boolean
    paymentMethodCode?: string
    bankAccountId?: string
    idempotencyKey?: string
}

export type CreateApDirectInvoiceInput = {
    companyId: string
    supplierId: string
    invoiceKind: 'EXPENSE_INVOICE' | 'NON_PO_INVOICE'
    supplierInvoiceNumber: string
    documentDate: string
    postingDate: string
    baselineDate?: string
    dueDate?: string
    currencyCode: string
    grossAmount: number
    taxAmount?: number
    taxCodeId?: string
    withholdingTaxCodeId?: string
    paymentBlocked?: boolean
    reason?: string
    idempotencyKey?: string
}