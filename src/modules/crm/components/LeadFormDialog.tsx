'use client'

import { useEffect, useState } from 'react'
import Alert from '@/components/ui/Alert'
import Input from '@/components/ui/Input'
import { FormItem } from '@/components/ui/Form'
import FormDialog from '@/components/shared/FormDialog'
import AuditTrail from './AuditTrail'
import CrmSelect from './CrmSelect'
import CustomerSelect from './CustomerSelect'
import { apiGetAuditTrail, apiListResellerCompanies, apiLookupReseller } from '../services/crmApi'
import { getApiErrorMessage } from '@/modules/scm/utils/apiError'
import { enumOptions } from '../utils/format'
import {
    LEAD_SOURCES,
    LEAD_STATUSES,
    type CreateLeadInput,
    type Lead,
    type LeadSource,
    type LeadStatus,
    type ResellerCompany,
    type UpdateLeadInput,
} from '../types'

type LeadForm = {
    name: string
    email: string
    phone: string
    source: LeadSource
    status: LeadStatus
    customerId: string | null
    score: string
    companyId: string
    recruiterCode: string
    referredByProfileId: string | null
}

const toForm = (lead: Lead | null): LeadForm => ({
    name: lead?.name ?? '',
    email: lead?.email ?? '',
    phone: lead?.phone ?? '',
    source: lead?.source ?? 'OTHER',
    status: lead?.status ?? 'NEW',
    customerId: lead?.customerId ?? null,
    score: lead?.score == null ? '' : String(lead.score),
    companyId: '',
    recruiterCode: lead?.referredByProfile?.resellerCode ?? '',
    referredByProfileId: lead?.referredByProfileId ?? lead?.referredByProfile?.id ?? null,
})

type LeadFormDialogProps = {
    isOpen: boolean
    lead: Lead | null
    onClose: () => void
    onCreate: (body: CreateLeadInput) => Promise<unknown>
    onUpdate: (id: string, body: UpdateLeadInput) => Promise<unknown>
}

export default function LeadFormDialog({
    isOpen,
    lead,
    onClose,
    onCreate,
    onUpdate,
}: LeadFormDialogProps) {
    const [form, setForm] = useState<LeadForm>(() => toForm(lead))
    const [saving, setSaving] = useState(false)
    const [formError, setFormError] = useState<string | null>(null)
    const [recruiterName, setRecruiterName] = useState<string | null>(null)
    const [companies, setCompanies] = useState<ResellerCompany[]>([])
    const readOnly = lead?.status === 'CONVERTED'

    useEffect(() => {
        if (isOpen) {
            setForm(toForm(lead))
            setFormError(null)
            const profile = lead?.referredByProfile
            setRecruiterName(profile ? profile.customer.contactName || profile.customer.companyName : null)
        }
    }, [isOpen, lead])

    useEffect(() => {
        if (!isOpen) return
        let active = true
        apiListResellerCompanies()
            .then((rows) => {
                if (!active) return
                setCompanies(rows)
                if (rows[0]) {
                    setForm((current) => (current.companyId ? current : { ...current, companyId: rows[0].id }))
                }
            })
            .catch(() => {
                if (active) setCompanies([])
            })
        return () => {
            active = false
        }
    }, [isOpen])

    const onSubmit = async () => {
        setSaving(true)
        setFormError(null)
        const score = form.score.trim() === '' ? null : Number(form.score)
        try {
            let referredByProfileId = form.source === 'REFERRAL' ? form.referredByProfileId : null
            if (form.source === 'REFERRAL' && form.recruiterCode.trim()) {
                const match = await apiLookupReseller(form.companyId, form.recruiterCode.trim().toUpperCase())
                referredByProfileId = match.id
                setRecruiterName(match.name)
            }
            if (lead) {
                await onUpdate(lead.id, {
                    name: form.name.trim(),
                    email: form.email.trim() || null,
                    phone: form.phone.trim() || null,
                    source: form.source,
                    status: form.status,
                    customerId: form.customerId,
                    score,
                    referredByProfileId,
                })
            } else {
                await onCreate({
                    name: form.name.trim(),
                    email: form.email.trim() || undefined,
                    phone: form.phone.trim() || undefined,
                    source: form.source,
                    customerId: form.customerId ?? undefined,
                    score: score ?? undefined,
                    ...(referredByProfileId ? { referredByProfileId } : {}),
                })
            }
            onClose()
        } catch (err) {
            setFormError(
                getApiErrorMessage(err, lead ? 'Failed to update lead' : 'Failed to create lead'),
            )
        } finally {
            setSaving(false)
        }
    }

    return (
        <FormDialog
            isOpen={isOpen}
            onClose={onClose}
            size="lg"
            title={lead ? 'Edit lead' : 'New lead'}
            description={
                readOnly
                    ? 'Converted leads are read-only.'
                    : 'Use Convert on the leads list to turn a lead into an opportunity.'
            }
            onSubmit={readOnly ? undefined : onSubmit}
            confirmText={lead ? 'Save' : 'Create'}
            confirmLoading={saving}
        >
            {formError ? (
                <Alert showIcon type="danger" className="mb-4">
                    {formError}
                </Alert>
            ) : null}
            <div className="grid grid-cols-1 gap-x-4 md:grid-cols-2">
                <FormItem label="Name" asterisk className="md:col-span-2">
                    <Input
                        value={form.name}
                        disabled={readOnly}
                        onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                    />
                </FormItem>
                <FormItem label="Email">
                    <Input
                        type="email"
                        value={form.email}
                        disabled={readOnly}
                        onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))}
                    />
                </FormItem>
                <FormItem label="Phone">
                    <Input
                        value={form.phone}
                        disabled={readOnly}
                        onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value }))}
                    />
                </FormItem>
                <FormItem label="Source">
                    <CrmSelect
                        options={enumOptions(LEAD_SOURCES)}
                        value={form.source}
                        isDisabled={readOnly}
                        onChange={(value) =>
                            setForm((f) => ({
                                ...f,
                                source: (value ?? 'OTHER') as LeadSource,
                                ...(value !== 'REFERRAL'
                                    ? { recruiterCode: '', referredByProfileId: null }
                                    : {}),
                            }))
                        }
                    />
                </FormItem>
                {form.source === 'REFERRAL' ? (
                    <FormItem label="Referred by (Reseller ID)" className="md:col-span-2">
                        {companies.length > 1 ? (
                            <div className="mb-2">
                                <CrmSelect
                                    options={companies.map((company) => ({
                                        value: company.id,
                                        label: company.code ? `${company.code} · ${company.name}` : company.name,
                                    }))}
                                    value={form.companyId}
                                    isDisabled={readOnly}
                                    onChange={(value) =>
                                        setForm((f) => ({ ...f, companyId: value ?? '', referredByProfileId: null }))
                                    }
                                />
                            </div>
                        ) : null}
                        <Input
                            value={form.recruiterCode}
                            disabled={readOnly}
                            placeholder="RSL-000001"
                            onChange={(e) =>
                                setForm((f) => ({
                                    ...f,
                                    recruiterCode: e.target.value,
                                    referredByProfileId: null,
                                }))
                            }
                            onBlur={async () => {
                                const code = form.recruiterCode.trim()
                                if (!code || !form.companyId) return
                                try {
                                    const match = await apiLookupReseller(form.companyId, code.toUpperCase())
                                    setRecruiterName(match.name)
                                    setForm((f) => ({ ...f, referredByProfileId: match.id, recruiterCode: match.resellerCode }))
                                    setFormError(null)
                                } catch (err) {
                                    setRecruiterName(null)
                                    setFormError(getApiErrorMessage(err, 'Active reseller not found'))
                                }
                            }}
                        />
                        {recruiterName ? <p className="mt-1 text-xs text-gray-500">{recruiterName}</p> : null}
                    </FormItem>
                ) : null}
                <FormItem label="Score (0–100)">
                    <Input
                        type="number"
                        min={0}
                        max={100}
                        value={form.score}
                        disabled={readOnly}
                        onChange={(e) => setForm((f) => ({ ...f, score: e.target.value }))}
                    />
                </FormItem>
                {lead ? (
                    <FormItem label="Status">
                        <CrmSelect
                            options={enumOptions(
                                readOnly
                                    ? LEAD_STATUSES
                                    : LEAD_STATUSES.filter((status) => status !== 'CONVERTED'),
                            )}
                            value={form.status}
                            isDisabled={readOnly}
                            onChange={(value) =>
                                setForm((f) => ({
                                    ...f,
                                    status: (value ?? f.status) as LeadStatus,
                                }))
                            }
                        />
                    </FormItem>
                ) : null}
                <FormItem label="Customer" className={lead ? '' : 'md:col-span-2'}>
                    <CustomerSelect
                        value={form.customerId}
                        isClearable
                        isDisabled={readOnly}
                        placeholder="Not linked"
                        onChange={(customerId) => setForm((f) => ({ ...f, customerId }))}
                    />
                </FormItem>
            </div>
            {lead ? (
                <>
                    <h6 className="mb-2 mt-2">History</h6>
                    <AuditTrail
                        sourceKey={`lead:${lead.id}:${lead.updatedAt}`}
                        load={() => apiGetAuditTrail({ kind: 'lead', id: lead.id })}
                    />
                </>
            ) : null}
        </FormDialog>
    )
}
