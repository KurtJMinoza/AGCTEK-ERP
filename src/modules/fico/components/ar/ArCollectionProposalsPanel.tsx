'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ColumnDef } from '@tanstack/react-table'
import Button from '@/components/ui/Button'
import Input from '@/components/ui/Input'
import Select from '@/components/ui/Select'
import DatePicker from '@/components/ui/DatePicker'
import { FormItem } from '@/components/ui/Form'
import Alert from '@/components/ui/Alert'
import StatusBadge from '@/components/shared/StatusBadge'
import FicoLedgerTable from '../workbench/FicoLedgerTable'
import { formatFicoDate } from '../ficoTableUi'
import { formatMoney } from '../journal/journalUi'
import {
    accountsReceivableService,
    type ArCollectionProposalRow,
} from '../../services/accountsReceivableService'
import dayjs from 'dayjs'

type Props = {
    companyId: string
}

const statusOptions = [
    { value: '', label: 'All statuses' },
    { value: 'PENDING', label: 'Pending' },
    { value: 'FOLLOWED_UP', label: 'Followed up' },
    { value: 'PROMISED_PAYMENT', label: 'Promised payment' },
    { value: 'PARTIALLY_COLLECTED', label: 'Partially collected' },
    { value: 'COLLECTED', label: 'Collected' },
    { value: 'CANCELLED', label: 'Cancelled' },
]

const agingOptions = [
    { value: '', label: 'Any aging' },
    { value: 'CURRENT', label: 'Current' },
    { value: '1_30', label: '1–30 days' },
    { value: '31_60', label: '31–60 days' },
    { value: '61_90', label: '61–90 days' },
    { value: 'OVER_90', label: 'Over 90 days' },
]

const ArCollectionProposalsPanel = ({ companyId }: Props) => {
    const [rows, setRows] = useState<ArCollectionProposalRow[]>([])
    const [statusFilter, setStatusFilter] = useState('')
    const [loading, setLoading] = useState(false)
    const [error, setError] = useState('')
    const [minOverdueDays, setMinOverdueDays] = useState('1')
    const [agingBucket, setAgingBucket] = useState('')
    const [expectedDate, setExpectedDate] = useState<Date | null>(new Date())
    const [selectedId, setSelectedId] = useState<string | null>(null)
    const [followUpStatus, setFollowUpStatus] = useState('FOLLOWED_UP')
    const [promisedAmount, setPromisedAmount] = useState('')
    const [remarks, setRemarks] = useState('')
    const [assignedUserId, setAssignedUserId] = useState('')

    const selected = useMemo(
        () => rows.find((row) => row.id === selectedId) ?? null,
        [rows, selectedId],
    )

    const reload = useCallback(async () => {
        setLoading(true)
        setError('')
        try {
            const data = await accountsReceivableService.fetchCollectionProposals({
                companyId,
                status: statusFilter || undefined,
            })
            setRows(data.rows)
        } catch (e) {
            setError(e instanceof Error ? e.message : 'Unable to load proposals')
            setRows([])
        } finally {
            setLoading(false)
        }
    }, [companyId, statusFilter])

    useEffect(() => {
        void reload()
    }, [reload])

    const generate = async () => {
        setLoading(true)
        setError('')
        try {
            await accountsReceivableService.generateCollectionProposals({
                companyId,
                minOverdueDays: Number(minOverdueDays) || 0,
                agingBucket: agingBucket || undefined,
                expectedCollectionDate: expectedDate
                    ? dayjs(expectedDate).format('YYYY-MM-DD')
                    : undefined,
            })
            await reload()
        } catch (e) {
            setError(e instanceof Error ? e.message : 'Generate failed')
        } finally {
            setLoading(false)
        }
    }

    const saveFollowUp = async () => {
        if (!selected) return
        setLoading(true)
        setError('')
        try {
            await accountsReceivableService.updateCollectionProposal(selected.id, {
                companyId,
                status: followUpStatus,
                followUpDate: dayjs().format('YYYY-MM-DD'),
                expectedCollectionDate: expectedDate
                    ? dayjs(expectedDate).format('YYYY-MM-DD')
                    : undefined,
                promisedAmount: promisedAmount.trim()
                    ? Number(promisedAmount)
                    : undefined,
                remarks: remarks.trim() || undefined,
                assignedUserId: assignedUserId.trim() || undefined,
                cancelReason:
                    followUpStatus === 'CANCELLED'
                        ? remarks.trim() || 'Cancelled from workbench'
                        : undefined,
            })
            await reload()
        } catch (e) {
            setError(e instanceof Error ? e.message : 'Update failed')
        } finally {
            setLoading(false)
        }
    }

    const columns = useMemo<ColumnDef<ArCollectionProposalRow>[]>(
        () => [
            {
                header: 'Proposal',
                cell: ({ row }) => (
                    <button
                        type="button"
                        className="font-mono text-xs font-medium text-primary hover:underline"
                        onClick={() => {
                            setSelectedId(row.original.id)
                            setFollowUpStatus(
                                ['COLLECTED', 'PARTIALLY_COLLECTED'].includes(
                                    row.original.status,
                                )
                                    ? 'FOLLOWED_UP'
                                    : row.original.status,
                            )
                            setPromisedAmount(row.original.promisedAmount ?? '')
                            setRemarks(row.original.remarks ?? '')
                            setAssignedUserId(row.original.assignedUserId ?? '')
                        }}
                    >
                        {row.original.proposalNumber}
                    </button>
                ),
            },
            {
                header: 'Customer',
                cell: ({ row }) =>
                    row.original.customer?.customerNumber ?? row.original.customerId,
            },
            {
                header: 'Outstanding invoices',
                cell: ({ row }) =>
                    String(row.original.lines?.filter((l) => l.included).length ?? 0),
            },
            {
                header: 'Total receivables',
                cell: ({ row }) =>
                    formatMoney(row.original.currencyCode, row.original.totalReceivable),
            },
            {
                header: 'Overdue',
                cell: ({ row }) =>
                    formatMoney(row.original.currencyCode, row.original.overdueAmount),
            },
            {
                header: 'Proposed',
                cell: ({ row }) =>
                    formatMoney(row.original.currencyCode, row.original.proposedAmount),
            },
            {
                header: 'Collected (actual)',
                cell: ({ row }) =>
                    formatMoney(row.original.currencyCode, row.original.collectedAmount),
            },
            {
                header: 'Expected',
                cell: ({ row }) => formatFicoDate(row.original.expectedCollectionDate),
            },
            {
                header: 'Status',
                cell: ({ row }) => (
                    <StatusBadge
                        status={row.original.status}
                        tone={
                            row.original.status === 'COLLECTED'
                                ? 'success'
                                : row.original.status === 'CANCELLED'
                                  ? 'warning'
                                  : 'default'
                        }
                    />
                ),
            },
        ],
        [],
    )

    return (
        <div className="mt-4 space-y-4">
            {error ? <Alert type="danger" showIcon title={error} /> : null}
            <div className="flex flex-wrap items-end gap-3 rounded-xl border border-gray-200 p-3 dark:border-gray-800">
                <FormItem label="Min overdue days" className="mb-0">
                    <Input
                        size="sm"
                        className="w-24"
                        value={minOverdueDays}
                        onChange={(e) => setMinOverdueDays(e.target.value)}
                    />
                </FormItem>
                <FormItem label="Aging bucket" className="mb-0 min-w-[160px]">
                    <Select
                        size="sm"
                        value={
                            agingOptions.find((o) => o.value === agingBucket) ??
                            agingOptions[0]
                        }
                        options={agingOptions}
                        onChange={(opt) => setAgingBucket(opt?.value ?? '')}
                    />
                </FormItem>
                <FormItem label="Expected collection" className="mb-0">
                    <DatePicker value={expectedDate} onChange={setExpectedDate} size="sm" />
                </FormItem>
                <Button size="sm" variant="solid" loading={loading} onClick={() => void generate()}>
                    Generate proposals
                </Button>
                <FormItem label="Filter status" className="mb-0 min-w-[180px]">
                    <Select
                        size="sm"
                        value={
                            statusOptions.find((o) => o.value === statusFilter) ??
                            statusOptions[0]
                        }
                        options={statusOptions}
                        onChange={(opt) => setStatusFilter(opt?.value ?? '')}
                    />
                </FormItem>
            </div>
            <FicoLedgerTable
                title="Collection proposals"
                description="Follow-up lists only — proposals never post journals or reduce receivables. Collected amounts come from posted AR collections."
                columns={columns}
                data={rows}
                loading={loading}
                noData={!loading && !rows.length}
                hidePagination={rows.length <= 25}
                tableMinWidthClass="min-w-[1100px]"
            />
            {selected ? (
                <div className="rounded-xl border border-gray-200 p-4 dark:border-gray-800">
                    <h4 className="text-sm font-semibold">
                        Follow-up · {selected.proposalNumber}
                    </h4>
                    <p className="mt-1 text-xs text-gray-500">
                        Related invoices:{' '}
                        {(selected.lines ?? [])
                            .filter((line) => line.included)
                            .map(
                                (line) =>
                                    line.openItem?.document?.referenceNumber ||
                                    line.openItemId,
                            )
                            .join(', ') || '—'}
                    </p>
                    <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                        <FormItem label="Status">
                            <Select
                                size="sm"
                                value={
                                    statusOptions.find((o) => o.value === followUpStatus) ??
                                    null
                                }
                                options={statusOptions.filter((o) => o.value)}
                                onChange={(opt) =>
                                    opt && setFollowUpStatus(opt.value)
                                }
                            />
                        </FormItem>
                        <FormItem label="Promised amount">
                            <Input
                                size="sm"
                                value={promisedAmount}
                                onChange={(e) => setPromisedAmount(e.target.value)}
                            />
                        </FormItem>
                        <FormItem label="Assigned user id">
                            <Input
                                size="sm"
                                value={assignedUserId}
                                onChange={(e) => setAssignedUserId(e.target.value)}
                            />
                        </FormItem>
                        <FormItem label="Remarks">
                            <Input
                                size="sm"
                                value={remarks}
                                onChange={(e) => setRemarks(e.target.value)}
                            />
                        </FormItem>
                    </div>
                    <div className="mt-3">
                        <Button
                            size="sm"
                            variant="solid"
                            loading={loading}
                            onClick={() => void saveFollowUp()}
                        >
                            Save follow-up
                        </Button>
                    </div>
                </div>
            ) : null}
        </div>
    )
}

export default ArCollectionProposalsPanel
