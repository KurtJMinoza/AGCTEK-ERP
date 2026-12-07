import ErpAxiosBase from '@/services/axios/ErpAxiosBase'
import type { SalesOrderAccountingSnapshot } from './salesOrderFinanceService'

export type ExtPlatformReceivableSnapshot = {
    arDocumentId: string | null
    invoiceReference: string | null
    platformCode: string | null
    platformName: string | null
    shopName: string | null
    companyName: string | null
    externalOrderRef: string | null
    branchId: string | null
    branchCode: string | null
    settledAmount: string | null
    openAmount: string | null
    originalAmount: string | null
    openItemStatus: string | null
    customerId: string | null
    customerName: string | null
    dueDate: string | null
}

export type ExtPlatformAccountingSnapshot = {
    transactionId: string
    transactionNumber: string
    companyId: string
    status: string
    paymentStatus: string
    accountingStatus: string
    settlementStatus: string
    revenuePostingStatus: string
    inventoryPostingStatus: string
    feePostingStatus: string
    settlementPostingStatus: string
    grossSales: string
    discounts: string
    costOfGoodsSold: string
    expectedSettlement: string
    actualSettlement: string | null
    outstandingReceivable: string | null
    grossProfit: string
    profitAfterMarketplaceFees: string
    profitAfterMarketplaceFeesIsEstimated: boolean
    platformFees: string
    actualPlatformFees: string | null
    actualPayout: string | null
    settledAt: string | null
    settlementJournalEntryId: string | null
    settlementEvidenceReference: string | null
    feeAccounting: Array<{
        snapshotId: string
        code: string
        name: string
        classification: string
        estimatedAmount: string
        actualAmount: string | null
        recognitionPolicy: string
        recognitionMode: string
        postingStatus: string
        journalEntryId: string | null
        reversalJournalEntryId: string | null
        glAccountCode: string | null
        offsetAccountCode: string | null
        accountingEventId: string | null
    }>
    settlementRecords: Array<{
        id: string
        settlementNumber: string
        referenceNumber: string | null
        externalStatementId: string | null
        evidenceReference: string | null
        settlementDate: string
        grossReceivableAmount: string
        deductionTotal: string
        netPayout: string
        matchedGrossAmount: string
        unmatchedAmount: string
        status: string
        journalEntryId: string | null
        bankAccountCode: string
        bankAccountName: string
        deductions: Array<{ classification: string; amount: string; glAccountId: string; glAccountCode: string | null; description: string | null }>
    }>
    recordedByUserId: string | null
    recordedByName: string | null
    recordedByEmployeeCode: string | null
    approvedByUserId: string | null
    approvedByName: string | null
    approvedByEmployeeCode: string | null
    receivable: ExtPlatformReceivableSnapshot | null
    journals: SalesOrderAccountingSnapshot['journals']
    accountingEvents: SalesOrderAccountingSnapshot['accountingEvents']
}

export type RecordExtPlatformSettlementInput = {
    companyId: string
    treasuryAccountId: string
    settlementDate: string
    postingDate?: string
    settlementAmount: number
    actualPayout: number
    actualPlatformFees?: number
    actualDeductions?: Array<{
        snapshotId: string
        classification: string
        amount: number
        description?: string
    }>
    settlementReference: string
    settlementEvidenceReference?: string
    remarks?: string
    attachment?: {
        fileName: string
        contentBase64: string
        documentType?: string
        mimeType?: string
    }
}

export async function recordExtPlatformSettlement(
    transactionId: string,
    input: RecordExtPlatformSettlementInput,
) {
    const { data } = await ErpAxiosBase.post(
        `/sd/ext-platform/transactions/${transactionId}/settlement`,
        input,
    )
    return data
}

export async function fetchExtPlatformAccounting(
    transactionId: string,
    companyId?: string,
): Promise<ExtPlatformAccountingSnapshot> {
    const { data } = await ErpAxiosBase.get<ExtPlatformAccountingSnapshot>(
        `/sd/ext-platform/transactions/${transactionId}/accounting`,
        { params: companyId ? { companyId } : undefined },
    )
    return data
}

export async function retryExtPlatformAccounting(
    transactionId: string,
): Promise<ExtPlatformAccountingSnapshot> {
    const { data } = await ErpAxiosBase.post<{
        snapshot: ExtPlatformAccountingSnapshot
    }>(`/sd/ext-platform/transactions/${transactionId}/accounting/retry`)
    return data.snapshot
}

export async function reverseExtPlatformFeeAccounting(
    transactionId: string,
    snapshotId: string,
    input: { companyId: string; reason: string; postingDate?: string },
): Promise<ExtPlatformAccountingSnapshot> {
    const { data } = await ErpAxiosBase.post<ExtPlatformAccountingSnapshot>(
        `/sd/ext-platform/transactions/${transactionId}/fees/${snapshotId}/reverse`,
        input,
    )
    return data
}
