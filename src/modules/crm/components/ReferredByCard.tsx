'use client'

import { useEffect, useState } from 'react'
import Alert from '@/components/ui/Alert'
import Button from '@/components/ui/Button'
import Card from '@/components/ui/Card'
import Input from '@/components/ui/Input'
import usePermissions from '@/utils/hooks/usePermissions'
import { getApiErrorMessage } from '@/modules/scm/utils/apiError'
import { apiGetCustomerReferral, apiListResellerCompanies, apiPutCustomerReferral } from '../services/crmApi'
import { formatDate } from '../utils/format'
import type { CustomerReferral, ResellerCompany } from '../types'
import CrmSelect from './CrmSelect'

type CompanyOption = { id: string; code?: string | null; name: string }

const EMPTY_COMPANIES: CompanyOption[] = []

type ReferredByCardProps = {
    customerId: string
    /** Companies already known on this customer (orders). Used when the viewer cannot list reseller companies. */
    companies?: CompanyOption[]
}

/** One recruiter per customer. The card can set it only while it is empty. */
export default function ReferredByCard({ customerId, companies: knownCompanies = EMPTY_COMPANIES }: ReferredByCardProps) {
    const { can } = usePermissions()
    const canSet = can('crm.resellers', 'update')
    const canReadResellers = can('crm.resellers', 'read')
    const [companies, setCompanies] = useState<ResellerCompany[]>([])
    const [companyId, setCompanyId] = useState('')
    const [referral, setReferral] = useState<CustomerReferral>(null)
    const [code, setCode] = useState('')
    const [error, setError] = useState<string | null>(null)
    const [loading, setLoading] = useState(true)
    const [saving, setSaving] = useState(false)

    useEffect(() => {
        let active = true
        const load = canReadResellers
            ? apiListResellerCompanies()
            : Promise.resolve(
                  knownCompanies.map((company) => ({
                      id: company.id,
                      code: company.code ?? '',
                      name: company.name,
                  })),
              )
        load
            .then((rows) => {
                if (!active) return
                setCompanies(rows)
                if (rows[0]) setCompanyId(rows[0].id)
                else setLoading(false)
            })
            .catch(() => {
                if (!active) return
                setCompanies(
                    knownCompanies.map((company) => ({
                        id: company.id,
                        code: company.code ?? '',
                        name: company.name,
                    })),
                )
                if (knownCompanies[0]) setCompanyId(knownCompanies[0].id)
                else setLoading(false)
            })
        return () => {
            active = false
        }
    }, [canReadResellers, knownCompanies])

    useEffect(() => {
        if (!companyId) return
        let active = true
        setLoading(true)
        apiGetCustomerReferral(customerId, companyId)
            .then((row) => {
                if (active) setReferral(row)
            })
            .catch((err) => {
                if (active) setError(getApiErrorMessage(err, 'Unable to load the referral'))
            })
            .finally(() => {
                if (active) setLoading(false)
            })
        return () => {
            active = false
        }
    }, [customerId, companyId])

    const save = async () => {
        setSaving(true)
        setError(null)
        try {
            const saved = await apiPutCustomerReferral(customerId, {
                companyId,
                resellerCode: code.trim().toUpperCase(),
            })
            setReferral(saved)
            setCode('')
        } catch (err) {
            setError(getApiErrorMessage(err, 'Could not save the referral'))
        } finally {
            setSaving(false)
        }
    }

    const recruiter = referral?.recruiterProfile

    return (
        <Card className="mb-4" bodyClass="p-4">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <h6>Referred by</h6>
                {companies.length > 1 ? (
                    <div className="min-w-48">
                        <CrmSelect
                            options={companies.map((company) => ({
                                value: company.id,
                                label: company.code ? `${company.code} · ${company.name}` : company.name,
                            }))}
                            value={companyId}
                            onChange={(value) => setCompanyId(value ?? '')}
                        />
                    </div>
                ) : null}
            </div>
            {error ? (
                <Alert showIcon type="danger" className="mb-2">
                    {error}
                </Alert>
            ) : null}
            {loading ? <p className="text-sm text-gray-500">Loading…</p> : null}
            {!loading && recruiter ? (
                <p className="text-sm">
                    {recruiter.resellerCode} · {recruiter.customer.contactName || recruiter.customer.companyName}
                    <span className="text-gray-500"> · {formatDate(referral?.capturedAt)}</span>
                </p>
            ) : null}
            {!loading && !referral && canSet && companyId ? (
                <div className="flex flex-wrap items-center gap-2">
                    <Input
                        className="max-w-xs"
                        placeholder="Reseller ID (RSL-000001)"
                        value={code}
                        onChange={(event) => setCode(event.target.value)}
                    />
                    <Button size="sm" variant="solid" loading={saving} disabled={!code.trim()} onClick={() => void save()}>
                        Save referral
                    </Button>
                </div>
            ) : null}
            {!loading && !referral && !canSet ? (
                <p className="text-sm text-gray-500">No recruiter recorded.</p>
            ) : null}
        </Card>
    )
}
