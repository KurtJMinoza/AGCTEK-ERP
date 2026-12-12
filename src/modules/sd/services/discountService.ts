import ErpAxiosBase from '@/services/axios/ErpAxiosBase'
import { toApiError } from './apiError'

const BASE = '/sd/discounts'

export type DiscountType = 'PERCENT' | 'FIXED_AMOUNT'
export type DiscountStatus = 'ACTIVE' | 'INACTIVE' | 'ARCHIVED'

export type DiscountTemplateListRow = {
    id: string
    code: string
    name: string
    description: string
    discountType: DiscountType
    value: string | number
    companyId: string
    status: DiscountStatus
    validFrom: string | null
    validTo: string | null
    createdAt: string
    updatedAt: string
    branches?: {
        branch: { id: string; code: string; name: string }
    }[]
    /** Present on list rows so category-covered catalog products can be shown. */
    categoryAssignments?: Array<{ categoryCode: string }>
    _count?: {
        productAssignments: number
        categoryAssignments: number
    }
}

export type DiscountProductAssignment = {
    id: string
    productId: string
    product: {
        id: string
        sku: string
        name: string
        price: string | number
        category: string
    }
}

export type DiscountCategoryAssignment = {
    id: string
    companyId: string
    categoryCode: string
    exclusions?: {
        id: string
        productId: string
        product: { id: string; sku: string; name: string }
    }[]
}

export type DiscountTemplateDetail = Omit<
    DiscountTemplateListRow,
    'categoryAssignments'
> & {
    productAssignments: DiscountProductAssignment[]
    categoryAssignments: DiscountCategoryAssignment[]
}

export type ListDiscountTemplatesParams = {
    companyId: string
    search?: string
    status?: DiscountStatus
    page?: number
    pageSize?: number
}

export type ListDiscountTemplatesResult = {
    data: DiscountTemplateListRow[]
    total: number
    page: number
    pageSize: number
}

export type CreateDiscountTemplateInput = {
    name: string
    description?: string
    discountType: DiscountType
    value: number
    companyId: string
    branchIds?: string[]
    validFrom?: string
    validTo?: string
    status?: 'ACTIVE' | 'INACTIVE'
}

export type UpdateDiscountTemplateInput = Partial<
    Omit<CreateDiscountTemplateInput, 'companyId' | 'status'>
> & {
    validFrom?: string | null
    validTo?: string | null
}

export type ResolvedDiscount = {
    listUnitPrice: string | number
    unitPrice: string | number
    discountPerUnit: string | number
    discountTemplateId: string | null
    discountCode: string | null
    discountName: string | null
    discountType: DiscountType | null
    discountValue: string | number | null
    belowCost: boolean
    requiresBelowCostApproval: boolean
    categoryCode?: string | null
}

export type DiscountPreviewRow = ResolvedDiscount & { productId: string }

export type DiscountHistoryRow = {
    id: string
    companyId: string
    templateId: string | null
    action: string
    entityType: string
    entityId: string
    performedBy: string | null
    createdAt: string
    template: { id: string; code: string; name: string } | null
}

export type DiscountHistoryResult = {
    data: DiscountHistoryRow[]
    total: number
    page: number
    pageSize: number
}

export async function listDiscountTemplates(
    params: ListDiscountTemplatesParams,
): Promise<ListDiscountTemplatesResult> {
    try {
        const { data } = await ErpAxiosBase.get<ListDiscountTemplatesResult>(
            `${BASE}/templates`,
            {
                params: {
                    ...params,
                    search: params.search?.trim() || undefined,
                },
            },
        )
        return data
    } catch (error) {
        throw toApiError(error, 'Unable to load discount templates')
    }
}

export async function getDiscountTemplate(
    id: string,
): Promise<DiscountTemplateDetail> {
    try {
        const { data } = await ErpAxiosBase.get<DiscountTemplateDetail>(
            `${BASE}/templates/${encodeURIComponent(id)}`,
        )
        return data
    } catch (error) {
        throw toApiError(error, 'Unable to load discount template')
    }
}

export async function createDiscountTemplate(
    input: CreateDiscountTemplateInput,
): Promise<DiscountTemplateDetail> {
    try {
        const { data } = await ErpAxiosBase.post<DiscountTemplateDetail>(
            `${BASE}/templates`,
            input,
        )
        return data
    } catch (error) {
        throw toApiError(error, 'Unable to create discount template')
    }
}

export async function updateDiscountTemplate(
    id: string,
    input: UpdateDiscountTemplateInput,
): Promise<DiscountTemplateDetail> {
    try {
        const { data } = await ErpAxiosBase.put<DiscountTemplateDetail>(
            `${BASE}/templates/${encodeURIComponent(id)}`,
            input,
        )
        return data
    } catch (error) {
        throw toApiError(error, 'Unable to update discount template')
    }
}

export async function setDiscountTemplateStatus(
    id: string,
    status: DiscountStatus,
): Promise<DiscountTemplateDetail> {
    try {
        const { data } = await ErpAxiosBase.patch<DiscountTemplateDetail>(
            `${BASE}/templates/${encodeURIComponent(id)}/status`,
            { status },
        )
        return data
    } catch (error) {
        throw toApiError(error, 'Unable to update discount status')
    }
}

export async function assignDiscountProducts(
    templateId: string,
    companyId: string,
    productIds: string[],
): Promise<DiscountTemplateDetail> {
    try {
        const { data } = await ErpAxiosBase.post<DiscountTemplateDetail>(
            `${BASE}/templates/${encodeURIComponent(templateId)}/products`,
            { companyId, productIds },
        )
        return data
    } catch (error) {
        throw toApiError(error, 'Unable to assign products')
    }
}

export async function unassignDiscountProduct(
    templateId: string,
    productId: string,
    companyId: string,
): Promise<DiscountTemplateDetail> {
    try {
        const { data } = await ErpAxiosBase.delete<DiscountTemplateDetail>(
            `${BASE}/templates/${encodeURIComponent(templateId)}/products/${encodeURIComponent(productId)}`,
            { params: { companyId } },
        )
        return data
    } catch (error) {
        throw toApiError(error, 'Unable to remove product assignment')
    }
}

export async function assignDiscountCategories(
    templateId: string,
    companyId: string,
    categoryCodes: string[],
): Promise<DiscountTemplateDetail> {
    try {
        const { data } = await ErpAxiosBase.post<DiscountTemplateDetail>(
            `${BASE}/templates/${encodeURIComponent(templateId)}/categories`,
            { companyId, categoryCodes },
        )
        return data
    } catch (error) {
        throw toApiError(error, 'Unable to assign categories')
    }
}

export async function unassignDiscountCategory(
    templateId: string,
    categoryCode: string,
    companyId: string,
): Promise<DiscountTemplateDetail> {
    try {
        const { data } = await ErpAxiosBase.delete<DiscountTemplateDetail>(
            `${BASE}/templates/${encodeURIComponent(templateId)}/categories/${encodeURIComponent(categoryCode)}`,
            { params: { companyId } },
        )
        return data
    } catch (error) {
        throw toApiError(error, 'Unable to remove category assignment')
    }
}

export async function resolveDiscount(input: {
    companyId: string
    branchId?: string
    productId: string
    listUnitPrice?: number
    belowCostApproved?: boolean
}): Promise<ResolvedDiscount> {
    try {
        const { data } = await ErpAxiosBase.post<ResolvedDiscount>(
            `${BASE}/resolve`,
            input,
        )
        return data
    } catch (error) {
        throw toApiError(error, 'Unable to resolve discount')
    }
}

export async function previewDiscounts(input: {
    companyId: string
    branchId?: string
    productIds: string[]
}): Promise<DiscountPreviewRow[]> {
    try {
        const { data } = await ErpAxiosBase.post<DiscountPreviewRow[]>(
            `${BASE}/preview`,
            input,
        )
        return data
    } catch (error) {
        throw toApiError(error, 'Unable to preview discounts')
    }
}

export async function listDiscountHistory(
    companyId: string,
    page = 1,
    pageSize = 50,
): Promise<DiscountHistoryResult> {
    try {
        const { data } = await ErpAxiosBase.get<DiscountHistoryResult>(
            `${BASE}/history`,
            { params: { companyId, page, pageSize } },
        )
        return data
    } catch (error) {
        throw toApiError(error, 'Unable to load discount history')
    }
}

export function numericDiscountValue(value: string | number | null | undefined) {
    if (value == null) return 0
    const n = typeof value === 'number' ? value : Number(value)
    return Number.isFinite(n) ? n : 0
}
