'use client'

import useSWR from 'swr'
import {
    apiCreateReseller,
    apiGetReseller,
    apiGetResellers,
    apiUpdateReseller,
} from '../services/crmApi'
import type { ResellerListParams, ResellerRegistrationInput } from '../types'
import { useCallback } from 'react'
import { usePagedList } from './usePagedList'

export function useResellers(initial: ResellerListParams) {
    const fetcher = useCallback(async (params: ResellerListParams) => {
        if (!params.companyId) {
            return { data: [], total: 0, page: params.page ?? 1, pageSize: params.pageSize ?? 10 }
        }
        return apiGetResellers(params)
    }, [])
    const list = usePagedList(fetcher, initial, 'Failed to load reseller registrations')

    const create = async (body: ResellerRegistrationInput) => {
        const created = await apiCreateReseller(body)
        await list.reload()
        return created
    }

    const update = async (id: string, body: ResellerRegistrationInput) => {
        const updated = await apiUpdateReseller(id, body)
        await list.reload()
        return updated
    }

    return { ...list, create, update }
}

export function useReseller(id: string | null) {
    const key = id ? ['crm-reseller', id] : null
    const { data, error, isLoading, mutate } = useSWR(key, () => apiGetReseller(id as string), {
        revalidateOnFocus: true,
    })
    return { registration: data, error, loading: isLoading, reload: mutate }
}
