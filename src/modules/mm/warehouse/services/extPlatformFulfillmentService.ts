import ErpAxiosBase from '@/services/axios/ErpAxiosBase'
import type {
    ExtPlatformTransaction,
    ExtPlatformTransactionListResult,
    ExtPlatformStatusHistoryEntry,
} from '@/modules/sd/types/extPlatform'

const BASE = '/mm/warehouse/ext-platform'

export type ExtFulfillmentQuery = {
    status?: string
    search?: string
    limit?: number
    offset?: number
}

export type ExtPickLineInput = {
    lineId: string
    pickedQuantity: number
    warehouseId?: string
    storageBinId?: string
    batchId?: string
    batchNumber?: string
    lotNumber?: string
}

/** MM-facing API for external sales fulfillment. Reuses the SD workflow service. */
export const extPlatformFulfillmentService = {
    list: (params?: ExtFulfillmentQuery) =>
        ErpAxiosBase.get<ExtPlatformTransactionListResult>(`${BASE}/transactions`, {
            params,
        }).then((r) => r.data),

    get: (id: string) =>
        ErpAxiosBase.get<ExtPlatformTransaction>(`${BASE}/transactions/${id}`).then(
            (r) => r.data,
        ),

    history: (id: string) =>
        ErpAxiosBase.get<ExtPlatformStatusHistoryEntry[]>(
            `${BASE}/transactions/${id}/history`,
        ).then((r) => r.data),

    startPicking: (id: string, notes?: string) =>
        ErpAxiosBase.post<ExtPlatformTransaction>(
            `${BASE}/transactions/${id}/start-picking`,
            { notes },
        ).then((r) => r.data),

    recordPick: (
        id: string,
        lines: ExtPickLineInput[],
        completePicking = false,
    ) =>
        ErpAxiosBase.post<ExtPlatformTransaction>(
            `${BASE}/transactions/${id}/record-pick`,
            { lines, completePicking },
        ).then((r) => r.data),

    startPacking: (id: string, notes?: string) =>
        ErpAxiosBase.post<ExtPlatformTransaction>(
            `${BASE}/transactions/${id}/start-packing`,
            { notes },
        ).then((r) => r.data),

    verifyPacking: (
        id: string,
        payload: {
            verified: boolean
            packageReference?: string
            packingNotes?: string
        },
    ) =>
        ErpAxiosBase.post<ExtPlatformTransaction>(
            `${BASE}/transactions/${id}/verify-packing`,
            payload,
        ).then((r) => r.data),

    ship: (
        id: string,
        payload: { trackingNumber?: string; courierName?: string },
    ) =>
        ErpAxiosBase.post<ExtPlatformTransaction>(
            `${BASE}/transactions/${id}/ship`,
            payload,
        ).then((r) => r.data),
}
