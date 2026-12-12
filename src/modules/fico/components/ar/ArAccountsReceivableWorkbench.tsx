'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import type { ColumnDef } from '@tanstack/react-table'
import AdaptiveCard from '@/components/shared/AdaptiveCard'
import StatCard from '@/components/shared/StatCard'
import Button from '@/components/ui/Button'
import FilterBar from '@/components/shared/FilterBar'
import StatusBadge from '@/components/shared/StatusBadge'
import DatePicker from '@/components/ui/DatePicker'
import { FormItem } from '@/components/ui/Form'
import FicoLedgerTable from '../workbench/FicoLedgerTable'
import { FicoCodeCell, formatFicoDate } from '../ficoTableUi'
import { formatMoney } from '../journal/journalUi'
import FicoWorkbenchTabBar from '../workbench/FicoWorkbenchTabBar'
import {
    FicoWorkbenchAlert,
    FicoWorkbenchPanel,
} from '../workbench/FicoWorkbenchChrome'
import {
    accountsReceivableService,
    type ArAgingBuckets,
    type ArAgingReport,
    type ArClearingRow,
    type ArDashboard,
    type ArDocumentRow,
    type ArOpenItemRow,
    type ArPaymentRow,
} from '../../services/accountsReceivableService'
import ArAdjustmentDialog from './ArAdjustmentDialog'
import ArAgingVisualization from './ArAgingVisualization'
import ArClearingDialog from './ArClearingDialog'
import ArClearingHistoryDialog from './ArClearingHistoryDialog'
import ArCollectionDetailDialog from './ArCollectionDetailDialog'
import ArCollectionDialog from './ArCollectionDialog'
import ArCollectionProposalsPanel from './ArCollectionProposalsPanel'
import ArJournalDetailDialog from './ArJournalDetailDialog'
import { isCustomerCreditOpenItem, isOrdinaryReceivableOpenItem } from './arUtils'
import {
    HiOutlineCash,
    HiOutlineCheckCircle,
    HiOutlineClipboardList,
    HiOutlineCurrencyDollar,
    HiOutlineDocumentText,
    HiOutlineExclamation,
    HiOutlineClock,
    HiOutlineRefresh,
} from 'react-icons/hi'

type TabKey =
    | 'overview'
    | 'open-items'
    | 'collections'
    | 'proposals'
    | 'clearings'
    | 'adjustments'
    | 'aging'
    | 'reconciliation'

const TABS: { value: TabKey; label: string }[] = [
    { value: 'overview', label: 'Overview' },
    { value: 'open-items', label: 'Open items' },
    { value: 'collections', label: 'Collections' },
    { value: 'proposals', label: 'Collection proposals' },
    { value: 'clearings', label: 'Clearings' },
    { value: 'adjustments', label: 'Adjustments' },
    { value: 'aging', label: 'Aging detail' },
    { value: 'reconciliation', label: 'G/L reconciliation' },
]

const ADJUSTMENT_DOC_TYPES = new Set([
    'CREDIT_MEMO',
    'DEBIT_MEMO',
    'ADVANCE',
    'WRITE_OFF',
])

const isFicoOwnedAdjustment = (row: ArDocumentRow) =>
    ADJUSTMENT_DOC_TYPES.has(row.documentType) && row.status === 'POSTED'

type ClearingSeed = {
    customerId?: string
    customerLabel?: string
    currencyCode: string
    debitId?: string
    creditId?: string
}

function num(v: string | number | undefined) {
    const n = Number(v)
    return Number.isFinite(n) ? n : 0
}

const customerDisplayName = (row: ArOpenItemRow) => {
    const c = row.customer
    if (!c) return row.customerId
    const contact = c.contactName?.trim()
    const company = c.companyName?.trim()
    if (contact && company && contact !== company) return contact
    return contact || company || c.customerNumber
}

const referenceLabel = (row: ArOpenItemRow) =>
    row.document?.referenceNumber?.trim() || '—'

function buildOpenItemColumns(options?: {
    onClear?: (row: ArOpenItemRow) => void
    onCollect?: (row: ArOpenItemRow) => void
    onHistory?: (row: ArOpenItemRow) => void
    onJournal?: (row: ArOpenItemRow) => void
}): ColumnDef<ArOpenItemRow>[] {
    const columns: ColumnDef<ArOpenItemRow>[] = [
        {
            header: 'Customer',
            size: 200,
            cell: ({ row }) => (
                <FicoCodeCell
                    icon="posting"
                    code={row.original.customer?.customerNumber ?? '—'}
                    name={customerDisplayName(row.original)}
                />
            ),
        },
        {
            header: 'Type',
            size: 120,
            cell: ({ row }) => (
                <span className="inline-flex min-w-[9rem] flex-col gap-1 text-xs font-semibold uppercase tracking-wide text-gray-700 dark:text-gray-200">
                    {row.original.itemType.replace(/_/g, ' ')}
                    <span className="ml-1 text-gray-400">· {row.original.direction}</span>
                </span>
            ),
        },
        {
            header: 'Invoice / reference',
            cell: ({ row }) => (
                <span className="inline-flex min-w-[10rem] flex-col gap-1 font-mono text-xs font-semibold text-primary">
                    {referenceLabel(row.original)}
                    <span className="font-sans text-[11px] font-normal text-gray-400">
                        {row.original.document?.documentType?.replace(/_/g, ' ') ?? 'AR document'}
                    </span>
                </span>
            ),
        },
        {
            header: 'Due date',
            size: 110,
            cell: ({ row }) => (
                <div className="flex flex-col gap-1 whitespace-nowrap">
                    <span className="text-sm font-medium text-gray-800 dark:text-gray-200">
                        {formatFicoDate(row.original.dueDate)}
                    </span>
                    {['OPEN', 'PARTIALLY_CLEARED'].includes(row.original.status) && Number(row.original.openAmount) > 0 ? (
                        <span className="text-[11px] text-gray-400">
                            {Number(row.original.daysUntilDue ?? 0) > 0
                                ? `Due in ${row.original.daysUntilDue}d`
                                : Number(row.original.overdueDays ?? 0) > 0
                                  ? `${row.original.overdueDays}d overdue`
                                  : 'Due today'}
                        </span>
                    ) : row.original.clearedAt ? (
                        <span className="text-[11px] text-gray-400">Cleared {formatFicoDate(row.original.clearedAt)}</span>
                    ) : null}
                </div>
            ),
        },
        {
            header: 'Status',
            accessorKey: 'status',
            size: 110,
            cell: ({ row }) => (
                <StatusBadge
                    status={row.original.status}
                    tone={
                        row.original.status === 'OPEN'
                            ? 'warning'
                            : row.original.status === 'CLEARED'
                              ? 'success'
                              : 'default'
                    }
                />
            ),
        },
        {
            header: 'Days overdue',
            size: 100,
            cell: ({ row }) => {
                const days = Number(row.original.overdueDays ?? 0)
                return (
                    <span
                        className={
                            days > 0
                                ? 'inline-flex rounded-md bg-amber-50 px-2 py-1 text-xs font-semibold tabular-nums text-amber-700 dark:bg-amber-500/10 dark:text-amber-300'
                                : 'tabular-nums text-gray-400'
                        }
                    >
                        {days > 0 ? days : '—'}
                    </span>
                )
            },
        },
        {
            header: 'Days until due',
            size: 110,
            cell: ({ row }) => {
                const days = Number(row.original.daysUntilDue ?? 0)
                return (
                    <span
                        className={
                            days > 0
                                ? 'inline-flex rounded-md bg-emerald-50 px-2 py-1 text-xs font-semibold tabular-nums text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300'
                                : 'tabular-nums text-gray-400'
                        }
                    >
                        {days > 0 ? days : '—'}
                    </span>
                )
            },
        },
        {
            header: 'Open amount',
            size: 130,
            cell: ({ row }) => (
                <span className="block whitespace-nowrap text-right text-sm font-semibold tabular-nums text-gray-900 dark:text-gray-100">
                    {formatMoney(
                        row.original.currencyCode,
                        String(row.original.openAmount),
                    )}
                </span>
            ),
        },
        {
            header: 'Journal',
            size: 126,
            cell: ({ row }) =>
                row.original.document?.journalEntryId ? (
                    <Button
                        size="xs"
                        variant="plain"
                        icon={<HiOutlineDocumentText />}
                        className="!px-0 text-xs font-semibold text-primary"
                        onClick={() => options?.onJournal?.(row.original)}
                    >
                        View journal
                    </Button>
                ) : (
                    '—'
                ),
        },
    ]
    if (options?.onClear || options?.onCollect || options?.onHistory) {
        columns.push({
            header: 'Actions',
            size: 246,
            cell: ({ row }) => (
                <div
                    className="inline-flex items-center gap-1 rounded-lg border border-gray-200 bg-gray-50/80 p-1 shadow-sm dark:border-gray-700 dark:bg-gray-800/70"
                    role="group"
                    aria-label={`Actions for ${customerDisplayName(row.original)}`}
                >
                    {options.onCollect && isOrdinaryReceivableOpenItem(row.original) ? (
                        <Button
                            size="xs"
                            variant="default"
                            icon={<HiOutlineCash />}
                            aria-label="Collect payment"
                            title="Collect payment"
                            className="!h-8 !rounded-md !border-emerald-200 !bg-white !px-2 !py-1 !text-[11px] !font-semibold !text-emerald-700 hover:!border-emerald-300 hover:!bg-emerald-50 hover:!text-emerald-800 dark:!border-emerald-500/30 dark:!bg-gray-800 dark:!text-emerald-300 dark:hover:!bg-emerald-500/10"
                            onClick={() => options.onCollect?.(row.original)}
                        >
                            Collect
                        </Button>
                    ) : null}
                    {options.onClear &&
                    (isOrdinaryReceivableOpenItem(row.original) ||
                        isCustomerCreditOpenItem(row.original)) ? (
                        <Button
                            size="xs"
                            variant="default"
                            icon={<HiOutlineCheckCircle />}
                            aria-label="Clear open item"
                            title="Clear open item"
                            className="!h-8 !rounded-md !border-blue-200 !bg-white !px-2 !py-1 !text-[11px] !font-semibold !text-blue-700 hover:!border-blue-300 hover:!bg-blue-50 hover:!text-blue-800 dark:!border-blue-500/30 dark:!bg-gray-800 dark:!text-blue-300 dark:hover:!bg-blue-500/10"
                            onClick={() => options.onClear?.(row.original)}
                        >
                            Clear
                        </Button>
                    ) : null}
                    {options.onHistory ? (
                        <Button
                            size="xs"
                            variant="default"
                            icon={<HiOutlineClock />}
                            aria-label="View clearing history"
                            title="View clearing history"
                            className="!h-8 !rounded-md !border-gray-200 !bg-white !px-2 !py-1 !text-[11px] !font-semibold !text-gray-600 hover:!border-gray-300 hover:!bg-gray-100 hover:!text-gray-800 dark:!border-gray-600 dark:!bg-gray-800 dark:!text-gray-300 dark:hover:!bg-gray-700 dark:hover:!text-gray-100"
                            onClick={() => options.onHistory?.(row.original)}
                        >
                            History
                        </Button>
                    ) : null}
                </div>
            ),
        })
    }
    return columns
}

type AgingBucketRow = { bucket: string; amount: string | number; tone?: string }

const ArAccountsReceivableWorkbench = ({ companyId }: { companyId: string }) => {
    const [tab, setTab] = useState<TabKey>('overview')
    const [dashboard, setDashboard] = useState<ArDashboard | null>(null)
    const [openItems, setOpenItems] = useState<ArOpenItemRow[]>([])
    const [asOfDate, setAsOfDate] = useState(() => new Date().toISOString().slice(0, 10))
    const [aging, setAging] = useState<ArAgingReport | null>(null)
    const [recon, setRecon] = useState<{
        reconciled?: boolean
        accounts?: Array<{
            accountCode: string
            accountName: string
            difference: string | number
        }>
    } | null>(null)
    const [overdueOnly, setOverdueOnly] = useState(false)
    const [openItemStatus, setOpenItemStatus] = useState('')
    const [loading, setLoading] = useState(false)
    const [error, setError] = useState('')
    const [clearings, setClearings] = useState<ArClearingRow[]>([])
    const [payments, setPayments] = useState<ArPaymentRow[]>([])
    const [documents, setDocuments] = useState<ArDocumentRow[]>([])
    const [clearingOpen, setClearingOpen] = useState(false)
    const [clearingSeed, setClearingSeed] = useState<ClearingSeed | null>(null)
    const [collectionOpen, setCollectionOpen] = useState(false)
    const [collectionCustomerId, setCollectionCustomerId] = useState<string | undefined>()
    const [adjustmentOpen, setAdjustmentOpen] = useState(false)
    const [adjustmentCustomerId, setAdjustmentCustomerId] = useState<string | undefined>()
    const [historyOpenItemId, setHistoryOpenItemId] = useState<string | null>(null)
    const [paymentDetailId, setPaymentDetailId] = useState<string | null>(null)
    const [journalEntryId, setJournalEntryId] = useState<string | null>(null)
    const [clearingActionBusy, setClearingActionBusy] = useState<string | null>(null)
    const [paymentActionBusy, setPaymentActionBusy] = useState<string | null>(null)
    const [documentActionBusy, setDocumentActionBusy] = useState<string | null>(null)

    const currency = dashboard?.baseCurrency ?? aging?.items?.[0]?.currencyCode ?? 'PHP'
    const buckets: ArAgingBuckets | null =
        dashboard?.agingBuckets ?? aging?.buckets ?? null

    const reloadClearings = useCallback(() => {
        void accountsReceivableService
            .fetchClearings({ companyId })
            .then(setClearings)
            .catch(() => setClearings([]))
    }, [companyId])

    const reloadPayments = useCallback(() => {
        void accountsReceivableService
            .fetchPayments({ companyId })
            .then(setPayments)
            .catch(() => setPayments([]))
    }, [companyId])

    const reloadDocuments = useCallback(() => {
        void accountsReceivableService
            .fetchDocuments({ companyId })
            .then((rows) =>
                setDocuments(
                    rows.filter((row) => ADJUSTMENT_DOC_TYPES.has(row.documentType)),
                ),
            )
            .catch(() => setDocuments([]))
    }, [companyId])

    const reload = useCallback(() => {
        setLoading(true)
        setError('')
        Promise.all([
            accountsReceivableService.fetchDashboard(
                companyId,
                undefined,
                undefined,
                asOfDate,
            ),
            accountsReceivableService.fetchOpenItems(
                companyId,
                overdueOnly,
                asOfDate,
                undefined,
                openItemStatus || undefined,
            ),
            accountsReceivableService.fetchAging(companyId, asOfDate),
            tab === 'reconciliation'
                ? accountsReceivableService.fetchReconciliation(companyId)
                : Promise.resolve(null),
            tab === 'clearings'
                ? accountsReceivableService.fetchClearings({ companyId })
                : Promise.resolve(null),
            tab === 'collections'
                ? accountsReceivableService.fetchPayments({ companyId })
                : Promise.resolve(null),
            tab === 'adjustments'
                ? accountsReceivableService.fetchDocuments({ companyId })
                : Promise.resolve(null),
        ])
            .then(
                ([
                    dash,
                    items,
                    agingReport,
                    reconciliation,
                    clearingRows,
                    paymentRows,
                    documentRows,
                ]) => {
                setDashboard(dash)
                setOpenItems(items)
                setAging(agingReport)
                if (reconciliation) setRecon(reconciliation as typeof recon)
                if (clearingRows) setClearings(clearingRows)
                if (paymentRows) setPayments(paymentRows)
                if (documentRows) {
                    setDocuments(
                        documentRows.filter((row) =>
                            ADJUSTMENT_DOC_TYPES.has(row.documentType),
                        ),
                    )
                }
            })
            .catch((e) => setError(e instanceof Error ? e.message : 'Load failed'))
            .finally(() => setLoading(false))
    }, [companyId, overdueOnly, openItemStatus, tab, asOfDate])

    useEffect(() => {
        const timer = window.setTimeout(() => void reload(), 0)
        return () => window.clearTimeout(timer)
    }, [reload])

    const clearingCustomers = useMemo(() => {
        const byId = new Map<
            string,
            { customerId: string; label: string; currencyCode: string }
        >()
        for (const row of openItems) {
            if (byId.has(row.customerId)) continue
            byId.set(row.customerId, {
                customerId: row.customerId,
                label: `${row.customer?.customerNumber ?? row.customerId} · ${customerDisplayName(row)}`,
                currencyCode: row.currencyCode || currency,
            })
        }
        return [...byId.values()].sort((a, b) => a.label.localeCompare(b.label))
    }, [openItems, currency])

    const openClearingFor = useCallback(
        (row?: ArOpenItemRow) => {
            if (!row) {
                setClearingSeed({ currencyCode: currency })
                setClearingOpen(true)
                return
            }
            setClearingSeed({
                customerId: row.customerId,
                customerLabel: customerDisplayName(row),
                currencyCode: row.currencyCode || currency,
                debitId: isOrdinaryReceivableOpenItem(row) ? row.id : undefined,
                creditId: isCustomerCreditOpenItem(row) ? row.id : undefined,
            })
            setClearingOpen(true)
        },
        [currency],
    )

    const openItemColumns = useMemo(
        () =>
            buildOpenItemColumns({
                onCollect: (row) => {
                    setCollectionCustomerId(row.customerId)
                    setCollectionOpen(true)
                },
                onClear: openClearingFor,
                onHistory: (row) => setHistoryOpenItemId(row.id),
                onJournal: (row) =>
                    setJournalEntryId(row.document?.journalEntryId ?? null),
            }),
        [openClearingFor],
    )

    const clearingColumns = useMemo<ColumnDef<ArClearingRow>[]>(
        () => [
            {
                header: 'Clearing #',
                cell: ({ row }) => (
                    <span className="font-mono text-xs font-medium">
                        {row.original.clearingNumber}
                    </span>
                ),
            },
            {
                header: 'Customer',
                cell: ({ row }) =>
                    row.original.customer?.customerNumber ?? row.original.customerId,
            },
            {
                header: 'Date',
                size: 110,
                cell: ({ row }) => formatFicoDate(row.original.clearingDate),
            },
            {
                header: 'Amount',
                size: 120,
                cell: ({ row }) =>
                    formatMoney(
                        row.original.currencyCode,
                        String(row.original.totalAmount),
                    ),
            },
            {
                header: 'Reason',
                size: 150,
                cell: ({ row }) => (
                    <span title={row.original.reasonDetail ?? undefined}>
                        {row.original.reasonCode ?? 'AUTHORIZED_ADJUSTMENT'}
                    </span>
                ),
            },
            {
                header: 'Status',
                size: 110,
                cell: ({ row }) => (
                    <StatusBadge
                        status={row.original.status}
                        tone={
                            row.original.status === 'POSTED'
                                ? 'success'
                                : row.original.status === 'REVERSED'
                                  ? 'warning'
                                  : 'default'
                        }
                    />
                ),
            },
            {
                header: 'Journal',
                size: 100,
                cell: ({ row }) =>
                    row.original.journalEntryId ? (
                        <Link
                            className="text-xs font-medium text-primary hover:underline"
                            href={`/modules/fico/journal-entries/${row.original.journalEntryId}`}
                        >
                            View JE
                        </Link>
                    ) : (
                        <span className="text-xs text-gray-400">Subledger only</span>
                    ),
            },
            {
                header: 'Actions',
                size: 120,
                cell: ({ row }) =>
                    row.original.status === 'POSTED' ? (
                        <Button
                            size="xs"
                            variant="plain"
                            loading={clearingActionBusy === row.original.id}
                            onClick={() => {
                                const reason = window.prompt(
                                    'Reason for reversing this AR clearing',
                                )
                                if (!reason || reason.trim().length < 3) return
                                setClearingActionBusy(row.original.id)
                                void accountsReceivableService
                                    .reverseClearing({
                                        clearingId: row.original.id,
                                        companyId,
                                        reason: reason.trim(),
                                    })
                                    .then(() => {
                                        void reload()
                                        void reloadClearings()
                                    })
                                    .catch((err) =>
                                        setError(
                                            err instanceof Error
                                                ? err.message
                                                : 'Clearing reverse failed',
                                        ),
                                    )
                                    .finally(() => setClearingActionBusy(null))
                            }}
                        >
                            Reverse
                        </Button>
                    ) : (
                        '—'
                    ),
            },
        ],
        [clearingActionBusy, companyId, reload, reloadClearings],
    )

    const documentColumns = useMemo<ColumnDef<ArDocumentRow>[]>(
        () => [
            {
                header: 'Type',
                size: 130,
                cell: ({ row }) => (
                    <span className="text-xs font-medium">{row.original.documentType}</span>
                ),
            },
            {
                header: 'Customer',
                cell: ({ row }) =>
                    row.original.customer?.customerNumber ?? row.original.customerId,
            },
            {
                header: 'Reference',
                cell: ({ row }) => (
                    <span className="font-mono text-xs">
                        {row.original.referenceNumber?.trim() || '—'}
                    </span>
                ),
            },
            {
                header: 'Reason',
                size: 140,
                cell: ({ row }) => row.original.reasonCode ?? '—',
            },
            {
                header: 'Posting date',
                size: 110,
                cell: ({ row }) => formatFicoDate(row.original.postingDate),
            },
            {
                header: 'Amount',
                size: 120,
                cell: ({ row }) =>
                    formatMoney(
                        row.original.currencyCode,
                        row.original.receivableAmount || row.original.grossAmount,
                    ),
            },
            {
                header: 'Status',
                size: 110,
                cell: ({ row }) => (
                    <StatusBadge
                        status={row.original.status}
                        tone={
                            row.original.status === 'POSTED'
                                ? 'success'
                                : row.original.status === 'REVERSED'
                                  ? 'warning'
                                  : 'default'
                        }
                    />
                ),
            },
            {
                header: 'Journal',
                size: 88,
                cell: ({ row }) => (
                    <Link
                        className="text-xs font-medium text-primary hover:underline"
                        href={`/modules/fico/journal-entries/${row.original.journalEntryId}`}
                    >
                        View JE
                    </Link>
                ),
            },
            {
                header: 'Actions',
                size: 120,
                cell: ({ row }) =>
                    isFicoOwnedAdjustment(row.original) ? (
                        <Button
                            size="xs"
                            variant="plain"
                            loading={documentActionBusy === row.original.id}
                            onClick={() => {
                                const reason = window.prompt(
                                    'Reason for reversing this AR adjustment',
                                )
                                if (!reason || reason.trim().length < 3) return
                                setDocumentActionBusy(row.original.id)
                                void accountsReceivableService
                                    .reverseDocument({
                                        documentId: row.original.id,
                                        companyId,
                                        reason: reason.trim(),
                                    })
                                    .then(() => {
                                        void reload()
                                        void reloadDocuments()
                                    })
                                    .catch((err) =>
                                        setError(
                                            err instanceof Error
                                                ? err.message
                                                : 'Document reverse failed',
                                        ),
                                    )
                                    .finally(() => setDocumentActionBusy(null))
                            }}
                        >
                            Reverse
                        </Button>
                    ) : (
                        '—'
                    ),
            },
        ],
        [companyId, documentActionBusy, reload, reloadDocuments],
    )

    const paymentColumns = useMemo<ColumnDef<ArPaymentRow>[]>(
        () => [
            {
                header: 'Payment ref',
                cell: ({ row }) => (
                    <span className="font-mono text-xs font-medium">
                        {row.original.paymentNumber}
                    </span>
                ),
            },
            {
                header: 'Customer',
                cell: ({ row }) =>
                    row.original.customer?.customerNumber ?? row.original.customerId,
            },
            {
                header: 'Collection date',
                size: 120,
                cell: ({ row }) => formatFicoDate(row.original.paymentDate),
            },
            {
                header: 'Method',
                size: 110,
                cell: ({ row }) => row.original.paymentMethodCode ?? '—',
            },
            {
                header: 'Cash received',
                size: 110,
                cell: ({ row }) =>
                    formatMoney(row.original.currencyCode, row.original.cashAmount),
            },
            {
                header: 'Receipt gross',
                size: 110,
                cell: ({ row }) =>
                    formatMoney(row.original.currencyCode, row.original.totalAmount),
            },
            {
                header: 'Allocated',
                size: 110,
                cell: ({ row }) =>
                    formatMoney(row.original.currencyCode, row.original.allocatedAmount),
            },
            {
                header: 'Unallocated',
                size: 110,
                cell: ({ row }) =>
                    formatMoney(
                        row.original.currencyCode,
                        row.original.unallocatedAmount,
                    ),
            },
            {
                header: 'Journal',
                size: 88,
                cell: ({ row }) => (
                    <Link
                        className="text-xs font-medium text-primary hover:underline"
                        href={`/modules/fico/journal-entries/${row.original.journalEntryId}`}
                    >
                        View JE
                    </Link>
                ),
            },
            {
                header: 'Status',
                size: 100,
                cell: ({ row }) => (
                    <StatusBadge
                        status={row.original.status}
                        tone={
                            row.original.status === 'POSTED'
                                ? 'success'
                                : row.original.status === 'REVERSED'
                                  ? 'warning'
                                  : 'default'
                        }
                    />
                ),
            },
            {
                header: 'Actions',
                size: 180,
                cell: ({ row }) => (
                    <div className="flex flex-wrap gap-1">
                        <Button
                            size="xs"
                            variant="plain"
                            onClick={() => setPaymentDetailId(row.original.id)}
                        >
                            Details
                        </Button>
                        {row.original.status === 'POSTED' ? (
                            <Button
                                size="xs"
                                variant="plain"
                                loading={paymentActionBusy === row.original.id}
                                onClick={() => {
                                    const reason = window.prompt(
                                        'Reason for reversing this collection',
                                    )
                                    if (!reason || reason.trim().length < 3) return
                                    setPaymentActionBusy(row.original.id)
                                    void accountsReceivableService
                                        .reversePayment({
                                            paymentId: row.original.id,
                                            companyId,
                                            reason: reason.trim(),
                                        })
                                        .then(() => {
                                            void reload()
                                            void reloadPayments()
                                        })
                                        .catch((err) =>
                                            setError(
                                                err instanceof Error
                                                    ? err.message
                                                    : 'Collection reverse failed',
                                            ),
                                        )
                                        .finally(() => setPaymentActionBusy(null))
                                }}
                            >
                                Reverse
                            </Button>
                        ) : null}
                    </div>
                ),
            },
        ],
        [companyId, paymentActionBusy, reload, reloadPayments],
    )

    const agingBucketRows: AgingBucketRow[] = (() => {
        if (!buckets) return []
        return [
            { bucket: 'Current', amount: buckets.current, tone: 'text-emerald-700' },
            { bucket: '1–30 days', amount: buckets.days1To30 },
            { bucket: '31–60 days', amount: buckets.days31To60 },
            { bucket: '61–90 days', amount: buckets.days61To90 },
            { bucket: '90+ days', amount: buckets.over90, tone: 'text-rose-700' },
            {
                bucket: 'Customer credits',
                amount: buckets.customerCredits,
                tone: 'text-violet-700',
            },
        ]
    })()

    const agingBucketColumns = useMemo<ColumnDef<AgingBucketRow>[]>(
        () => [
            { header: 'Aging bucket', accessorKey: 'bucket' },
            {
                header: 'Open amount',
                cell: ({ row }) => (
                    <span
                        className={`tabular-nums font-semibold ${row.original.tone ?? ''}`}
                    >
                        {formatMoney(currency, String(row.original.amount))}
                    </span>
                ),
            },
        ],
        [currency],
    )

    const previewOpenItems = useMemo(() => openItems.slice(0, 8), [openItems])

    const filterChips = useMemo(() => {
        const chips = [] as Array<{ key: string; label: string; onRemove: () => void }>
        if (openItemStatus === 'CLEARED') {
            chips.push({
                key: 'status',
                label: 'Cleared items',
                onRemove: () => setOpenItemStatus(''),
            })
        }
        if (overdueOnly) {
            chips.push({
                key: 'overdue',
                label: 'Overdue only',
                onRemove: () => setOverdueOnly(false),
            })
        }
        return chips
    }, [openItemStatus, overdueOnly])

    const asOfLabel = formatFicoDate(asOfDate)

    const portfolioMetrics = useMemo(() => {
        if (!dashboard) return []
        return [
            {
                label: 'Credit limit (portfolio)',
                value: formatMoney(currency, dashboard.creditLimit),
            },
            {
                label: 'Credit exposure',
                value: formatMoney(currency, dashboard.creditExposure),
                emphasize: true,
            },
            {
                label: 'Available credit',
                value: formatMoney(
                    currency,
                    dashboard.availableCredit ?? '0',
                ),
            },
            {
                label: 'Open items',
                value: String(openItems.length),
            },
            {
                label: 'Customer advances',
                value: formatMoney(
                    currency,
                    dashboard.customerAdvanceBalance ?? '0',
                ),
            },
            {
                label: 'Unapplied receipts',
                value: formatMoney(
                    currency,
                    dashboard.unappliedReceiptBalance ?? '0',
                ),
            },
        ]
    }, [dashboard, currency, openItems.length])

    return (
        <>
            <div className="mt-2 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                <StatCard
                    label="Outstanding receivables"
                    value={formatMoney(currency, dashboard?.totalOutstanding ?? '0')}
                    icon={<HiOutlineCurrencyDollar />}
                    tone="info"
                    loading={loading && !dashboard}
                />
                <StatCard
                    label="Overdue"
                    value={formatMoney(currency, dashboard?.totalOverdue ?? '0')}
                    tone={num(dashboard?.totalOverdue) > 0 ? 'warning' : 'default'}
                    icon={<HiOutlineClipboardList />}
                    loading={loading && !dashboard}
                />
                <StatCard
                    label="Customer collections (period)"
                    value={formatMoney(currency, dashboard?.collectionsInPeriod ?? '0')}
                    tone="success"
                    icon={<HiOutlineCash />}
                    loading={loading && !dashboard}
                />
                <StatCard
                    label="Marketplace payouts (period)"
                    value={formatMoney(currency, dashboard?.marketplacePayoutsInPeriod ?? '0')}
                    tone="success"
                    icon={<HiOutlineCash />}
                    loading={loading && !dashboard}
                />
                <StatCard
                    label="Posting exceptions"
                    value={dashboard ? String(dashboard.postingExceptions) : '—'}
                    tone={dashboard && dashboard.postingExceptions > 0 ? 'warning' : 'default'}
                    icon={<HiOutlineExclamation />}
                    loading={loading && !dashboard}
                />
            </div>

            <FicoWorkbenchPanel>
                <FicoWorkbenchTabBar
                    value={tab}
                    onChange={(v) => setTab(v as TabKey)}
                    tabs={TABS}
                    actions={
                        <div className="flex flex-wrap gap-2">
                            <Button
                                size="sm"
                                variant="solid"
                                onClick={() => {
                                    setCollectionCustomerId(undefined)
                                    setCollectionOpen(true)
                                }}
                            >
                                Record collection
                            </Button>
                            <Button
                                size="sm"
                                variant="plain"
                                onClick={() => {
                                    setAdjustmentCustomerId(undefined)
                                    setAdjustmentOpen(true)
                                }}
                            >
                                New adjustment
                            </Button>
                            <Link href="/modules/fico/accounts-receivable/customer-accounts">
                                <Button size="sm" variant="plain">
                                    Customer accounts
                                </Button>
                            </Link>
                            <Button
                                size="sm"
                                variant="plain"
                                loading={loading}
                                icon={<HiOutlineRefresh />}
                                onClick={() => void reload()}
                            >
                                Refresh
                            </Button>
                        </div>
                    }
                />

                <FicoWorkbenchAlert message={error} onDismiss={() => setError('')} />

                {(tab === 'overview' || tab === 'aging') && (
                    <div className="mt-4 flex flex-wrap items-end justify-between gap-3 rounded-xl border border-gray-200/90 bg-gray-50/60 p-3 dark:border-gray-800 dark:bg-gray-900/40">
                        <div className="flex flex-wrap items-end gap-3">
                            <FormItem label="As-of date" className="mb-0">
                                <DatePicker
                                    value={new Date(asOfDate)}
                                    onChange={(d) => {
                                        if (d) {
                                            setAsOfDate(d.toISOString().slice(0, 10))
                                        }
                                    }}
                                    size="sm"
                                />
                            </FormItem>
                            <p className="pb-2 text-xs text-gray-500 dark:text-gray-400">
                                Aging buckets and overdue days use this date.
                            </p>
                        </div>
                        {tab === 'overview' && (
                            <Button
                                size="sm"
                                variant="solid"
                                onClick={() => setTab('open-items')}
                            >
                                View all open items ({openItems.length})
                            </Button>
                        )}
                    </div>
                )}

                {tab === 'overview' && (
                    <div className="mt-4 space-y-4">
                        <div className="grid gap-4 lg:grid-cols-5">
                            <div className="lg:col-span-3">
                                <ArAgingVisualization
                                    currency={currency}
                                    buckets={buckets}
                                    asOfLabel={asOfLabel}
                                    loading={loading && !buckets}
                                    totalReceivable={
                                        dashboard?.totalReceivable ??
                                        dashboard?.totalOutstanding
                                    }
                                />
                            </div>
                            <div className="lg:col-span-2">
                                <AdaptiveCard className="h-full" bodyClass="p-5">
                                    <h3 className="text-sm font-semibold text-gray-900 dark:text-gray-100">
                                        Credit &amp; portfolio
                                    </h3>
                                    <p className="mt-1 text-xs text-gray-500">
                                        Company scope · {currency}
                                    </p>
                                    <dl className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-1">
                                        {portfolioMetrics.map((metric) => (
                                            <div
                                                key={metric.label}
                                                className="rounded-lg border border-gray-100 bg-gray-50/80 px-3 py-2.5 dark:border-gray-800 dark:bg-gray-900/40"
                                            >
                                                <dt className="text-[11px] font-medium uppercase tracking-wide text-gray-500">
                                                    {metric.label}
                                                </dt>
                                                <dd
                                                    className={`mt-0.5 tabular-nums ${
                                                        metric.emphasize
                                                            ? 'text-lg font-semibold text-gray-900 dark:text-gray-100'
                                                            : 'text-base font-medium text-gray-800 dark:text-gray-200'
                                                    }`}
                                                >
                                                    {loading && !dashboard
                                                        ? '…'
                                                        : metric.value}
                                                </dd>
                                            </div>
                                        ))}
                                    </dl>
                                </AdaptiveCard>
                            </div>
                        </div>

                        <FicoLedgerTable
                            title="Bucket summary"
                            description="Tabular view of the same aging distribution shown above."
                            columns={agingBucketColumns}
                            data={agingBucketRows}
                            loading={loading}
                            hidePagination
                            tableMinWidthClass="min-w-[480px]"
                        />

                        <FicoLedgerTable
                            title="Open items at a glance"
                            description="Track receivables by customer, due date, balance, and source journal."
                            toolbar={
                                <div className="flex items-center gap-3">
                                    <span className="rounded-full bg-gray-100 px-2.5 py-1 text-[11px] font-semibold tabular-nums text-gray-600 dark:bg-gray-800 dark:text-gray-300">
                                        {previewOpenItems.length} shown
                                    </span>
                                    {openItems.length > previewOpenItems.length ? (
                                        <Button
                                            size="sm"
                                            variant="plain"
                                            onClick={() => setTab('open-items')}
                                        >
                                            View all {openItems.length}
                                        </Button>
                                    ) : null}
                                </div>
                            }
                            columns={openItemColumns}
                            data={previewOpenItems}
                            loading={loading}
                            noData={!loading && !previewOpenItems.length}
                            hidePagination
                            tableMinWidthClass="min-w-[1080px]"
                        />
                    </div>
                )}

                {tab === 'open-items' && (
                    <div className="mt-4 space-y-4">
                        <FilterBar
                            fields={[
                                {
                                    key: 'overdue',
                                    label: 'Scope',
                                    kind: 'select',
                                    value: overdueOnly ? 'overdue' : 'all',
                                    options: [
                                        { value: 'all', label: 'All open items' },
                                        { value: 'overdue', label: 'Overdue only' },
                                    ],
                                    onChange: (v) => setOverdueOnly(v === 'overdue'),
                                },
                                {
                                    key: 'status',
                                    label: 'Status',
                                    kind: 'select',
                                    value: openItemStatus || 'OPEN',
                                    options: [
                                        { value: 'OPEN', label: 'Open & partial' },
                                        { value: 'CLEARED', label: 'Cleared' },
                                    ],
                                    onChange: (value) =>
                                        setOpenItemStatus(value === 'CLEARED' ? 'CLEARED' : ''),
                                },
                            ]}
                            chips={filterChips}
                            onClear={() => {
                                setOverdueOnly(false)
                                setOpenItemStatus('')
                            }}
                            actions={
                                <Button
                                    size="sm"
                                    variant="solid"
                                    loading={loading}
                                    onClick={reload}
                                >
                                    Apply
                                </Button>
                            }
                        />
                        <FicoLedgerTable
                            title="Customer open items"
                            description="Receivables, credit memos, advances, and unapplied receipts — clear credits against invoices without re-posting cash."
                            columns={openItemColumns}
                            data={openItems}
                            loading={loading}
                            noData={!loading && !openItems.length}
                            hidePagination={openItems.length <= 25}
                            tableMinWidthClass="min-w-[1150px]"
                        />
                    </div>
                )}

                {tab === 'collections' && (
                    <div className="mt-4 space-y-4">
                        <FicoLedgerTable
                            title="Customer collections"
                            description="Posted receipts with invoice allocations, unapplied remainders, and journal links."
                            toolbar={
                                <Button
                                    size="sm"
                                    variant="solid"
                                    onClick={() => {
                                        setCollectionCustomerId(undefined)
                                        setCollectionOpen(true)
                                    }}
                                >
                                    Record collection
                                </Button>
                            }
                            columns={paymentColumns}
                            data={payments}
                            loading={loading}
                            noData={!loading && !payments.length}
                            hidePagination={payments.length <= 25}
                            tableMinWidthClass="min-w-[1100px]"
                        />
                    </div>
                )}

                {tab === 'proposals' && <ArCollectionProposalsPanel companyId={companyId} />}

                {tab === 'clearings' && (
                    <div className="mt-4 space-y-4">
                        <FicoLedgerTable
                            title="AR clearings"
                            description="Posted netting between customer receivables and credits / advances / unapplied receipts."
                            toolbar={
                                <Button
                                    size="sm"
                                    variant="solid"
                                    onClick={() => openClearingFor()}
                                >
                                    New clearing
                                </Button>
                            }
                            columns={clearingColumns}
                            data={clearings}
                            loading={loading}
                            noData={!loading && !clearings.length}
                            hidePagination={clearings.length <= 25}
                            tableMinWidthClass="min-w-[960px]"
                        />
                    </div>
                )}

                {tab === 'adjustments' && (
                    <div className="mt-4 space-y-4">
                        <FicoLedgerTable
                            title="Customer adjustments"
                            description="FICO-owned credit memos, debit memos, advances, and write-offs — not SD sales-return events."
                            toolbar={
                                <Button
                                    size="sm"
                                    variant="solid"
                                    onClick={() => {
                                        setAdjustmentCustomerId(undefined)
                                        setAdjustmentOpen(true)
                                    }}
                                >
                                    New adjustment
                                </Button>
                            }
                            columns={documentColumns}
                            data={documents}
                            loading={loading}
                            noData={!loading && !documents.length}
                            hidePagination={documents.length <= 25}
                            tableMinWidthClass="min-w-[1100px]"
                        />
                    </div>
                )}

                {tab === 'aging' && (
                    <FicoLedgerTable
                        title="Aging detail"
                        description={`Open items by due date vs as-of · overdue and days until due · as of ${asOfLabel}`}
                        toolbar={
                            aging ? (
                                <span className="text-xs font-medium tabular-nums text-gray-600 dark:text-gray-300">
                                    Total receivable{' '}
                                    {formatMoney(
                                        currency,
                                        aging.totalReceivable ?? '0',
                                    )}
                                </span>
                            ) : null
                        }
                        columns={openItemColumns}
                        data={aging?.items ?? openItems}
                        loading={loading}
                        noData={!loading && !(aging?.items?.length || openItems.length)}
                        hidePagination={(aging?.items?.length ?? openItems.length) <= 25}
                        tableMinWidthClass="min-w-[1150px]"
                    />
                )}

                {tab === 'reconciliation' && (
                    <div className="mt-4">
                        <FicoLedgerTable
                            title="Receivable control accounts"
                            description="Subledger balance vs G/L reconciliation account movement."
                            toolbar={
                                recon ? (
                                    <StatusBadge
                                        status={recon.reconciled ? 'Reconciled' : 'Variance'}
                                        tone={recon.reconciled ? 'success' : 'warning'}
                                    />
                                ) : null
                            }
                            columns={[
                                {
                                    header: 'G/L account',
                                    cell: ({ row }) => (
                                        <FicoCodeCell
                                            icon="account"
                                            code={row.original.accountCode}
                                            name={row.original.accountName}
                                        />
                                    ),
                                },
                                {
                                    header: 'Variance',
                                    cell: ({ row }) => (
                                        <span
                                            className={
                                                Number(row.original.difference) === 0
                                                    ? 'tabular-nums text-emerald-600'
                                                    : 'tabular-nums font-semibold text-amber-600'
                                            }
                                        >
                                            {formatMoney(
                                                currency,
                                                String(row.original.difference),
                                            )}
                                        </span>
                                    ),
                                },
                                {
                                    header: 'Status',
                                    cell: ({ row }) => (
                                        <StatusBadge
                                            status={
                                                Number(row.original.difference) === 0
                                                    ? 'RECONCILED'
                                                    : 'VARIANCE'
                                            }
                                            tone={
                                                Number(row.original.difference) === 0
                                                    ? 'success'
                                                    : 'warning'
                                            }
                                        />
                                    ),
                                },
                            ]}
                            data={recon?.accounts ?? []}
                            loading={loading}
                            noData={!loading && !recon?.accounts?.length}
                            hidePagination
                            tableMinWidthClass="min-w-[720px]"
                        />
                    </div>
                )}
            </FicoWorkbenchPanel>

            {clearingSeed ? (
                <ArClearingDialog
                    companyId={companyId}
                    open={clearingOpen}
                    customers={clearingCustomers}
                    customerId={clearingSeed.customerId}
                    customerLabel={clearingSeed.customerLabel}
                    currencyCode={clearingSeed.currencyCode}
                    openItems={
                        clearingSeed.customerId
                            ? openItems.filter(
                                  (row) =>
                                      row.customerId === clearingSeed.customerId,
                              )
                            : openItems
                    }
                    debitItemId={clearingSeed.debitId}
                    creditItemId={clearingSeed.creditId}
                    onClose={() => {
                        setClearingOpen(false)
                        setClearingSeed(null)
                    }}
                    onSuccess={() => {
                        void reload()
                        void reloadClearings()
                    }}
                />
            ) : null}

            <ArCollectionDialog
                companyId={companyId}
                open={collectionOpen}
                customers={clearingCustomers}
                customerId={collectionCustomerId}
                currencyCode={currency}
                onClose={() => {
                    setCollectionOpen(false)
                    setCollectionCustomerId(undefined)
                }}
                onSuccess={() => {
                    void reload()
                    void reloadPayments()
                }}
            />

            <ArAdjustmentDialog
                companyId={companyId}
                open={adjustmentOpen}
                customers={clearingCustomers}
                customerId={adjustmentCustomerId}
                currencyCode={currency}
                onClose={() => {
                    setAdjustmentOpen(false)
                    setAdjustmentCustomerId(undefined)
                }}
                onSuccess={() => {
                    void reload()
                    void reloadDocuments()
                }}
            />

            <ArClearingHistoryDialog
                companyId={companyId}
                openItemId={historyOpenItemId}
                open={Boolean(historyOpenItemId)}
                onClose={() => setHistoryOpenItemId(null)}
            />

            <ArCollectionDetailDialog
                companyId={companyId}
                paymentId={paymentDetailId}
                open={Boolean(paymentDetailId)}
                onClose={() => setPaymentDetailId(null)}
            />

            <ArJournalDetailDialog
                companyId={companyId}
                journalId={journalEntryId}
                open={Boolean(journalEntryId)}
                onClose={() => setJournalEntryId(null)}
            />
        </>
    )
}

export default ArAccountsReceivableWorkbench
