import ErpAxiosBase from '@/services/axios/ErpAxiosBase'
import { toApiError } from './apiError'
import type {
    SalesSource,
    ExtPlatformTransaction,
    ExtPlatformTransactionListResult,
    ExtPlatformReportSummary,
    CreateExtPlatformTransactionInput,
    ExtPlatformTaxPreview,
    ExtPlatformStock,
    UpdateExtPlatformTransactionInput,
    ExtPlatformStatusHistoryEntry,
    ExternalPlatformShop,
    ExternalPlatformFeeRule,
    ExternalPlatformShopPrice,
    ExternalPlatformPricingTemplate,
} from '../types/extPlatform'

export type {
    SalesSource,
    ExtPlatformTransaction,
    ExtPlatformTransactionListResult,
    ExtPlatformReportSummary,
    CreateExtPlatformTransactionInput,
    ExternalPlatformShop,
    ExternalPlatformFeeRule,
    ExternalPlatformShopPrice,
    ExternalPlatformPricingTemplate,
}

const BASE = '/sd/ext-platform'

export type ExternalPlatformPricingTemplateInput = {
    name: string
    description?: string
    companyId: string
    salesSourceId: string
    shopId?: string
    pricingMethod: string
    pricingValue: number
    effectiveFrom: string
    effectiveTo?: string
    feeRules: Array<Record<string, unknown>>
}

export async function fetchExternalPlatformPricingTemplates(params: {
    companyId?: string
    salesSourceId?: string
    shopId?: string
    status?: string
} = {}): Promise<ExternalPlatformPricingTemplate[]> {
    const { data } = await ErpAxiosBase.get<ExternalPlatformPricingTemplate[]>(
        `${BASE}/pricing-fee-templates`, { params },
    )
    return data
}

export async function saveExternalPlatformPricingTemplate(
    input: ExternalPlatformPricingTemplateInput,
    id?: string,
): Promise<ExternalPlatformPricingTemplate> {
    try {
        const { data } = id
            ? await ErpAxiosBase.patch<ExternalPlatformPricingTemplate>(`${BASE}/pricing-fee-templates/${id}`, input)
            : await ErpAxiosBase.post<ExternalPlatformPricingTemplate>(`${BASE}/pricing-fee-templates`, input)
        return data
    } catch (error) {
        throw toApiError(error, 'Unable to save pricing template')
    }
}

export async function duplicateExternalPlatformPricingTemplate(id: string) {
    const { data } = await ErpAxiosBase.post<ExternalPlatformPricingTemplate>(`${BASE}/pricing-fee-templates/${id}/duplicate`)
    return data
}

export async function setExternalPlatformPricingTemplateStatus(id: string, status: 'ACTIVE' | 'INACTIVE' | 'ARCHIVED') {
    const { data } = await ErpAxiosBase.patch<ExternalPlatformPricingTemplate>(`${BASE}/pricing-fee-templates/${id}/status`, { status })
    return data
}

export async function previewExternalPlatformPricingTemplate(id: string, input: {
    companyId: string; shopId?: string; productIds?: string[]; categories?: string[]; allEligible?: boolean; effectiveFrom: string; productPriceOverrides?: Array<{ productId: string; price: number }>
}) {
    const { data } = await ErpAxiosBase.post<{ templateId: string; version: number; products: Array<{
        productId: string; sku: string; productName: string; originalSrp: number | string; platformPrice: number | string; priceSource: string;
        totalDeductions: number | string; expectedPayout: number | string; estimatedProfitAfterFees: number | string | null; feeBreakdown: Array<{ code: string; name: string; amount: number | string }>
    }> }>(`${BASE}/pricing-fee-templates/${id}/preview`, input)
    return { ...data, products: data.products.map(row => ({
        productId: row.productId, sku: row.sku, name: row.productName, originalSrp: Number(row.originalSrp),
        platformPrice: Number(row.platformPrice), pricingSource: row.priceSource, feeTotal: Number(row.totalDeductions),
        expectedPayout: Number(row.expectedPayout), cost: null, profitAfterFees: row.estimatedProfitAfterFees == null ? null : Number(row.estimatedProfitAfterFees),
        feeBreakdown: row.feeBreakdown.map(fee => ({ ...fee, amount: Number(fee.amount) })),
    })) }
}

export async function applyExternalPlatformPricingTemplate(id: string, input: {
    companyId: string; shopId?: string; productIds?: string[]; categories?: string[]; allEligible?: boolean; effectiveFrom: string; productPriceOverrides?: Array<{ productId: string; price: number }>
}) {
    const { data } = await ErpAxiosBase.post<{ assignedCount: number; assignmentIds: string[]; templateId: string; templateVersion: number }>(`${BASE}/pricing-fee-templates/${id}/apply`, input)
    return data
}

// ── Sales Sources ──

export async function fetchSalesSources(): Promise<SalesSource[]> {
    try {
        const { data } = await ErpAxiosBase.get<SalesSource[]>(
            `${BASE}/sources`,
        )
        return data
    } catch (error) {
        throw toApiError(error, 'Unable to load sales sources')
    }
}

export async function createSalesSource(
    input: Pick<SalesSource, 'code' | 'name'> & {
        description?: string
        badgeColor?: string
    },
): Promise<SalesSource> {
    try {
        const { data } = await ErpAxiosBase.post<SalesSource>(
            `${BASE}/sources`,
            input,
        )
        return data
    } catch (error) {
        throw toApiError(error, 'Unable to create sales source')
    }
}

export async function updateSalesSource(
    id: string,
    input: Partial<
        Pick<
            SalesSource,
            | 'name'
            | 'description'
            | 'badgeColor'
            | 'isActive'
            | 'sortOrder'
            | 'saleTaxPolicy'
            | 'revenueRecognitionPolicy'
            | 'paymentEntitlementPolicy'
        >
    >,
): Promise<SalesSource> {
    try {
        const { data } = await ErpAxiosBase.patch<SalesSource>(
            `${BASE}/sources/${id}`,
            input,
        )
        return data
    } catch (error) {
        throw toApiError(error, 'Unable to update sales source')
    }
}

export async function fetchExternalPlatformShops(
    params: { salesSourceId?: string; companyId?: string } = {},
): Promise<ExternalPlatformShop[]> {
    try {
        const { data } = await ErpAxiosBase.get<ExternalPlatformShop[]>(
            `${BASE}/shops`,
            { params },
        )
        return data
    } catch (error) {
        throw toApiError(error, 'Unable to load external platform shops')
    }
}

export async function createExternalPlatformShop(
    salesSourceId: string,
    input: {
        code: string
        name: string
        companyId: string
        description?: string
        defaultPricingMethod?: string
        defaultPricingValue?: number
    },
): Promise<ExternalPlatformShop> {
    try {
        const { data } = await ErpAxiosBase.post<ExternalPlatformShop>(
            `${BASE}/sources/${salesSourceId}/shops`,
            input,
        )
        return data
    } catch (error) {
        throw toApiError(error, 'Unable to create shop configuration')
    }
}

export async function updateExternalPlatformShop(
    id: string,
    input: Partial<{
        name: string
        description: string
        companyId: string
        defaultPricingMethod: string
        defaultPricingValue: number
        isActive: boolean
        marketplaceCustomerId: string | null
        defaultSettlementTreasuryAccountId: string | null
    }>,
): Promise<ExternalPlatformShop> {
    try {
        const { data } = await ErpAxiosBase.patch<ExternalPlatformShop>(
            `${BASE}/shops/${id}`,
            input,
        )
        return data
    } catch (error) {
        throw toApiError(error, 'Unable to update shop configuration')
    }
}

export async function deleteExternalPlatformShop(id: string): Promise<void> {
    try {
        await ErpAxiosBase.delete(`${BASE}/shops/${id}`)
    } catch (error) {
        throw toApiError(error, 'Unable to delete connected shop')
    }
}

export async function fetchExternalPlatformFeeRules(params: {
    salesSourceId: string
    shopId?: string
    activeOnly?: boolean
}): Promise<ExternalPlatformFeeRule[]> {
    try {
        const { data } = await ErpAxiosBase.get<ExternalPlatformFeeRule[]>(
            `${BASE}/fee-rules`,
            { params },
        )
        return data
    } catch (error) {
        throw toApiError(error, 'Unable to load platform fees')
    }
}

export type FeeGlAccountOption = {
    id: string
    accountCode: string
    accountName: string
    accountType: string
    isReconciliationAccount: boolean
    reconciliationType: string | null
    postingEligible: boolean
    categoryEligible: boolean
}

export type MarketplaceFeeReceivableOption = {
    companyId: string
    salesSourceId: string
    shopId: string | null
    customerId: string | null
    customerName: string | null
    account: { id: string; accountCode: string; accountName: string } | null
    error: string | null
}

export async function fetchExternalPlatformFeeAccountOptions(
    companyId: string,
    salesSourceId?: string,
    shopId?: string,
) {
    const { data } = await ErpAxiosBase.get<{
        companyId: string
        accounts: Record<string, FeeGlAccountOption[]>
        marketplaceReceivable: MarketplaceFeeReceivableOption | null
    }>(`${BASE}/fee-account-options`, {
        params: { companyId, salesSourceId, shopId },
    })
    return data
}

export async function fetchExternalPlatformFeeTaxOptions(companyId: string) {
    const { data } = await ErpAxiosBase.get<Array<{
        id: string
        code: string
        name: string
        taxType: string
        taxCategory: string
        calculationMethod: string
        isRecoverable: boolean
        rate: number | null
        rateUnit: string | null
        isDefault?: boolean
    }>>(`${BASE}/fee-tax-options`, { params: { companyId } })
    return data
}

export async function previewExternalPlatformFees(input: {
    salesSourceId: string
    shopId: string
    companyId?: string
    transactionDate: string
    lines: Array<{
        productId: string
        productCategory?: string
        quantity: number
        unitPrice: number
        lineSubtotal: number
        grossAmount: number
    }>
}): Promise<{
    total: number | string
    expectedSettlement: number | string
    breakdown: Array<{ code: string; name: string; estimatedAmount: number | string }>
}> {
    const { data } = await ErpAxiosBase.post(`${BASE}/fee-rules/preview`, input)
    return data
}

export async function bulkSaveExternalPlatformFeeRules(input: {
    salesSourceId: string
    shopId?: string
    companyId?: string
    items: Array<Record<string, unknown>>
}): Promise<{ data: ExternalPlatformFeeRule[]; count: number }> {
    try {
        const { data } = await ErpAxiosBase.post<{
            data: ExternalPlatformFeeRule[]
            count: number
        }>(`${BASE}/fee-rules/bulk`, input)
        return data
    } catch (error) {
        throw toApiError(error, 'Unable to save platform fees')
    }
}

export async function deleteExternalPlatformFeeRule(id: string): Promise<void> {
    try {
        await ErpAxiosBase.delete(`${BASE}/fee-rules/${id}`)
    } catch (error) {
        throw toApiError(error, 'Unable to delete platform fee rule')
    }
}

export async function fetchExternalPlatformShopPrices(
    scope: { shopId?: string; salesSourceId?: string; companyId?: string },
    productId?: string,
    activeOnly = true,
): Promise<ExternalPlatformShopPrice[]> {
    try {
        const { data } = await ErpAxiosBase.get<ExternalPlatformShopPrice[]>(
            `${BASE}/shop-prices`,
            { params: { ...scope, productId, activeOnly } },
        )
        return data
    } catch (error) {
        throw toApiError(error, 'Unable to load shop prices')
    }
}

export async function deleteExternalPlatformShopPrice(
    id: string,
): Promise<void> {
    try {
        await ErpAxiosBase.delete(`${BASE}/shop-prices/${id}`)
    } catch (error) {
        throw toApiError(error, 'Unable to remove shop price')
    }
}

export async function bulkSaveExternalPlatformShopPrices(input: {
    shopId?: string
    salesSourceId?: string
    companyId?: string
    validFrom: string
    validTo?: string
    items: Array<{ productId: string; variantId?: string; price: number; pricingMethod?: string }>
}): Promise<{ data: ExternalPlatformShopPrice[]; count: number }> {
    try {
        const { data } = await ErpAxiosBase.post<{
            data: ExternalPlatformShopPrice[]
            count: number
        }>(`${BASE}/shop-prices/bulk`, input)
        return data
    } catch (error) {
        throw toApiError(error, 'Unable to save shop prices')
    }
}

export async function deleteSalesSource(id: string): Promise<void> {
    try {
        await ErpAxiosBase.delete(`${BASE}/sources/${id}`)
    } catch (error) {
        throw toApiError(error, 'Unable to delete sales source')
    }
}

// ── Transactions ──

export async function fetchExtPlatformTransactions(params: {
    companyId?: string
    salesSourceId?: string
    branchId?: string
    status?: string
    search?: string
    from?: string
    to?: string
    limit?: number
    offset?: number
}): Promise<ExtPlatformTransactionListResult> {
    try {
        const { data } =
            await ErpAxiosBase.get<ExtPlatformTransactionListResult>(
                `${BASE}/transactions`,
                { params },
            )
        return data
    } catch (error) {
        throw toApiError(error, 'Unable to load transactions')
    }
}

export async function fetchExtPlatformTransaction(
    id: string,
): Promise<ExtPlatformTransaction> {
    try {
        const { data } = await ErpAxiosBase.get<ExtPlatformTransaction>(
            `${BASE}/transactions/${id}`,
        )
        return data
    } catch (error) {
        throw toApiError(error, 'Unable to load transaction')
    }
}

export async function createExtPlatformTransaction(
    input: CreateExtPlatformTransactionInput,
): Promise<ExtPlatformTransaction> {
    try {
        const { data } = await ErpAxiosBase.post<ExtPlatformTransaction>(
            `${BASE}/transactions`,
            input,
        )
        return data
    } catch (error) {
        throw toApiError(error, 'Unable to create transaction')
    }
}

/** Live MM availability for catalog items (max 2000 per call). */
export async function fetchExtPlatformStock(
    items: Array<{ productId: string; variantId?: string }>,
    scope?: {
        companyId?: string
        branchId?: string
        warehouseId?: string
    },
): Promise<ExtPlatformStock[]> {
    try {
        const { data } = await ErpAxiosBase.post<ExtPlatformStock[]>(
            `${BASE}/stock`,
            { items, ...scope },
        )
        return data
    } catch (error) {
        throw toApiError(error, 'Unable to load stock')
    }
}

/** SD tax determination dry-run; nothing is saved. */
export async function previewExtPlatformTransaction(input: {
    companyId: string
    salesSourceId?: string
    shopId?: string
    branchId?: string
    warehouseId?: string
    transactionDate: string
    isCompanyInventory?: boolean
    platformFees?: number
    lines: CreateExtPlatformTransactionInput['lines']
}): Promise<ExtPlatformTaxPreview> {
    try {
        const { data } = await ErpAxiosBase.post<ExtPlatformTaxPreview>(
            `${BASE}/transactions/preview`,
            input,
        )
        return data
    } catch (error) {
        throw toApiError(error, 'Unable to calculate tax')
    }
}

export async function updateExtPlatformTransaction(
    id: string,
    input: UpdateExtPlatformTransactionInput,
): Promise<ExtPlatformTransaction> {
    try {
        const { data } = await ErpAxiosBase.patch<ExtPlatformTransaction>(
            `${BASE}/transactions/${id}`,
            input,
        )
        return data
    } catch (error) {
        throw toApiError(error, 'Unable to update transaction')
    }
}

export async function updateExtPlatformTransactionStatus(
    id: string,
    status: string,
): Promise<ExtPlatformTransaction> {
    try {
        const { data } = await ErpAxiosBase.patch<ExtPlatformTransaction>(
            `${BASE}/transactions/${id}/status`,
            { status },
        )
        return data
    } catch (error) {
        throw toApiError(error, 'Unable to update transaction status')
    }
}

/** Re-links and repairs the MM picking, packing and shipment records of an order. */
export async function reconcileExtPlatformMm(
    id: string,
): Promise<ExtPlatformTransaction> {
    try {
        const { data } = await ErpAxiosBase.post<ExtPlatformTransaction>(
            `${BASE}/transactions/${id}/reconcile-mm`,
        )
        return data
    } catch (error) {
        throw toApiError(error, 'Unable to sync with Warehouse Management')
    }
}

/** Active SCM couriers offered as courier choices in the dispatch form. */
export async function fetchExtPlatformCouriers(): Promise<
    Array<{ id: string; code: string; name: string }>
> {
    try {
        const { data } = await ErpAxiosBase.get<{
            data?: Array<{ id: string; code: string; name: string }>
        }>('/scm/carriers', {
            params: { isActive: 'true', pageSize: 100 },
        })
        return (data?.data ?? []).map((carrier) => ({
            id: carrier.id,
            code: carrier.code,
            name: carrier.name,
        }))
    } catch (error) {
        throw toApiError(error, 'Unable to load couriers')
    }
}

export async function fetchExtPlatformStatusHistory(
    id: string,
): Promise<ExtPlatformStatusHistoryEntry[]> {
    try {
        const { data } = await ErpAxiosBase.get<
            ExtPlatformStatusHistoryEntry[]
        >(`${BASE}/transactions/${id}/history`)
        return data
    } catch (error) {
        throw toApiError(error, 'Unable to load status history')
    }
}

export async function confirmExtPlatformOrder(
    id: string,
    payload: {
        warehouseId?: string
        allowPartialReservation?: boolean
        notes?: string
    } = {},
): Promise<ExtPlatformTransaction> {
    try {
        const { data } = await ErpAxiosBase.post<ExtPlatformTransaction>(
            `${BASE}/transactions/${id}/confirm`,
            payload,
        )
        return data
    } catch (error) {
        throw toApiError(error, 'Unable to confirm order')
    }
}

export async function startExtPlatformPicking(
    id: string,
    payload: { notes?: string } = {},
): Promise<ExtPlatformTransaction> {
    try {
        const { data } = await ErpAxiosBase.post<ExtPlatformTransaction>(
            `${BASE}/transactions/${id}/start-picking`,
            payload,
        )
        return data
    } catch (error) {
        throw toApiError(error, 'Unable to start picking')
    }
}

export async function recordExtPlatformPick(
    id: string,
    payload: {
        lines: Array<{
            lineId: string
            pickedQuantity: number
            warehouseId?: string
            storageBinId?: string
            batchId?: string
            batchNumber?: string
            lotNumber?: string
        }>
        completePicking?: boolean
        notes?: string
    },
): Promise<ExtPlatformTransaction> {
    try {
        const { data } = await ErpAxiosBase.post<ExtPlatformTransaction>(
            `${BASE}/transactions/${id}/record-pick`,
            payload,
        )
        return data
    } catch (error) {
        throw toApiError(error, 'Unable to record picked quantities')
    }
}

export async function startExtPlatformPacking(
    id: string,
    payload: { notes?: string } = {},
): Promise<ExtPlatformTransaction> {
    try {
        const { data } = await ErpAxiosBase.post<ExtPlatformTransaction>(
            `${BASE}/transactions/${id}/start-packing`,
            payload,
        )
        return data
    } catch (error) {
        throw toApiError(error, 'Unable to start packing')
    }
}

export async function verifyExtPlatformPacking(
    id: string,
    payload: {
        verified: boolean
        packageReference?: string
        packingNotes?: string
        lines?: Array<{ lineId: string; packedQuantity: number }>
    },
): Promise<ExtPlatformTransaction> {
    try {
        const { data } = await ErpAxiosBase.post<ExtPlatformTransaction>(
            `${BASE}/transactions/${id}/verify-packing`,
            payload,
        )
        return data
    } catch (error) {
        throw toApiError(error, 'Unable to verify packing')
    }
}

/** Package and logistics information for the unified dispatch flow. */
export type ExtPlatformDispatchLogisticsInput = {
    fulfillmentMethod?: string
    carrierId?: string
    courierName?: string
    trackingNumber?: string
    shippingLabelRef?: string
    weight?: number
    length?: number
    width?: number
    height?: number
    shipToName?: string
    shipToAddress?: string
}

/**
 * Completes MM packing, marks the package READY_FOR_DISPATCH and releases it to
 * SCM. No stock is posted; Goods Issue stays a separate confirmation.
 */
export async function readyForDispatchExtPlatformOrder(
    id: string,
    payload: ExtPlatformDispatchLogisticsInput & { notes?: string } = {},
): Promise<ExtPlatformTransaction> {
    try {
        const { data } = await ErpAxiosBase.post<ExtPlatformTransaction>(
            `${BASE}/transactions/${id}/ready-for-dispatch`,
            payload,
        )
        return data
    } catch (error) {
        throw toApiError(error, 'Unable to mark the order ready for dispatch')
    }
}

export async function shipExtPlatformOrder(
    id: string,
    payload: ExtPlatformDispatchLogisticsInput & {
        partialShipment?: boolean
        notes?: string
    } = {},
): Promise<ExtPlatformTransaction> {
    try {
        const { data } = await ErpAxiosBase.post<ExtPlatformTransaction>(
            `${BASE}/transactions/${id}/ship`,
            payload,
        )
        return data
    } catch (error) {
        throw toApiError(error, 'Unable to confirm shipment')
    }
}

export async function deliverExtPlatformOrder(
    id: string,
    payload: { proofOfDeliveryRef?: string; notes?: string } = {},
): Promise<ExtPlatformTransaction> {
    try {
        const { data } = await ErpAxiosBase.post<ExtPlatformTransaction>(
            `${BASE}/transactions/${id}/deliver`,
            payload,
        )
        return data
    } catch (error) {
        throw toApiError(error, 'Unable to mark order delivered')
    }
}

export async function completeExtPlatformOrder(
    id: string,
    payload: { notes?: string } = {},
): Promise<ExtPlatformTransaction> {
    try {
        const { data } = await ErpAxiosBase.post<ExtPlatformTransaction>(
            `${BASE}/transactions/${id}/complete`,
            payload,
        )
        return data
    } catch (error) {
        throw toApiError(error, 'Unable to complete order')
    }
}

/** Voids a confirmed / approved sale; an approved company-owned sale returns its stock. */
export async function voidExtPlatformTransaction(
    id: string,
    reason: string,
): Promise<ExtPlatformTransaction> {
    try {
        const { data } = await ErpAxiosBase.post<ExtPlatformTransaction>(
            `${BASE}/transactions/${id}/void`,
            { reason },
        )
        return data
    } catch (error) {
        throw toApiError(error, 'Unable to void the sale')
    }
}

export async function deleteExtPlatformTransaction(id: string): Promise<void> {
    try {
        await ErpAxiosBase.delete(`${BASE}/transactions/${id}`)
    } catch (error) {
        throw toApiError(error, 'Unable to delete transaction')
    }
}

export async function fetchExtPlatformReportSummary(params: {
    companyId?: string
    salesSourceId?: string
    from?: string
    to?: string
}): Promise<ExtPlatformReportSummary> {
    try {
        const { data } = await ErpAxiosBase.get<ExtPlatformReportSummary>(
            `${BASE}/transactions/report-summary`,
            { params },
        )
        return data
    } catch (error) {
        throw toApiError(error, 'Unable to load report summary')
    }
}
