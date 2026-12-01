'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import type { ColumnDef } from '@tanstack/react-table'
import PageContainer from '@/components/shared/PageContainer'
import PageHeader from '@/components/shared/PageHeader'
import AdaptiveCard from '@/components/shared/AdaptiveCard'
import StatusBadge from '@/components/shared/StatusBadge'
import Button from '@/components/ui/Button'
import Input from '@/components/ui/Input'
import Select from '@/components/ui/Select'
import Checkbox from '@/components/ui/Checkbox'
import { FormItem } from '@/components/ui/Form'
import {
    FicoCompanySelect,
    useFicoCompanies,
} from '../components/FicoCompanySelect'
import FicoLedgerTable from '../components/workbench/FicoLedgerTable'
import { formatMoney } from '../components/journal/journalUi'
import {
    accountsReceivableService,
    type ArCustomerAccountDetail,
    type ArCustomerAccountRow,
} from '../services/accountsReceivableService'

const money = (currency: string, value: string | number | null | undefined) =>
    formatMoney(currency, String(value ?? 0))

const CustomerAccountsPage = () => {
    const {
        companies,
        companyId,
        setCompanyId,
        loading: companiesLoading,
    } = useFicoCompanies()
    const [search, setSearch] = useState('')
    const [status, setStatus] = useState('')
    const [page, setPage] = useState(1)
    const [rows, setRows] = useState<ArCustomerAccountRow[]>([])
    const [total, setTotal] = useState(0)
    const [totalPages, setTotalPages] = useState(1)
    const [loading, setLoading] = useState(false)
    const [error, setError] = useState('')
    const [selectedCustomerId, setSelectedCustomerId] = useState('')
    const [detail, setDetail] = useState<ArCustomerAccountDetail | null>(null)
    const [saving, setSaving] = useState(false)
    const [form, setForm] = useState({
        customerAccountGroup: 'STANDARD',
        reconciliationAccountId: '',
        paymentTermsId: '',
        creditLimit: '',
        postingBlocked: false,
        collectionBlocked: false,
        creditBlocked: false,
        status: 'ACTIVE' as 'ACTIVE' | 'INACTIVE',
    })

    const currency = 'PHP'

    const reloadList = useCallback(async () => {
        if (!companyId) return
        setLoading(true)
        setError('')
        try {
            const data = await accountsReceivableService.fetchCustomerAccounts({
                companyId,
                search: search.trim() || undefined,
                status: status || undefined,
                page,
                pageSize: 25,
            })
            setRows(data.rows)
            setTotal(data.total)
            setTotalPages(data.totalPages)
        } catch (e) {
            setError(e instanceof Error ? e.message : 'Unable to load accounts')
            setRows([])
        } finally {
            setLoading(false)
        }
    }, [companyId, search, status, page])

    useEffect(() => {
        void reloadList()
    }, [reloadList])

    const loadDetail = useCallback(
        async (customerId: string) => {
            if (!companyId || !customerId) return
            setSelectedCustomerId(customerId)
            setLoading(true)
            setError('')
            try {
                const data = await accountsReceivableService.fetchCustomerAccount(
                    customerId,
                    companyId,
                )
                setDetail(data)
                const account = (data.account ?? {}) as Record<string, unknown>
                const profile = (data.creditProfile ?? {}) as Record<string, unknown>
                setForm({
                    customerAccountGroup: String(
                        account.customerAccountGroup ?? 'STANDARD',
                    ),
                    reconciliationAccountId: String(
                        account.reconciliationAccountId ?? '',
                    ),
                    paymentTermsId: String(account.paymentTermsId ?? ''),
                    creditLimit:
                        account.creditLimit != null
                            ? String(account.creditLimit)
                            : profile.creditLimit != null
                              ? String(profile.creditLimit)
                              : '',
                    postingBlocked: Boolean(account.postingBlocked),
                    collectionBlocked: Boolean(account.collectionBlocked),
                    creditBlocked: Boolean(profile.creditBlocked),
                    status:
                        account.status === 'INACTIVE' ? 'INACTIVE' : 'ACTIVE',
                })
            } catch (e) {
                setError(e instanceof Error ? e.message : 'Unable to load detail')
                setDetail(null)
            } finally {
                setLoading(false)
            }
        },
        [companyId],
    )

    const saveProfile = async () => {
        if (!companyId || !selectedCustomerId) return
        setSaving(true)
        setError('')
        try {
            await accountsReceivableService.saveCustomerAccount(selectedCustomerId, {
                companyId,
                customerAccountGroup: form.customerAccountGroup,
                reconciliationAccountId: form.reconciliationAccountId || null,
                paymentTermsId: form.paymentTermsId || null,
                creditLimit: form.creditLimit.trim()
                    ? Number(form.creditLimit)
                    : null,
                postingBlocked: form.postingBlocked,
                collectionBlocked: form.collectionBlocked,
                creditBlocked: form.creditBlocked,
                status: form.status,
            })
            await loadDetail(selectedCustomerId)
            await reloadList()
        } catch (e) {
            setError(e instanceof Error ? e.message : 'Unable to save settings')
        } finally {
            setSaving(false)
        }
    }

    const columns = useMemo<ColumnDef<ArCustomerAccountRow>[]>(
        () => [
            {
                header: 'Customer code',
                cell: ({ row }) => (
                    <button
                        type="button"
                        className="font-mono text-xs font-medium text-primary hover:underline"
                        onClick={() => void loadDetail(row.original.customerId)}
                    >
                        {row.original.customerNumber}
                    </button>
                ),
            },
            {
                header: 'Customer name',
                cell: ({ row }) => row.original.customerName,
            },
            {
                header: 'Company',
                cell: ({ row }) =>
                    row.original.company?.code ?? row.original.companyId,
            },
            {
                header: 'Reconciliation account',
                cell: ({ row }) =>
                    row.original.reconciliationAccount
                        ? `${row.original.reconciliationAccount.accountCode} · ${row.original.reconciliationAccount.accountName}`
                        : '—',
            },
            {
                header: 'Payment terms',
                cell: ({ row }) =>
                    row.original.paymentTerms?.code ?? '—',
            },
            {
                header: 'Credit limit',
                cell: ({ row }) => money(currency, row.original.creditLimit),
            },
            {
                header: 'Credit exposure',
                cell: ({ row }) => money(currency, row.original.creditExposure),
            },
            {
                header: 'Available credit',
                cell: ({ row }) => money(currency, row.original.availableCredit),
            },
            {
                header: 'Outstanding',
                cell: ({ row }) =>
                    money(currency, row.original.outstandingReceivables),
            },
            {
                header: 'Overdue',
                cell: ({ row }) =>
                    money(currency, row.original.overdueReceivables),
            },
            {
                header: 'Status',
                cell: ({ row }) => (
                    <StatusBadge
                        status={row.original.accountStatus}
                        tone={
                            row.original.accountStatus === 'ACTIVE'
                                ? 'success'
                                : row.original.accountStatus === 'INACTIVE'
                                  ? 'warning'
                                  : 'default'
                        }
                    />
                ),
            },
        ],
        [loadDetail],
    )

    const reconOptions =
        detail?.reference.reconciliationAccounts.map((row) => ({
            value: row.id,
            label: `${row.accountCode} — ${row.accountName}`,
        })) ?? []
    const termsOptions =
        detail?.reference.paymentTerms.map((row) => ({
            value: row.id,
            label: `${row.code} — ${row.name}`,
        })) ?? []

    return (
        <PageContainer>
            <PageHeader
                title="Customer financial accounts"
                description="FICO-owned company customer accounts on top of SD customer identity — credit, recon account, and blocks."
            />
            <div className="mt-4 space-y-4">
                <div className="flex flex-wrap items-end gap-3">
                    <FormItem label="Company" className="mb-0 min-w-[220px]">
                        <FicoCompanySelect
                            companies={companies}
                            value={companyId}
                            allowAll={false}
                            onChange={(id) => {
                                setCompanyId(id)
                                setPage(1)
                                setSelectedCustomerId('')
                                setDetail(null)
                            }}
                            loading={companiesLoading}
                        />
                    </FormItem>
                    <FormItem label="Search" className="mb-0 min-w-[200px]">
                        <Input
                            size="sm"
                            value={search}
                            onChange={(e) => {
                                setSearch(e.target.value)
                                setPage(1)
                            }}
                            placeholder="Code or name"
                        />
                    </FormItem>
                    <FormItem label="Account status" className="mb-0 min-w-[160px]">
                        <Select
                            size="sm"
                            value={
                                status
                                    ? { value: status, label: status }
                                    : { value: '', label: 'All' }
                            }
                            options={[
                                { value: '', label: 'All' },
                                { value: 'ACTIVE', label: 'Active' },
                                { value: 'INACTIVE', label: 'Inactive' },
                            ]}
                            onChange={(opt) => {
                                setStatus(opt?.value ?? '')
                                setPage(1)
                            }}
                        />
                    </FormItem>
                    <Button size="sm" variant="solid" loading={loading} onClick={() => void reloadList()}>
                        Refresh
                    </Button>
                    <Link
                        className="text-sm text-primary hover:underline"
                        href="/modules/fico/accounts-receivable"
                    >
                        AR workbench
                    </Link>
                </div>
                {error ? (
                    <p className="text-sm text-rose-600">{error}</p>
                ) : null}
                <FicoLedgerTable
                    title="Customer FI accounts"
                    description={`${total} customer(s) · page ${page} of ${totalPages}`}
                    columns={columns}
                    data={rows}
                    loading={loading && !rows.length}
                    noData={!loading && !rows.length}
                    hidePagination
                    tableMinWidthClass="min-w-[1280px]"
                />
                <div className="flex items-center justify-end gap-2">
                    <Button
                        size="sm"
                        variant="plain"
                        disabled={page <= 1}
                        onClick={() => setPage((p) => Math.max(1, p - 1))}
                    >
                        Previous
                    </Button>
                    <Button
                        size="sm"
                        variant="plain"
                        disabled={page >= totalPages}
                        onClick={() => setPage((p) => p + 1)}
                    >
                        Next
                    </Button>
                </div>

                {detail ? (
                    <div className="grid gap-4 lg:grid-cols-2">
                        <AdaptiveCard>
                            <h3 className="text-sm font-semibold">
                                {detail.customer.customerNumber} ·{' '}
                                {detail.customer.contactName ||
                                    detail.customer.companyName}
                            </h3>
                            <p className="mt-1 text-xs text-gray-500">
                                SD identity · FICO financial settings below. Accounting
                                balances are read-only.
                            </p>
                            <dl className="mt-4 grid gap-2 text-sm sm:grid-cols-2">
                                <div>
                                    <dt className="text-xs text-gray-500">Outstanding</dt>
                                    <dd className="font-medium tabular-nums">
                                        {money(
                                            currency,
                                            detail.balances.outstandingReceivables,
                                        )}
                                    </dd>
                                </div>
                                <div>
                                    <dt className="text-xs text-gray-500">Overdue</dt>
                                    <dd className="font-medium tabular-nums">
                                        {money(
                                            currency,
                                            detail.balances.overdueReceivables,
                                        )}
                                    </dd>
                                </div>
                                <div>
                                    <dt className="text-xs text-gray-500">Credit exposure</dt>
                                    <dd className="font-medium tabular-nums">
                                        {money(
                                            currency,
                                            String(
                                                detail.creditProfile?.creditExposure ??
                                                    0,
                                            ),
                                        )}
                                    </dd>
                                </div>
                                <div>
                                    <dt className="text-xs text-gray-500">Available credit</dt>
                                    <dd className="font-medium tabular-nums">
                                        {money(
                                            currency,
                                            String(
                                                detail.creditProfile?.availableCredit ??
                                                    0,
                                            ),
                                        )}
                                    </dd>
                                </div>
                            </dl>
                        </AdaptiveCard>
                        <AdaptiveCard>
                            <h3 className="mb-3 text-sm font-semibold">
                                Financial account settings
                            </h3>
                            <div className="space-y-3">
                                <FormItem label="Customer account group">
                                    <Input
                                        size="sm"
                                        value={form.customerAccountGroup}
                                        onChange={(e) =>
                                            setForm((f) => ({
                                                ...f,
                                                customerAccountGroup: e.target.value,
                                            }))
                                        }
                                    />
                                </FormItem>
                                <FormItem label="Reconciliation account">
                                    <Select
                                        size="sm"
                                        value={
                                            reconOptions.find(
                                                (o) =>
                                                    o.value ===
                                                    form.reconciliationAccountId,
                                            ) ?? null
                                        }
                                        options={reconOptions}
                                        onChange={(opt) =>
                                            setForm((f) => ({
                                                ...f,
                                                reconciliationAccountId:
                                                    opt?.value ?? '',
                                            }))
                                        }
                                    />
                                </FormItem>
                                <FormItem label="Default payment terms">
                                    <Select
                                        size="sm"
                                        value={
                                            termsOptions.find(
                                                (o) => o.value === form.paymentTermsId,
                                            ) ?? null
                                        }
                                        options={termsOptions}
                                        onChange={(opt) =>
                                            setForm((f) => ({
                                                ...f,
                                                paymentTermsId: opt?.value ?? '',
                                            }))
                                        }
                                    />
                                </FormItem>
                                <FormItem label="Credit limit">
                                    <Input
                                        size="sm"
                                        value={form.creditLimit}
                                        onChange={(e) =>
                                            setForm((f) => ({
                                                ...f,
                                                creditLimit: e.target.value,
                                            }))
                                        }
                                    />
                                </FormItem>
                                <FormItem label="Account status">
                                    <Select
                                        size="sm"
                                        value={{
                                            value: form.status,
                                            label: form.status,
                                        }}
                                        options={[
                                            { value: 'ACTIVE', label: 'ACTIVE' },
                                            { value: 'INACTIVE', label: 'INACTIVE' },
                                        ]}
                                        onChange={(opt) =>
                                            opt &&
                                            setForm((f) => ({
                                                ...f,
                                                status: opt.value as
                                                    | 'ACTIVE'
                                                    | 'INACTIVE',
                                            }))
                                        }
                                    />
                                </FormItem>
                                <label className="flex items-center gap-2 text-sm">
                                    <Checkbox
                                        checked={form.postingBlocked}
                                        onChange={(checked) =>
                                            setForm((f) => ({
                                                ...f,
                                                postingBlocked: Boolean(checked),
                                            }))
                                        }
                                    />
                                    Posting block
                                </label>
                                <label className="flex items-center gap-2 text-sm">
                                    <Checkbox
                                        checked={form.collectionBlocked}
                                        onChange={(checked) =>
                                            setForm((f) => ({
                                                ...f,
                                                collectionBlocked: Boolean(checked),
                                            }))
                                        }
                                    />
                                    Collection block
                                </label>
                                <label className="flex items-center gap-2 text-sm">
                                    <Checkbox
                                        checked={form.creditBlocked}
                                        onChange={(checked) =>
                                            setForm((f) => ({
                                                ...f,
                                                creditBlocked: Boolean(checked),
                                            }))
                                        }
                                    />
                                    Credit block
                                </label>
                                <Button
                                    size="sm"
                                    variant="solid"
                                    loading={saving}
                                    onClick={() => void saveProfile()}
                                >
                                    Save settings
                                </Button>
                            </div>
                        </AdaptiveCard>
                    </div>
                ) : null}
            </div>
        </PageContainer>
    )
}

export default CustomerAccountsPage
