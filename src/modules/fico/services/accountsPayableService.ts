import ErpAxiosBase from '@/services/axios/ErpAxiosBase'
import { toApiError } from '@/modules/sd/services/apiError'
import type {
    ApAgingReport,
    ApClearingRow,
    ApOpenItemClearingHistory,
    ApDashboard,
    ApDocumentRow,
    ApOpenItemRow,
    ApPaymentProposalPreview,
    ApPaymentRun,
    ApPaymentRow,
    ApReconciliationReport,
    ApReferenceData,
    ApSupplierStatement,
    ApAdjustmentPreview,
    ApAdjustmentReasonOption,
    CreateApAdjustmentInput,
    CreateApClearingInput,
    CreateApDirectInvoiceInput,
    CreateApPaymentInput,
    CreateApPaymentRunInput,
} from '../types/accountsPayable'

const BASE = '/fico/accounts-payable'

type QueryValue = string | number | boolean | undefined | null

function queryString(query: Record<string, QueryValue>) {
    const params = new URLSearchParams()
    for (const [key, value] of Object.entries(query)) {
        if (value === undefined || value === null || value === '') continue
        params.set(key, String(value))
    }
    const text = params.toString()
    return text ? `?${text}` : ''
}

export const accountsPayableService = {
    async fetchDashboard(params: {
        companyId: string
        asOfDate?: string
        fromDate?: string
        toDate?: string
    }) {
        try {
            const { data } = await ErpAxiosBase.get<ApDashboard>(
                `${BASE}/dashboard${queryString(params)}`,
            )
            return data
        } catch (error) {
            throw toApiError(error, 'Unable to load AP dashboard')
        }
    },

    async fetchAging(companyId: string, asOfDate?: string) {
        try {
            const { data } = await ErpAxiosBase.get<ApAgingReport>(
                `${BASE}/aging${queryString({ companyId, asOfDate })}`,
            )
            return data
        } catch (error) {
            throw toApiError(error, 'Unable to load AP aging')
        }
    },

    async fetchReconciliation(companyId: string) {
        try {
            const { data } = await ErpAxiosBase.get<ApReconciliationReport>(
                `${BASE}/reconciliation${queryString({ companyId })}`,
            )
            return data
        } catch (error) {
            throw toApiError(error, 'Unable to load AP reconciliation')
        }
    },

    async fetchPaymentProposalPreview(companyId: string, asOfDate?: string) {
        try {
            const { data } = await ErpAxiosBase.get<ApPaymentProposalPreview[]>(
                `${BASE}/payment-proposals/preview${queryString({ companyId, asOfDate })}`,
            )
            return data
        } catch (error) {
            throw toApiError(error, 'Unable to load payment proposal preview')
        }
    },

    /** @deprecated Prefer fetchPaymentRuns / fetchPaymentProposalPreview */
    async fetchPaymentProposals(companyId: string, asOfDate?: string) {
        return this.fetchPaymentProposalPreview(companyId, asOfDate)
    },

    async fetchPaymentRuns(params: {
        companyId: string
        status?: string
        supplierId?: string
    }) {
        try {
            const { data } = await ErpAxiosBase.get<ApPaymentRun[]>(
                `${BASE}/payment-proposals${queryString(params)}`,
            )
            return data
        } catch (error) {
            throw toApiError(error, 'Unable to load payment runs')
        }
    },

    async fetchPaymentRun(id: string, companyId: string) {
        try {
            const { data } = await ErpAxiosBase.get<ApPaymentRun>(
                `${BASE}/payment-proposals/${id}${queryString({ companyId })}`,
            )
            return data
        } catch (error) {
            throw toApiError(error, 'Unable to load payment run')
        }
    },

    async createPaymentRun(payload: CreateApPaymentRunInput) {
        try {
            const { data } = await ErpAxiosBase.post<ApPaymentRun>(
                `${BASE}/payment-proposals`,
                payload,
            )
            return data
        } catch (error) {
            throw toApiError(error, 'Unable to create payment proposal')
        }
    },

    async generatePaymentRun(id: string, companyId: string) {
        try {
            const { data } = await ErpAxiosBase.post<ApPaymentRun>(
                `${BASE}/payment-proposals/${id}/generate`,
                { companyId },
            )
            return data
        } catch (error) {
            throw toApiError(error, 'Unable to generate payment proposal')
        }
    },

    async updatePaymentRunLines(
        id: string,
        payload: {
            companyId: string
            lines: Array<{
                lineId: string
                included?: boolean
                proposedAmount?: number
                overrideReason?: string
            }>
        },
    ) {
        try {
            const { data } = await ErpAxiosBase.put<ApPaymentRun>(
                `${BASE}/payment-proposals/${id}/lines`,
                payload,
            )
            return data
        } catch (error) {
            throw toApiError(error, 'Unable to update payment proposal lines')
        }
    },

    async submitPaymentRun(id: string, companyId: string) {
        try {
            const { data } = await ErpAxiosBase.post<ApPaymentRun>(
                `${BASE}/payment-proposals/${id}/submit`,
                { companyId },
            )
            return data
        } catch (error) {
            throw toApiError(error, 'Unable to submit payment proposal')
        }
    },

    async approvePaymentRun(id: string, companyId: string) {
        try {
            const { data } = await ErpAxiosBase.post<ApPaymentRun>(
                `${BASE}/payment-proposals/${id}/approve`,
                { companyId },
            )
            return data
        } catch (error) {
            throw toApiError(error, 'Unable to approve payment proposal')
        }
    },

    async rejectPaymentRun(id: string, companyId: string, reason: string) {
        try {
            const { data } = await ErpAxiosBase.post<ApPaymentRun>(
                `${BASE}/payment-proposals/${id}/reject`,
                { companyId, reason },
            )
            return data
        } catch (error) {
            throw toApiError(error, 'Unable to reject payment proposal')
        }
    },

    async cancelPaymentRun(id: string, companyId: string, reason?: string) {
        try {
            const { data } = await ErpAxiosBase.post<ApPaymentRun>(
                `${BASE}/payment-proposals/${id}/cancel`,
                { companyId, reason },
            )
            return data
        } catch (error) {
            throw toApiError(error, 'Unable to cancel payment proposal')
        }
    },

    async convertPaymentRun(id: string, companyId: string) {
        try {
            const { data } = await ErpAxiosBase.post<ApPaymentRun>(
                `${BASE}/payment-proposals/${id}/convert`,
                { companyId },
            )
            return data
        } catch (error) {
            throw toApiError(error, 'Unable to convert payment proposal')
        }
    },

    async fetchSupplierStatement(params: {
        companyId: string
        supplierId: string
        fromDate?: string
        toDate?: string
    }) {
        try {
            const { data } = await ErpAxiosBase.get<ApSupplierStatement>(
                `${BASE}/supplier-statement${queryString(params)}`,
            )
            return data
        } catch (error) {
            throw toApiError(error, 'Unable to load supplier statement')
        }
    },

    async fetchReferenceData(companyId: string, supplierId?: string) {
        try {
            const { data } = await ErpAxiosBase.get<ApReferenceData>(
                `${BASE}/reference-data${queryString({ companyId, supplierId })}`,
            )
            return data
        } catch (error) {
            throw toApiError(error, 'Unable to load AP reference data')
        }
    },

    async fetchSupplierAccount(supplierId: string, companyId: string) {
        try {
            const { data } = await ErpAxiosBase.get<Record<string, unknown>>(
                `${BASE}/supplier-accounts/${supplierId}${queryString({ companyId })}`,
            )
            return data
        } catch (error) {
            throw toApiError(error, 'Unable to load supplier financial profile')
        }
    },

    async saveSupplierAccount(
        supplierId: string,
        payload: Record<string, unknown>,
    ) {
        try {
            const { data } = await ErpAxiosBase.put<Record<string, unknown>>(
                `${BASE}/supplier-accounts/${supplierId}`,
                payload,
            )
            return data
        } catch (error) {
            throw toApiError(error, 'Unable to save supplier financial profile')
        }
    },

    async saveSupplierBankApproval(
        supplierId: string,
        bankAccountId: string,
        payload: Record<string, unknown>,
    ) {
        try {
            const { data } = await ErpAxiosBase.put<Record<string, unknown>>(
                `${BASE}/supplier-accounts/${supplierId}/bank-approvals/${bankAccountId}`,
                payload,
            )
            return data
        } catch (error) {
            throw toApiError(error, 'Unable to save supplier bank approval')
        }
    },

    async fetchSupplierAudit(supplierId: string, companyId: string) {
        try {
            const { data } = await ErpAxiosBase.get<Array<Record<string, unknown>>>(
                `${BASE}/supplier-audit${queryString({ companyId, supplierId })}`,
            )
            return data
        } catch (error) {
            throw toApiError(error, 'Unable to load supplier audit history')
        }
    },

    async changeDueDate(
        documentId: string,
        payload: { companyId: string; dueDate: string; reason: string },
    ) {
        try {
            const { data } = await ErpAxiosBase.post<Record<string, unknown>>(
                `${BASE}/documents/${documentId}/change-due-date`,
                payload,
            )
            return data
        } catch (error) {
            throw toApiError(error, 'Unable to change AP due date')
        }
    },

    async previewDirectSupplierInvoice(payload: Record<string, unknown>) {
        try {
            const { data } = await ErpAxiosBase.post<Record<string, unknown>>(
                `${BASE}/supplier-invoices/preview`,
                payload,
            )
            return data
        } catch (error) {
            throw toApiError(error, 'Unable to preview supplier invoice accounting')
        }
    },

    async fetchOpenItems(params: {
        companyId: string
        supplierId?: string
        branchId?: string
        currencyCode?: string
        status?: string
        overdueOnly?: boolean
        paymentBlocked?: boolean
        asOfDate?: string
        dueDateFrom?: string
        dueDateTo?: string
        postingDateFrom?: string
        postingDateTo?: string
    }) {
        try {
            const { data } = await ErpAxiosBase.get<ApOpenItemRow[]>(
                `${BASE}/open-items${queryString({
                    ...params,
                    overdueOnly: params.overdueOnly ? true : undefined,
                    paymentBlocked:
                        params.paymentBlocked === undefined
                            ? undefined
                            : params.paymentBlocked,
                })}`,
            )
            return data
        } catch (error) {
            throw toApiError(error, 'Unable to load AP open items')
        }
    },

    async fetchDocuments(params: {
        companyId: string
        supplierId?: string
        documentType?: string
        status?: string
        search?: string
    }) {
        try {
            const { data } = await ErpAxiosBase.get<ApDocumentRow[]>(
                `${BASE}/documents${queryString(params)}`,
            )
            return data
        } catch (error) {
            throw toApiError(error, 'Unable to load AP documents')
        }
    },

    async fetchDocument(documentId: string, companyId: string) {
        try {
            const { data } = await ErpAxiosBase.get<ApDocumentRow & Record<string, unknown>>(
                `${BASE}/documents/${documentId}${queryString({ companyId })}`,
            )
            return data
        } catch (error) {
            throw toApiError(error, 'Unable to load AP document')
        }
    },

    async fetchPayments(params: {
        companyId: string
        supplierId?: string
        status?: string
    }) {
        try {
            const { data } = await ErpAxiosBase.get<ApPaymentRow[]>(
                `${BASE}/payments${queryString(params)}`,
            )
            return data
        } catch (error) {
            throw toApiError(error, 'Unable to load AP payments')
        }
    },

    async fetchClearings(params: {
        companyId: string
        supplierId?: string
        status?: string
    }) {
        try {
            const { data } = await ErpAxiosBase.get<ApClearingRow[]>(
                `${BASE}/clearings${queryString(params)}`,
            )
            return data
        } catch (error) {
            throw toApiError(error, 'Unable to load AP clearings')
        }
    },

    async fetchOpenItemClearingHistory(openItemId: string, companyId: string) {
        try {
            const { data } = await ErpAxiosBase.get<ApOpenItemClearingHistory>(
                `${BASE}/open-items/${openItemId}/clearing-history${queryString({ companyId })}`,
            )
            return data
        } catch (error) {
            throw toApiError(error, 'Unable to load AP clearing history')
        }
    },

    async postPayment(input: CreateApPaymentInput) {
        try {
            const { data } = await ErpAxiosBase.post<{
                id: string
                paymentNumber?: string
                duplicate?: boolean
            }>(`${BASE}/payments`, input)
            return data
        } catch (error) {
            throw toApiError(error, 'Unable to post supplier payment')
        }
    },

    async downloadPaymentVoucher(paymentId: string, companyId: string) {
        try {
            const { data } = await ErpAxiosBase.get<Blob>(
                `${BASE}/payments/${paymentId}/voucher${queryString({ companyId })}`,
                { responseType: 'blob' },
            )
            const url = URL.createObjectURL(data)
            window.open(url, '_blank', 'noopener,noreferrer')
            setTimeout(() => URL.revokeObjectURL(url), 60_000)
        } catch (error) {
            throw toApiError(error, 'Unable to download payment voucher')
        }
    },

    async fetchAdjustmentReasons(documentType?: string) {
        try {
            const { data } = await ErpAxiosBase.get<ApAdjustmentReasonOption[]>(
                `${BASE}/adjustment-reasons${queryString({ documentType })}`,
            )
            return data
        } catch (error) {
            throw toApiError(error, 'Unable to load AP adjustment reasons')
        }
    },

    async previewAdjustment(input: CreateApAdjustmentInput) {
        try {
            const { data } = await ErpAxiosBase.post<ApAdjustmentPreview>(
                `${BASE}/documents/preview`,
                input,
            )
            return data
        } catch (error) {
            throw toApiError(error, 'Unable to preview AP adjustment')
        }
    },

    async postAdjustment(input: CreateApAdjustmentInput) {
        try {
            const { data } = await ErpAxiosBase.post<{
                id: string
                journalEntryId?: string
                documentNumber?: string
                duplicate?: boolean
                created?: boolean
                reasonCode?: string | null
            }>(`${BASE}/documents`, input)
            return data
        } catch (error) {
            throw toApiError(error, 'Unable to post AP adjustment')
        }
    },

    async postDirectSupplierInvoice(input: CreateApDirectInvoiceInput) {
        try {
            const { data } = await ErpAxiosBase.post<{
                id: string
                journalEntryId?: string
                duplicate?: boolean
                created?: boolean
            }>(`${BASE}/supplier-invoices`, input)
            return data
        } catch (error) {
            throw toApiError(error, 'Unable to post supplier invoice')
        }
    },

    async postClearing(input: CreateApClearingInput) {
        try {
            const { data } = await ErpAxiosBase.post<{
                id: string
                clearingNumber?: string
                duplicate?: boolean
            }>(`${BASE}/clearings`, input)
            return data
        } catch (error) {
            throw toApiError(error, 'Unable to post AP clearing')
        }
    },

    async resetClearing(input: {
        clearingId: string
        companyId: string
        reason: string
        postingDate?: string
    }) {
        try {
            const { data } = await ErpAxiosBase.post(
                `${BASE}/clearings/${input.clearingId}/reset`,
                {
                    companyId: input.companyId,
                    reason: input.reason,
                    postingDate: input.postingDate,
                },
            )
            return data
        } catch (error) {
            throw toApiError(error, 'Unable to reset AP clearing')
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
            throw toApiError(error, 'Unable to reverse AP clearing')
        }
    },
}