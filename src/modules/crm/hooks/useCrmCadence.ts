'use client'

import { useCallback, useEffect, useState } from 'react'
import { getApiErrorMessage } from '@/modules/scm/utils/apiError'
import { apiGetCrmCadence } from '../services/crmApi'
import type { CrmCadence } from '../types'

/** Work queue (`GET /crm/dashboard/cadence`). `mine` is the signed-in user; `all` is the team. */
export function useCrmCadence(scope: 'mine' | 'all' = 'mine') {
    const [data, setData] = useState<CrmCadence | null>(null)
    const [loading, setLoading] = useState(true)
    const [error, setError] = useState<string | null>(null)

    const reload = useCallback(async () => {
        setLoading(true)
        setError(null)
        try {
            setData(await apiGetCrmCadence({ scope }))
        } catch (err) {
            setError(getApiErrorMessage(err, 'Failed to load my cadence'))
        } finally {
            setLoading(false)
        }
    }, [scope])

    useEffect(() => {
        void reload()
    }, [reload])

    return { data, loading, error, reload }
}
