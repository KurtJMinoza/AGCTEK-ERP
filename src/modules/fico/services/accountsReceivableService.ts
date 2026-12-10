import ErpAxiosBase from '@/services/axios/ErpAxiosBase'
import { toApiError } from '@/modules/sd/services/apiError'

const BASE = '/fico/accounts-receivable'

export type ArOpenItemRow = {
    id: string
    companyId: string
    customerId: string
    openAmount: string | number
    originalAmount?: string | number
    currencyCode: string
    dueDate: string | null
    clearedAt?: string | null
    baselineDate?: string | null
    status: string
    itemType: string
    direction: string
    overdueDays?: number
    daysUntilDue?: number
    customer?: {
        id: string
        customerNumber: string
        companyName: string
        contactName: string
    }
    document?: {
        id: string
        referenceNumber: string | null
        journalEntryId: string | null
        documentDate?: string | null
        documentType?: string | null
    }
}

export type ArAgingBuckets = {
    current: string
    days1To30: string
    days31To60: string
    days61To90: string
    over90: string
    customerCredits: string
}

export type ArAgingReport = {
    asOfDate: string
    totalReceivable: string
    buckets: ArAgingBuckets
    items: ArOpenItemRow[]
}

export type ArDashboard = {
    baseCurrency: string
    totalOutstanding: string
    totalOverdue: string
    collectionsInPeriod: string
    marketplacePayoutsInPeriod?: string
    marketplacePayoutsCount?: number
    actualCashReceiptsInPeriod?: string
    creditLimit: string
    creditExposure: string
    availableCredit?: string
    customerAdvanceBalance?: string
    unappliedReceiptBalance?: string
    postingExceptions: number
    agingBuckets?: ArAgingBuckets
    totalReceivable?: string
}

export type ArClearingRow = {
    id: string
    companyId: string
    customerId: string
    clearingNumber: string
    clearingDate: string
    currencyCode: string
    totalAmount: string
    status: string
    reference?: string | null
    reasonCode?: string
    reasonDetail?: string | null
    journalEntryId?: string | null
    reversalJournalEntryId?: string | null
    customer?: {
        id: string
        customerNumber: string
        companyName: string
        contactName: string
    }
    journalEntry?: {
        id: string
        documentNumber: string | null
        status: string
    } | null
    lines?: Array<{
        id: string
        amount: string
        status: string
        debitOpenItemId: string
        creditOpenItemId: string
    }>
}

export type ArAdjustmentDocumentType =
    | 'CREDIT_MEMO'
    | 'DEBIT_MEMO'
    | 'ADVANCE'
    | 'WRITE_OFF'

export type ArAdjustmentReasonOption = {
    code: string
    label: string
    requiresReferencedDocument: boolean
    requiresDetailReason: boolean
    requiresApproval: boolean
    offsetTransactionKeys: string[]
}

export type ArDocumentRow = {
    id: string
    companyId: string
    customerId: string
    documentType: string
    status: string
    referenceNumber?: string | null
    reasonCode?: string | null
    reasonDetail?: string | null
    approvedBy?: string | null
    referencedDocumentId?: string | null
    documentDate: string
    postingDate: string
    currencyCode: string
    netAmount: string
    taxAmount: string
    grossAmount: string
    receivableAmount: string
    journalEntryId: string
    reversalJournalEntryId?: string | null
    attachmentCount?: number
    customer?: {
        id: string
        customerNumber: string
        companyName: string
        contactName?: string | null
    } | null
    journalEntry?: {
        id: string
        documentNumber: string | null
        status: string
    } | null
    openItem?: {
        id: string
        openAmount: string
        originalAmount: string
        status: string
        dueDate?: string | null
    } | null
}

export type CreateArAdjustmentInput = {
    companyId: string
    customerId: string
    documentType: ArAdjustmentDocumentType
    documentDate: string
    postingDate: string
    dueDate?: string
    currencyCode: string
    amount: number
    taxAmount?: number
    taxCodeId?: string
    referenceNumber?: string
    reasonCode?: string
    reason?: string
    referencedDocumentId?: string
    bankAccountId?: string
    treasuryAccountId?: string
    approvedBy?: string
    idempotencyKey?: string
    attachment?: {
        fileName: string
        contentBase64: string
        documentType?: string
        mimeType?: string
    }
}

export type ArOpenItemClearingHistory = {
    openItem: {
        id: string
        itemType: string
        direction: string
        status: string
        currencyCode: string
        dueDate: string | null
        clearedAt: string | null
        originalAmount: string
        openAmount: string
        document: {
            id: string
            documentType: string
            referenceNumber: string | null
            journalEntryId: string
            journalEntry?: { documentNumber: string | null } | null
            reversalJournalEntryId?: string | null
            reversalJournalEntry?: { documentNumber: string | null } | null
            reasonCode?: string | null
            reasonDetail?: string | null
            status: string
        }
    }
    balances: {
        originalReceivableAmount: string
        outstandingReceivableAmount: string
        actualCollectedAmount: string
        marketplacePayoutAmount: string
        marketplaceFeeAmount: string
        reversedAmount: string
        adjustedAmount: string
        totalClearedAmount: string
    }
    traceability: {
        transactionNumber: string | null
        revenueJournal: { documentNumber: string | null; postedAt: string | null } | null
        settlementJournals: Array<{
            settlementId: string
            settlementNumber: string
            settlementReference: string | null
            settlementDate: string
            status: string
            journalEntryId: string | null
            journalDocumentNumber: string | null
            reversalJournalEntryId: string | null
            reversalJournalDocumentNumber: string | null
            bankReconciliationStatus: string
            bankStatementReference: string | null
            bankAccountCode: string
            grossReceivableAmount: string
            actualCashReceived: string
            marketplaceDeductions: string
        }>
        reversalJournal: { documentNumber: string | null } | null
    }
    clearingDate: string | null
    clearingReason: string | null
    events: Array<{
        kind: 'PAYMENT' | 'CLEARING'
        role?: 'DEBIT' | 'CREDIT'
        id: string
        amount: string
        status: string
        date: string
        reference?: string | null
        journalEntryId?: string | null
        reversalJournalEntryId?: string | null
        journalDocumentNumber?: string | null
        reversalJournalDocumentNumber?: string | null
        reasonCode?: string | null
        reasonDetail?: string | null
        responsible?: string
        systemTimestamp?: string
        triggerEvent?: string
        reversedBy?: string | null
        createdBy?: string | null
        cashReceived?: string
        grossClearedAmount?: string
        settlement?: {
            settlementNumber: string
            settlementReference: string | null
            settlementDate: string
            bankReconciliationStatus: string
            bankStatementReference: string | null
            bankStatementDate: string | null
            bankAccountCode: string
            journalEntryId: string | null
            journalDocumentNumber: string | null
            reversalJournalEntryId: string | null
            reversalJournalDocumentNumber: string | null
            actualCashReceived: string
            marketplaceDeductions: string
            totalClearedAmount: string
        } | null
    }>
}

export type CreateArClearingInput = {
    companyId: string
    customerId: string
    clearingDate: string
    currencyCode: string
    reasonCode?: 'CUSTOMER_PAYMENT' | 'MARKETPLACE_SETTLEMENT' | 'CREDIT_MEMO' | 'WRITE_OFF' | 'AUTHORIZED_ADJUSTMENT'
    reasonDetail?: string
    reference?: string
    idempotencyKey?: string
    allocations: Array<{
        debitOpenItemId: string
        creditOpenItemId: string
        amount: number
    }>
}

export const accountsReceivableService = {
    async fetchDashboard(
        companyId: string,
        fromDate?: string,
        toDate?: string,
        asOfDate?: string,
    ) {
        try {
            const params = new URLSearchParams({ companyId })
            if (fromDate) params.set('fromDate', fromDate)
            if (toDate) params.set('toDate', toDate)
            if (asOfDate) params.set('asOfDate', asOfDate)
            const { data } = await ErpAxiosBase.get<ArDashboard>(
                `${BASE}/dashboard?${params}`,
            )
            return data
        } catch (error) {
            throw toApiError(error, 'Unable to load AR dashboard')
        }
    },

    async fetchOpenItems(
        companyId: string,
        overdueOnly?: boolean,
        asOfDate?: string,
        customerId?: string,
        status?: string,
    ) {
        try {
            const params = new URLSearchParams({ companyId })
            if (overdueOnly) params.set('overdueOnly', 'true')
            if (asOfDate) params.set('asOfDate', asOfDate)
            if (customerId) params.set('customerId', customerId)
            if (status) params.set('status', status)
            const { data } = await ErpAxiosBase.get<ArOpenItemRow[]>(
                `${BASE}/open-items?${params}`,
            )
            return data
        } catch (error) {
            throw toApiError(error, 'Unable to load AR open items')
        }
    },

    async fetchAging(companyId: string, asOfDate?: string) {
        try {
            const params = new URLSearchParams({ companyId })
            if (asOfDate) params.set('asOfDate', asOfDate)
            const { data } = await ErpAxiosBase.get<ArAgingReport>(
                `${BASE}/aging?${params}`,
            )
            return data
        } catch (error) {
            throw toApiError(error, 'Unable to load AR aging')
        }
    },

    async fetchReconciliation(companyId: string) {
        try {
            const { data } = await ErpAxiosBase.get(
                `${BASE}/reconciliation?companyId=${companyId}`,
            )
            return data
        } catch (error) {
            throw toApiError(error, 'Unable to load AR reconciliation')
        }
    },

    async fetchClearings(params: {
        companyId: string
        customerId?: string
        status?: string
    }) {
        try {
            const query = new URLSearchParams({ companyId: params.companyId })
            if (params.customerId) query.set('customerId', params.customerId)
            if (params.status) query.set('status', params.status)
            const { data } = await ErpAxiosBase.get<ArClearingRow[]>(
                `${BASE}/clearings?${query}`,
            )
            return data
        } catch (error) {
            throw toApiError(error, 'Unable to load AR clearings')
        }
    },

    async fetchOpenItemClearingHistory(openItemId: string, companyId: string) {
        try {
            const { data } = await ErpAxiosBase.get<ArOpenItemClearingHistory>(
                `${BASE}/open-items/${openItemId}/clearing-history?companyId=${companyId}`,
            )
            return data
        } catch (error) {
            throw toApiError(error, 'Unable to load AR clearing history')
        }
    },

    async reconcileExternalPlatformReversal(transactionId: string, companyId: string) {
        try {
            const { data } = await ErpAxiosBase.post(
                `${BASE}/external-platform/${transactionId}/reconcile-reversal`,
                { companyId },
            )
            return data
        } catch (error) {
            throw toApiError(error, 'Unable to reconcile the marketplace sales reversal')
        }
    },

    async postClearing(input: CreateArClearingInput) {
        try {
            const { data } = await ErpAxiosBase.post<{
                id: string
                clearingNumber?: string
                duplicate?: boolean
            }>(`${BASE}/clearings`, input)
            return data
        } catch (error) {
            throw toApiError(error, 'Unable to post AR clearing')
        }
    },

    async reverseClearing(input: {
        clearingId: string
        companyId: string
        reason: string
        postingDate?: string
    }) {
        try {
            const { data } = await ErpAxiosBase.post(
                `${BASE}/clearings/${input.clearingId}/reverse`,
                {
                    companyId: input.companyId,
                    reason: input.reason,
                    postingDate: input.postingDate,
                },
            )
            return data
        } catch (error) {
            throw toApiError(error, 'Unable to reverse AR clearing')
        }
    },

    async fetchCollectionReference(companyId: string) {
        try {
            const { data } = await ErpAxiosBase.get<ArCollectionReference>(
                `${BASE}/collection-reference?companyId=${companyId}`,
            )
            return data
        } catch (error) {
            throw toApiError(error, 'Unable to load AR collection reference data')
        }
    },

    async fetchPayments(params: {
        companyId: string
        customerId?: string
        status?: string
    }) {
        try {
            const query = new URLSearchParams({ companyId: params.companyId })
            if (params.customerId) query.set('customerId', params.customerId)
            if (params.status) query.set('status', params.status)
            const { data } = await ErpAxiosBase.get<ArPaymentRow[]>(
                `${BASE}/payments?${query}`,
            )
            return data
        } catch (error) {
            throw toApiError(error, 'Unable to load AR collections')
        }
    },

    async fetchPayment(paymentId: string, companyId: string) {
        try {
            const { data } = await ErpAxiosBase.get<ArPaymentDetail>(
                `${BASE}/payments/${paymentId}?companyId=${companyId}`,
            )
            return data
        } catch (error) {
            throw toApiError(error, 'Unable to load AR collection detail')
        }
    },

    async postCollection(input: CreateArCollectionInput) {
        try {
            const { data } = await ErpAxiosBase.post<{
                id: string
                paymentNumber?: string
                journalEntryId?: string
                duplicate?: boolean
            }>(`${BASE}/collections`, input)
            return data
        } catch (error) {
            throw toApiError(error, 'Unable to post customer collection')
        }
    },

    async reversePayment(input: {
        paymentId: string
        companyId: string
        reason: string
        postingDate?: string
    }) {
        try {
            const { data } = await ErpAxiosBase.post(
                `${BASE}/payments/${input.paymentId}/reverse`,
                {
                    companyId: input.companyId,
                    reason: input.reason,
                    postingDate: input.postingDate,
                },
            )
            return data
        } catch (error) {
            throw toApiError(error, 'Unable to reverse AR collection')
        }
    },

    async fetchAdjustmentReasons(documentType: ArAdjustmentDocumentType) {
        try {
            const { data } = await ErpAxiosBase.get<ArAdjustmentReasonOption[]>(
                `${BASE}/adjustment-reasons?documentType=${documentType}`,
            )
            return data
        } catch (error) {
            throw toApiError(error, 'Unable to load AR adjustment reasons')
        }
    },

    async fetchDocuments(params: {
        companyId: string
        customerId?: string
        status?: string
        documentType?: string
        search?: string
    }) {
        try {
            const query = new URLSearchParams({ companyId: params.companyId })
            if (params.customerId) query.set('customerId', params.customerId)
            if (params.status) query.set('status', params.status)
            if (params.documentType) query.set('documentType', params.documentType)
            if (params.search) query.set('search', params.search)
            const { data } = await ErpAxiosBase.get<ArDocumentRow[]>(
                `${BASE}/documents?${query}`,
            )
            return data
        } catch (error) {
            throw toApiError(error, 'Unable to load AR documents')
        }
    },

    async postAdjustment(input: CreateArAdjustmentInput) {
        try {
            const { data } = await ErpAxiosBase.post<{
                id: string | null
                journalEntryId?: string
                documentNumber?: string
                duplicate?: boolean
            }>(`${BASE}/documents`, input)
            return data
        } catch (error) {
            throw toApiError(error, 'Unable to post AR adjustment')
        }
    },

    async reverseDocument(input: {
        documentId: string
        companyId: string
        reason: string
        postingDate?: string
    }) {
        try {
            const { data } = await ErpAxiosBase.post(
                `${BASE}/documents/${input.documentId}/reverse`,
                {
                    companyId: input.companyId,
                    reason: input.reason,
                    postingDate: input.postingDate,
                },
            )
            return data
        } catch (error) {
            throw toApiError(error, 'Unable to reverse AR document')
        }
    },

    async fetchCustomerAccounts(params: {
        companyId: string
        search?: string
        status?: string
        asOfDate?: string
        page?: number
        pageSize?: number
    }) {
        try {
            const query = new URLSearchParams({ companyId: params.companyId })
            if (params.search) query.set('search', params.search)
            if (params.status) query.set('status', params.status)
            if (params.asOfDate) query.set('asOfDate', params.asOfDate)
            if (params.page) query.set('page', String(params.page))
            if (params.pageSize) query.set('pageSize', String(params.pageSize))
            const { data } = await ErpAxiosBase.get<ArCustomerAccountList>(
                `${BASE}/customer-accounts?${query}`,
            )
            return data
        } catch (error) {
            throw toApiError(error, 'Unable to load customer financial accounts')
        }
    },

    async fetchCustomerAccount(customerId: string, companyId: string) {
        try {
            const { data } = await ErpAxiosBase.get<ArCustomerAccountDetail>(
                `${BASE}/customer-accounts/${customerId}?companyId=${companyId}`,
            )
            return data
        } catch (error) {
            throw toApiError(error, 'Unable to load customer financial account')
        }
    },

    async saveCustomerAccount(
        customerId: string,
        input: {
            companyId: string
            customerAccountGroup?: string
            reconciliationAccountId?: string | null
            paymentTermsId?: string | null
            creditLimit?: number | null
            postingBlocked?: boolean
            collectionBlocked?: boolean
            creditBlocked?: boolean
            status?: 'ACTIVE' | 'INACTIVE'
        },
    ) {
        try {
            const { data } = await ErpAxiosBase.put(
                `${BASE}/customer-accounts/${customerId}`,
                input,
            )
            return data
        } catch (error) {
            throw toApiError(error, 'Unable to save customer financial account')
        }
    },

    async fetchCollectionProposals(params: {
        companyId: string
        customerId?: string
        status?: string
        page?: number
        pageSize?: number
    }) {
        try {
            const query = new URLSearchParams({ companyId: params.companyId })
            if (params.customerId) query.set('customerId', params.customerId)
            if (params.status) query.set('status', params.status)
            if (params.page) query.set('page', String(params.page))
            if (params.pageSize) query.set('pageSize', String(params.pageSize))
            const { data } = await ErpAxiosBase.get<{
                rows: ArCollectionProposalRow[]
                total: number
            }>(`${BASE}/collection-proposals?${query}`)
            return data
        } catch (error) {
            throw toApiError(error, 'Unable to load collection proposals')
        }
    },

    async generateCollectionProposals(input: {
        companyId: string
        customerId?: string
        asOfDate?: string
        dueDateFrom?: string
        dueDateTo?: string
        minOverdueDays?: number
        agingBucket?: string
        minOutstandingAmount?: number
        expectedCollectionDate?: string
        remarks?: string
        openItemIds?: string[]
    }) {
        try {
            const { data } = await ErpAxiosBase.post<{
                createdCount: number
                proposals: ArCollectionProposalRow[]
            }>(`${BASE}/collection-proposals/generate`, input)
            return data
        } catch (error) {
            throw toApiError(error, 'Unable to generate collection proposals')
        }
    },

    async updateCollectionProposal(
        proposalId: string,
        input: {
            companyId: string
            status?: string
            followUpDate?: string
            expectedCollectionDate?: string
            promisedAmount?: number
            remarks?: string
            assignedUserId?: string
            cancelReason?: string
            lines?: Array<{
                openItemId: string
                included?: boolean
                proposedAmount?: number
            }>
        },
    ) {
        try {
            const { data } = await ErpAxiosBase.post<ArCollectionProposalRow>(
                `${BASE}/collection-proposals/${proposalId}`,
                input,
            )
            return data
        } catch (error) {
            throw toApiError(error, 'Unable to update collection proposal')
        }
    },
}

export type ArCustomerAccountRow = {
    customerId: string
    customerNumber: string
    customerName: string
    companyId: string
    company?: { id: string; code: string; name: string } | null
    reconciliationAccount?: {
        id: string
        accountCode: string
        accountName: string
    } | null
    paymentTerms?: { id: string; code: string; name: string } | null
    creditLimit: string
    creditExposure: string
    availableCredit: string
    outstandingReceivables: string
    overdueReceivables: string
    accountStatus: string
    postingBlocked: boolean
    collectionBlocked: boolean
    creditBlocked: boolean
}

export type ArCustomerAccountList = {
    page: number
    pageSize: number
    total: number
    totalPages: number
    asOfDate: string
    rows: ArCustomerAccountRow[]
}

export type ArCustomerAccountDetail = {
    customer: {
        id: string
        customerNumber: string
        companyName: string
        contactName?: string | null
        email?: string | null
        status: string
        creditLimit?: string | number | null
        customerAccountType?: string | null
    }
    companyId: string
    account: Record<string, unknown> | null
    creditProfile: Record<string, unknown> | null
    balances: {
        outstandingReceivables: string
        overdueReceivables: string
    }
    openItems: Array<Record<string, unknown>>
    reference: {
        paymentTerms: Array<{ id: string; code: string; name: string }>
        reconciliationAccounts: Array<{
            id: string
            accountCode: string
            accountName: string
        }>
    }
}

export type ArCollectionProposalRow = {
    id: string
    proposalNumber: string
    customerId: string
    status: string
    asOfDate: string
    expectedCollectionDate?: string | null
    followUpDate?: string | null
    currencyCode: string
    totalReceivable: string
    overdueAmount: string
    proposedAmount: string
    promisedAmount?: string | null
    collectedAmount: string
    remarks?: string | null
    assignedUserId?: string | null
    customer?: {
        id: string
        customerNumber: string
        companyName: string
        contactName?: string | null
    } | null
    lines?: Array<{
        id: string
        openItemId: string
        proposedAmount: string
        included: boolean
        openItem?: {
            id: string
            openAmount: string
            dueDate?: string | null
            document?: {
                referenceNumber?: string | null
                documentType?: string | null
            } | null
        } | null
    }>
}

export type ArCollectionReference = {
    paymentMethods: Array<{
        code: string
        label: string
        settlementPattern: string
    }>
    treasuryAccounts: Array<{
        id: string
        accountCode: string
        accountName: string
        paymentMethodCode: string | null
        glAccountId: string
        glAccount: { id: string; accountCode: string; accountName: string }
    }>
    bankGlAccounts: Array<{
        id: string
        accountCode: string
        accountName: string
    }>
}

export type ArPaymentRow = {
    id: string
    companyId: string
    customerId: string
    paymentNumber: string
    paymentDate: string
    postingDate?: string
    currencyCode: string
    totalAmount: string
    cashAmount: string
    allocatedAmount: string
    unallocatedAmount: string
    paymentMethodCode?: string | null
    paymentReference?: string | null
    remarks?: string | null
    status: string
    journalEntryId: string
    attachmentCount?: number
    customer?: {
        id: string
        customerNumber: string
        companyName: string
        contactName: string
    }
    journalEntry?: {
        id: string
        documentNumber: string | null
        status: string
    } | null
}

export type ArPaymentDetail = ArPaymentRow & {
    allocations: Array<{
        id: string
        openItemId: string
        amount: string
        status: string
        cashAmount?: string
        openItem?: {
            id: string
            itemType: string
            originalAmount: string
            openAmount: string
            document?: {
                referenceNumber: string | null
                documentDate?: string | null
                dueDate?: string | null
            } | null
        } | null
    }>
    attachments?: Array<{
        id: string
        fileName: string
        documentType: string
        uploadedAt: string
    }>
}

export type CreateArCollectionInput = {
    companyId: string
    customerId: string
    paymentDate: string
    postingDate?: string
    currencyCode: string
    totalAmount: number
    paymentMethodCode?: string
    bankAccountId?: string
    treasuryAccountId?: string
    paymentReference?: string
    remarks?: string
    idempotencyKey?: string
    allocations?: Array<{ openItemId: string; amount: number }>
    attachment?: {
        fileName: string
        contentBase64: string
        documentType?: string
        mimeType?: string
    }
}
