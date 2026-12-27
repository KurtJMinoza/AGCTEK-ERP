'use client'

import Link from 'next/link'
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ColumnDef } from '@tanstack/react-table'
import Alert from '@/components/ui/Alert'
import Button from '@/components/ui/Button'
import Input from '@/components/ui/Input'
import Tag from '@/components/ui/Tag'
import AdaptiveCard from '@/components/shared/AdaptiveCard'
import DataTable from '@/components/shared/DataTable'
import StatusBadge from '@/components/shared/StatusBadge'
import usePermissions from '@/utils/hooks/usePermissions'
import CrmSelect from '../components/CrmSelect'
import ResellerRegistrationDialog from '../components/ResellerRegistrationDialog'
import { useResellers } from '../hooks/useResellers'
import { apiGetResellerProgram, apiListRegistrationTiers, apiListResellerCompanies } from '../services/crmApi'
import { crmTone, enumOptions, formatDate, formatEnumLabel } from '../utils/format'
import {
    RESELLER_REGISTRATION_STATUSES,
    type ResellerCompany,
    type ResellerRegistration,
    type ResellerRegistrationStatus,
    type ResellerTier,
} from '../types'

export type ResellerCreateAction = {
    visible: boolean
    disabled: boolean
    open: () => void
}

export default function ResellersPage({
    onCreateAction,
}: {
    /** Lets the Customers page put New registration in the page header. */
    onCreateAction?: (action: ResellerCreateAction | null) => void
} = {}) {
    const { can } = usePermissions()
    const canCreate = can('crm.resellers', 'create')
    const list = useResellers({ companyId: '', page: 1, pageSize: 10 })
    const [companies, setCompanies] = useState<ResellerCompany[]>([])
    const [companyError, setCompanyError] = useState<string | null>(null)
    const [tiers, setTiers] = useState<ResellerTier[]>([])
    const [programEnabled, setProgramEnabled] = useState<boolean | null>(null)
    const [dialogOpen, setDialogOpen] = useState(false)
    const [editing, setEditing] = useState<ResellerRegistration | null>(null)
    const [warnings, setWarnings] = useState<string[]>([])
    const companyId = list.params.companyId
    const openRegistration = useCallback(() => {
        setEditing(null)
        setDialogOpen(true)
    }, [])

    useEffect(() => {
        onCreateAction?.({
            visible: canCreate,
            disabled: !companyId || programEnabled !== true || tiers.length === 0,
            open: openRegistration,
        })
    }, [onCreateAction, canCreate, companyId, programEnabled, tiers.length, openRegistration])

    useEffect(() => {
        return () => onCreateAction?.(null)
    }, [onCreateAction])

    useEffect(() => {
        let active = true
        apiListResellerCompanies()
            .then((rows) => {
                if (!active) return
                setCompanies(rows)
                if (rows[0] && !list.params.companyId) {
                    list.setParams((current) => ({ ...current, companyId: rows[0].id, page: 1 }))
                }
            })
            .catch(() => {
                if (active) setCompanyError('Unable to load companies')
            })
        return () => {
            active = false
        }
        // Load companies once; the selected id is applied through setParams.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    useEffect(() => {
        if (!companyId) {
            setProgramEnabled(null)
            setTiers([])
            return
        }
        let active = true
        setProgramEnabled(null)
        Promise.all([apiListRegistrationTiers(companyId), apiGetResellerProgram(companyId)])
            .then(([rows, program]) => {
                if (!active) return
                setTiers(rows.filter((row) => row.isActive))
                setProgramEnabled(program.enabled)
            })
            .catch(() => {
                if (!active) return
                setTiers([])
                setProgramEnabled(false)
            })
        return () => {
            active = false
        }
    }, [companyId])

    const columns = useMemo<ColumnDef<ResellerRegistration>[]>(
        () => [
            {
                header: 'Applicant',
                cell: ({ row }) => (
                    <div>
                        <Link href={`/crm/customers/resellers/${row.original.id}`} className="font-medium text-primary hover:underline">
                            {row.original.fullName}
                        </Link>
                        <p className="text-xs text-gray-500">{row.original.businessName}</p>
                    </div>
                ),
            },
            {
                header: 'Package',
                cell: ({ row }) => row.original.tier?.code ?? '—',
            },
            {
                header: 'Status',
                cell: ({ row }) => (
                    <div className="flex flex-wrap items-center gap-1">
                        <StatusBadge tone={crmTone(row.original.status)}>
                            {formatEnumLabel(row.original.status)}
                        </StatusBadge>
                        {row.original.status === 'PENDING' && !row.original.paymentVerified ? (
                            <Tag className="bg-amber-100 text-amber-700">Payment unverified</Tag>
                        ) : null}
                        {row.original.profile && row.original.profile.status !== 'ACTIVE' ? (
                            <StatusBadge tone={crmTone(row.original.profile.status)}>
                                {formatEnumLabel(row.original.profile.status)}
                            </StatusBadge>
                        ) : null}
                    </div>
                ),
            },
            {
                header: 'Reseller ID',
                cell: ({ row }) => row.original.profile?.resellerCode ?? '—',
            },
            {
                header: 'Submitted',
                cell: ({ row }) => formatDate(row.original.createdAt),
            },
            {
                header: '',
                id: 'actions',
                cell: ({ row }) =>
                    canCreate && row.original.status === 'PENDING' ? (
                        <Button
                            size="xs"
                            onClick={() => {
                                setEditing(row.original)
                                setDialogOpen(true)
                            }}
                        >
                            Edit
                        </Button>
                    ) : null,
            },
        ],
        [canCreate],
    )

    return (
        <div>
            {companyId && programEnabled === false ? (
                <Alert showIcon type="warning" className="mb-4">
                    The reseller program is off for this company. New registrations are closed.
                </Alert>
            ) : null}
            {companyError ? (
                <Alert showIcon type="danger" className="mb-4">
                    {companyError}
                </Alert>
            ) : null}
            {warnings.length > 0 ? (
                <Alert showIcon type="warning" className="mb-4" closable onClose={() => setWarnings([])}>
                    {warnings.join(' ')} The registration was saved.
                </Alert>
            ) : null}
            {list.error ? (
                <Alert showIcon type="danger" className="mb-4">
                    {list.error}
                </Alert>
            ) : null}
            <div className="mb-4 flex flex-wrap items-center gap-3">
                <div className="min-w-48">
                    <CrmSelect
                        options={companies.map((company) => ({
                            value: company.id,
                            label: company.code ? `${company.code} · ${company.name}` : company.name,
                        }))}
                        value={companyId}
                        placeholder="Company"
                        onChange={(value) =>
                            list.setParams((current) => ({ ...current, companyId: value ?? '', page: 1 }))
                        }
                    />
                </div>
                <div className="min-w-40">
                    <CrmSelect
                        options={[{ value: '', label: 'All statuses' }, ...enumOptions(RESELLER_REGISTRATION_STATUSES)]}
                        value={list.params.status ?? ''}
                        onChange={(value) =>
                            list.setParams((current) => ({
                                ...current,
                                status: (value || undefined) as ResellerRegistrationStatus | undefined,
                                page: 1,
                            }))
                        }
                    />
                </div>
                <Input
                    className="max-w-xs"
                    placeholder="Search name, mobile, email"
                    value={list.params.search ?? ''}
                    onChange={(event) =>
                        list.setParams((current) => ({
                            ...current,
                            search: event.target.value,
                            page: 1,
                        }))
                    }
                />
                <Button
                    variant={list.params.paymentUnverified ? 'solid' : 'default'}
                    onClick={() =>
                        list.setParams((current) => ({
                            ...current,
                            paymentUnverified: !current.paymentUnverified,
                            page: 1,
                        }))
                    }
                >
                    Payment unverified
                </Button>
            </div>
            <AdaptiveCard>
                <DataTable
                    columns={columns}
                    data={list.data}
                    loading={list.loading}
                    pagingData={{ total: list.total, pageIndex: list.page, pageSize: list.pageSize }}
                    onPaginationChange={(page) => list.setParams((current) => ({ ...current, page }))}
                    onSelectChange={(pageSize) => list.setParams((current) => ({ ...current, pageSize, page: 1 }))}
                />
            </AdaptiveCard>
            <ResellerRegistrationDialog
                isOpen={dialogOpen}
                companyId={companyId}
                tiers={tiers}
                registration={editing}
                onClose={() => setDialogOpen(false)}
                onSubmit={async (body) => {
                    const saved = editing ? await list.update(editing.id, body) : await list.create(body)
                    setWarnings(saved.warnings ?? [])
                    return saved
                }}
            />
        </div>
    )
}
