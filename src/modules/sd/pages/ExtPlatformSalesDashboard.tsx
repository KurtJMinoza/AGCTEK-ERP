'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import dayjs from 'dayjs'
import {
    HiOutlineBan,
    HiOutlineClipboardCheck,
    HiOutlineDocumentAdd,
    HiOutlineEye,
    HiOutlinePencil,
    HiOutlineCog,
    HiOutlineRefresh,
    HiOutlineSearch,
    HiOutlineTrash,
} from 'react-icons/hi'
import PageContainer from '@/components/shared/PageContainer'
import PageHeader from '@/components/shared/PageHeader'
import { type ColumnDef } from '@/components/shared/DataTable'
import ExtPlatformResponsiveTable from '@/modules/mm/receiving/components/ReceivingResponsiveTable'
import ConfirmDialog from '@/components/shared/ConfirmDialog'
import AdaptiveCard from '@/components/shared/AdaptiveCard'
import Card from '@/components/ui/Card'
import Button from '@/components/ui/Button'
import Input from '@/components/ui/Input'
import Select from '@/components/ui/Select'
import Notification from '@/components/ui/Notification'
import toast from '@/components/ui/toast'
import { sdParentBreadcrumbs } from '../utils/sdPageUi'
import { SdDocCell } from '../components/SdDataTableCells'
import {
    RcvPartyCell,
    rcvMobileCardEnterClass,
} from '@/modules/mm/receiving/components/receivingTableUi'
import {
    EXT_PLATFORM_STATUS,
    ExtPlatformCompanyCell,
    ExtPlatformLinesCell,
    ExtPlatformRefCell,
    ExtPlatformStatusCell,
    ExtPlatformTotalCell,
    ExtPlatformTrackingCell,
    uniqueLineValues,
} from '../components/extPlatformTableUi'
import ExtPlatformTransactionDialog from '../components/ExtPlatformTransactionDialog'
import ExtPlatformTransactionDetailDialog from '../components/ExtPlatformTransactionDetailDialog'
import { EXT_PLATFORM_ACCOUNTING_CHANGED_EVENT } from '../components/ExtPlatformAccountingPanel'
import ExtPlatformSalesSourcesDialog from '../components/ExtPlatformSalesSourcesDialog'
import {
    isExternalPlatformSource,
    SourceBadge,
} from '../components/extPlatformUi'
import POSVoidDialog from '../components/POSVoidDialog'
import useResourceAccess from '@/utils/hooks/useResourceAccess'
import { orgService } from '@/modules/mm/material-master/services/referenceService'
import {
    fetchSalesSources,
    fetchExtPlatformTransaction,
    fetchExtPlatformTransactions,
    fetchExtPlatformReportSummary,
    confirmExtPlatformOrder,
    deleteExtPlatformTransaction,
    voidExtPlatformTransaction,
} from '../services/extPlatformService'
import type {
    SalesSource,
    ExtPlatformTransaction,
    ExtPlatformReportSummary,
} from '../types/extPlatform'

const ROUTE_PATH = '/modules/sd/ext-platform-sales'

const formatMoney = (v: number | string | null | undefined) => {
    const n = Number(v ?? 0)
    return `₱${n.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

// ── Main page ──

/** Quick-pick reasons when a confirmed / approved platform sale is voided. */
const VOID_REASONS = [
    'Order cancelled on the platform',
    'Customer returned the order',
    'Wrong item or quantity recorded',
    'Duplicate transaction',
    'Payment problem',
]

export default function ExtPlatformSalesDashboard() {
    const { canUpdate } = useResourceAccess('sd.ext-platform-sales')
    // Master data
    const [sources, setSources] = useState<SalesSource[]>([])
    const [companies, setCompanies] = useState<
        { value: string; label: string }[]
    >([])

    // List state
    const [transactions, setTransactions] = useState<ExtPlatformTransaction[]>(
        [],
    )
    const [total, setTotal] = useState(0)
    const [loading, setLoading] = useState(true)
    const [search, setSearch] = useState('')
    const [filterSource, setFilterSource] = useState('')
    const [filterCompany, setFilterCompany] = useState('')
    const [filterStatus, setFilterStatus] = useState('')
    const [summary, setSummary] = useState<ExtPlatformReportSummary | null>(
        null,
    )

    // Entry dialog: closed, new transaction, or a draft being edited
    const [entry, setEntry] = useState<
        { mode: 'create' } | { mode: 'edit'; tx: ExtPlatformTransaction } | null
    >(null)

    // Detail dialog
    const [detailTx, setDetailTx] = useState<ExtPlatformTransaction | null>(
        null,
    )

    // Delete confirm
    const [deleteTx, setDeleteTx] = useState<ExtPlatformTransaction | null>(
        null,
    )

    // Void (confirmed / approved sales; needs a reason)
    const [voidTx, setVoidTx] = useState<ExtPlatformTransaction | null>(null)
    const [voiding, setVoiding] = useState(false)
    const [sourcesOpen, setSourcesOpen] = useState(false)

    // ── Load master data ──

    useEffect(() => {
        fetchSalesSources()
            .then(setSources)
            .catch(() => {})

        orgService
            .companies()
            .then((list) =>
                setCompanies(list.map((c) => ({ value: c.id, label: c.name }))),
            )
            .catch(() => {})
    }, [])

    // ── Load transactions ──

    const listRequest = useRef(0)
    const summaryRequest = useRef(0)
    const detailRequest = useRef(0)

    const loadTransactions = useCallback(async () => {
        const request = ++listRequest.current
        setLoading(true)
        try {
            const params: Record<string, string | number> = { limit: 200 }
            if (filterCompany) params.companyId = filterCompany
            if (filterSource) params.salesSourceId = filterSource
            if (filterStatus) params.status = filterStatus
            if (search) params.search = search
            const result = await fetchExtPlatformTransactions(params)
            if (request !== listRequest.current) return
            setTransactions(result.data)
            setTotal(result.total)
        } catch {
            // silent
        } finally {
            if (request === listRequest.current) setLoading(false)
        }
    }, [filterCompany, filterSource, filterStatus, search])

    useEffect(() => {
        loadTransactions()
    }, [loadTransactions])

    // ── Load summary ──

    const loadSummary = useCallback(async () => {
        const request = ++summaryRequest.current
        try {
            const params: Record<string, string> = {}
            if (filterCompany) params.companyId = filterCompany
            if (filterSource) params.salesSourceId = filterSource
            const res = await fetchExtPlatformReportSummary(params)
            if (request === summaryRequest.current) setSummary(res)
        } catch {
            // silent
        }
    }, [filterCompany, filterSource])

    useEffect(() => {
        loadSummary()
    }, [loadSummary])

    // ── Source options ──

    const sourceOptions = useMemo(
        () => [
            { value: '', label: 'All Sources' },
            ...sources
                .filter((s) => s.isActive && isExternalPlatformSource(s))
                .map((s) => ({ value: s.id, label: s.name })),
        ],
        [sources],
    )

    // ── Detail ──

    const refreshDetail = useCallback(async (id: string) => {
        const request = ++detailRequest.current
        try {
            const full = await fetchExtPlatformTransaction(id)
            if (request !== detailRequest.current) return
            setDetailTx((current) => (current?.id === full.id ? full : current))
            return full
        } catch {
            // Keep the current detail if the refresh fails.
        }
    }, [])

    /**
     * Opens the detail with the full record. The list does not carry the MM
     * warehouse records, and the detail load is what mirrors MM picking and
     * packing progress back onto the SD order.
     */
    const openDetail = useCallback(
        async (tx: ExtPlatformTransaction) => {
            setDetailTx(tx)
            const full = await refreshDetail(tx.id)
            if (full && full.status !== tx.status) void loadTransactions()
        },
        [loadTransactions, refreshDetail],
    )

    useEffect(() => {
        const refreshSales = (transactionId?: string) => {
            const openId = detailTx?.id
            if (openId && (!transactionId || transactionId === openId)) {
                void refreshDetail(openId)
            }
            void loadTransactions()
            void loadSummary()
        }
        const refreshFromFulfillment = () => refreshSales()
        const refreshFromAccounting = (event: Event) => {
            const scoped = event as CustomEvent<{ transactionId?: string }>
            refreshSales(scoped.detail?.transactionId)
        }
        window.addEventListener('erp:fulfillment-changed', refreshFromFulfillment)
        window.addEventListener(
            EXT_PLATFORM_ACCOUNTING_CHANGED_EVENT,
            refreshFromAccounting,
        )
        return () => {
            window.removeEventListener(
                'erp:fulfillment-changed',
                refreshFromFulfillment,
            )
            window.removeEventListener(
                EXT_PLATFORM_ACCOUNTING_CHANGED_EVENT,
                refreshFromAccounting,
            )
        }
    }, [detailTx?.id, loadTransactions, loadSummary, refreshDetail])

    // ── Table columns ──

    const columns = useMemo<ColumnDef<ExtPlatformTransaction>[]>(
        () => [
            {
                header: 'Transaction',
                accessorKey: 'transactionNumber',
                size: 200,
                minSize: 180,
                enableSorting: false,
                cell: ({ row }) => (
                    <button
                        type="button"
                        className="min-w-0 text-left"
                        onClick={() => void openDetail(row.original)}
                    >
                        <SdDocCell
                            primary={row.original.transactionNumber}
                            secondary={dayjs(
                                row.original.transactionDate,
                            ).format('MMM D, YYYY')}
                        />
                    </button>
                ),
            },
            {
                header: 'Source',
                accessorKey: 'salesSource',
                size: 170,
                minSize: 150,
                enableSorting: false,
                cell: ({ row }) => (
                    <SourceBadge source={row.original.salesSource} />
                ),
            },
            {
                header: 'Reference',
                accessorKey: 'externalOrderRef',
                size: 190,
                minSize: 160,
                enableSorting: false,
                cell: ({ row }) => (
                    <ExtPlatformRefCell value={row.original.externalOrderRef} />
                ),
            },
            {
                header: 'Company',
                accessorKey: 'company.name',
                size: 230,
                minSize: 200,
                enableSorting: false,
                cell: ({ row }) => (
                    <ExtPlatformCompanyCell
                        name={row.original.company?.name}
                        code={row.original.company?.code}
                    />
                ),
            },
            {
                header: 'Customer',
                accessorKey: 'customerName',
                size: 210,
                minSize: 180,
                enableSorting: false,
                cell: ({ row }) => (
                    <RcvPartyCell
                        kind="user"
                        name={
                            row.original.customer?.companyName ||
                            row.original.customerName
                        }
                        subtitle={
                            row.original.customer?.customerNumber ?? undefined
                        }
                    />
                ),
            },
            {
                header: 'Items',
                accessorKey: 'lines',
                size: 110,
                minSize: 96,
                enableSorting: false,
                cell: ({ row }) => (
                    <ExtPlatformLinesCell
                        count={row.original.lines?.length ?? 0}
                    />
                ),
            },
            {
                header: 'Barcode',
                id: 'lineBarcodes',
                size: 170,
                minSize: 150,
                enableSorting: false,
                cell: ({ row }) => (
                    <ExtPlatformTrackingCell
                        variant="barcode"
                        values={uniqueLineValues(row.original.lines, 'barcode')}
                    />
                ),
            },
            {
                header: 'Batch #',
                id: 'lineBatches',
                size: 160,
                minSize: 140,
                enableSorting: false,
                cell: ({ row }) => (
                    <ExtPlatformTrackingCell
                        variant="batch"
                        values={uniqueLineValues(
                            row.original.lines,
                            'batchNumber',
                        )}
                    />
                ),
            },
            {
                header: 'Lot #',
                id: 'lineLots',
                size: 150,
                minSize: 130,
                enableSorting: false,
                cell: ({ row }) => (
                    <ExtPlatformTrackingCell
                        variant="lot"
                        values={uniqueLineValues(
                            row.original.lines,
                            'lotNumber',
                        )}
                    />
                ),
            },
            {
                header: 'Expiry',
                id: 'lineExpiry',
                size: 130,
                minSize: 112,
                enableSorting: false,
                cell: ({ row }) => (
                    <ExtPlatformTrackingCell
                        variant="batch"
                        values={uniqueLineValues(
                            row.original.lines,
                            'expiryDate',
                        ).map((v) => (v ? dayjs(v).format('YYYY-MM-DD') : ''))}
                    />
                ),
            },
            {
                header: 'Total',
                accessorKey: 'grandTotal',
                size: 150,
                minSize: 136,
                enableSorting: false,
                cell: ({ row }) => (
                    <ExtPlatformTotalCell
                        total={Number(row.original.grandTotal)}
                        tax={Number(row.original.taxTotal)}
                        saleTaxPolicy={row.original.salesSource?.saleTaxPolicy}
                        lines={row.original.lines}
                    />
                ),
            },
            {
                header: 'Status',
                accessorKey: 'status',
                size: 130,
                minSize: 116,
                enableSorting: false,
                cell: ({ row }) => (
                    <ExtPlatformStatusCell status={row.original.status} />
                ),
            },
            {
                header: 'Financial status',
                id: 'financialStatuses',
                size: 190,
                minSize: 170,
                enableSorting: false,
                cell: ({ row }) => {
                    const tx = row.original
                    const accounting = tx.accountingPostingStatus ?? tx.accountingStatus ?? 'NOT_POSTED'
                    const settlement = tx.financialSettlementStatus ?? (tx.settlementStatus === 'PARTIAL' ? 'PARTIALLY_SETTLED' : tx.settlementStatus ?? 'PENDING')
                    const canRecordPayout = settlement === 'PENDING' && ['SHIPPED', 'DELIVERED', 'COMPLETED', 'APPROVED'].includes(tx.status)
                    return <div className="space-y-1 text-[11px]"><div><span className="text-gray-500">Accounting </span><span className="font-medium">{accounting.replaceAll('_', ' ')}</span></div><div><span className="text-gray-500">Settlement </span><span className="font-medium">{settlement.replaceAll('_', ' ')}</span></div>{canRecordPayout ? <div className="pt-0.5"><p className="text-gray-500">Awaiting actual marketplace payout.</p><Button size="xs" variant="plain" className="!h-6 !px-0 !text-blue-600" onClick={() => void openDetail(tx)}>Open transaction</Button></div> : null}</div>
                },
            },
            {
                header: '',
                id: 'actions',
                size: 148,
                minSize: 132,
                enableSorting: false,
                cell: ({ row }) => (
                    <div className="flex shrink-0 justify-end gap-0.5">
                        <Button
                            size="xs"
                            variant="plain"
                            title="View"
                            icon={<HiOutlineEye />}
                            onClick={() => void openDetail(row.original)}
                        />
                        {row.original.status === 'DRAFT' && (
                            <>
                                <Button
                                    size="xs"
                                    variant="plain"
                                    title="Edit draft"
                                    icon={<HiOutlinePencil />}
                                    onClick={() =>
                                        setEntry({
                                            mode: 'edit',
                                            tx: row.original,
                                        })
                                    }
                                />
                                <Button
                                    size="xs"
                                    variant="plain"
                                    title="Confirm"
                                    icon={<HiOutlineClipboardCheck />}
                                    onClick={() => handleConfirm(row.original)}
                                />
                                <Button
                                    size="xs"
                                    variant="plain"
                                    className="text-red-500"
                                    icon={<HiOutlineTrash />}
                                    onClick={() => setDeleteTx(row.original)}
                                />
                            </>
                        )}
                        {canUpdate &&
                            row.original.status !== 'DRAFT' &&
                            row.original.status !== 'CANCELLED' &&
                            row.original.settlementStatus !== 'SETTLED' && (
                                <Button
                                    size="xs"
                                    variant="plain"
                                    title="Void"
                                    className="text-red-500"
                                    icon={<HiOutlineBan />}
                                    onClick={() => setVoidTx(row.original)}
                                />
                            )}
                    </div>
                ),
            },
        ],
        // Row actions reload with the current filters.
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [loadTransactions, loadSummary, canUpdate, openDetail],
    )

    const transactionsMobile = useMemo(
        () => ({
            title: (tx: ExtPlatformTransaction) => tx.transactionNumber,
            subtitle: (tx: ExtPlatformTransaction) =>
                [
                    tx.salesSource?.name,
                    dayjs(tx.transactionDate).format('MMM D, YYYY'),
                ]
                    .filter(Boolean)
                    .join(' · '),
            status: (tx: ExtPlatformTransaction) => {
                const meta = EXT_PLATFORM_STATUS[tx.status]
                return {
                    text: meta?.label ?? tx.status,
                    tone: meta?.tone ?? ('default' as const),
                }
            },
            onPress: (tx: ExtPlatformTransaction) => void openDetail(tx),
            fields: [
                {
                    label: 'Total',
                    value: (tx: ExtPlatformTransaction) =>
                        formatMoney(tx.grandTotal),
                },
                {
                    label: 'Items',
                    value: (tx: ExtPlatformTransaction) =>
                        tx.lines?.length ?? 0,
                },
                {
                    label: 'Reference',
                    value: (tx: ExtPlatformTransaction) =>
                        tx.externalOrderRef || '—',
                },
                {
                    label: 'Customer',
                    value: (tx: ExtPlatformTransaction) =>
                        tx.customer?.companyName || tx.customerName || '—',
                },
                {
                    label: 'Barcode',
                    value: (tx: ExtPlatformTransaction) =>
                        uniqueLineValues(tx.lines, 'barcode').join(', ') || '—',
                },
                {
                    label: 'Batch #',
                    value: (tx: ExtPlatformTransaction) =>
                        uniqueLineValues(tx.lines, 'batchNumber').join(', ') ||
                        '—',
                },
                {
                    label: 'Lot #',
                    value: (tx: ExtPlatformTransaction) =>
                        uniqueLineValues(tx.lines, 'lotNumber').join(', ') ||
                        '—',
                },
            ],
        }),
        [openDetail],
    )

    // ── Actions ──

    const handleConfirm = async (tx: ExtPlatformTransaction) => {
        try {
            await confirmExtPlatformOrder(tx.id)
            toast.push(
                <Notification type="success" title="Confirmed">
                    {tx.transactionNumber} confirmed and inventory reserved.
                </Notification>,
            )
            loadTransactions()
        } catch (err) {
            const msg = err instanceof Error ? err.message : 'Unknown error'
            toast.push(
                <Notification type="danger" title="Error">
                    {msg}
                </Notification>,
            )
        }
    }

    // Errors propagate to POSVoidDialog, which shows them next to the reason.
    const handleVoid = async (reason: string) => {
        if (!voidTx) return
        setVoiding(true)
        try {
            await voidExtPlatformTransaction(voidTx.id, reason)
            toast.push(
                <Notification type="success" title="Voided">
                    {voidTx.transactionNumber} voided
                    {voidTx.status === 'APPROVED' && voidTx.isCompanyInventory
                        ? ' — stock returned to MM.'
                        : '.'}
                </Notification>,
            )
            setVoidTx(null)
            loadTransactions()
            loadSummary()
        } finally {
            setVoiding(false)
        }
    }

    const handleDelete = async () => {
        if (!deleteTx) return
        try {
            await deleteExtPlatformTransaction(deleteTx.id)
            toast.push(
                <Notification type="success" title="Deleted">
                    {deleteTx.transactionNumber} deleted.
                </Notification>,
            )
            setDeleteTx(null)
            loadTransactions()
            loadSummary()
        } catch (err) {
            const msg = err instanceof Error ? err.message : 'Unknown error'
            toast.push(
                <Notification type="danger" title="Error">
                    {msg}
                </Notification>,
            )
        }
    }

    const handleSaved = (tx: ExtPlatformTransaction) => {
        const edited = entry?.mode === 'edit'
        toast.push(
            <Notification type="success" title={edited ? 'Saved' : 'Created'}>
                {tx.transactionNumber} {edited ? 'updated' : 'saved as draft'}.
            </Notification>,
        )
        setEntry(null)
        loadTransactions()
        loadSummary()
    }

    return (
        <PageContainer>
            <PageHeader
                title="External Platform Sales"
                breadcrumbs={sdParentBreadcrumbs(ROUTE_PATH)}
            />

            {/* ── Summary cards ── */}
            {summary && (
                <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-6 gap-4 mb-6">
                    <AdaptiveCard className={rcvMobileCardEnterClass(0)}>
                        <div className="text-gray-500 text-xs mb-1">
                            Transactions
                        </div>
                        <div className="text-xl font-bold">
                            {summary.totalTransactions}
                        </div>
                    </AdaptiveCard>
                    <AdaptiveCard className={rcvMobileCardEnterClass(1)}>
                        <div className="text-gray-500 text-xs mb-1">
                            Total Sales
                        </div>
                        <div className="text-xl font-bold">
                            {formatMoney(summary.totalSales)}
                        </div>
                    </AdaptiveCard>
                    <AdaptiveCard className={rcvMobileCardEnterClass(2)}>
                        <div className="text-gray-500 text-xs mb-1">
                            VAT / Tax
                        </div>
                        <div className="text-xl font-bold">
                            {formatMoney(summary.totalTax)}
                        </div>
                    </AdaptiveCard>
                    <AdaptiveCard className={rcvMobileCardEnterClass(3)}>
                        <div className="text-gray-500 text-xs mb-1">
                            Discounts
                        </div>
                        <div className="text-xl font-bold">
                            {formatMoney(summary.totalDiscount)}
                        </div>
                    </AdaptiveCard>
                    <AdaptiveCard className={rcvMobileCardEnterClass(4)}>
                        <div className="text-gray-500 text-xs mb-1">
                            Platform Fees
                        </div>
                        <div className="text-xl font-bold">
                            {formatMoney(summary.totalPlatformFees)}
                        </div>
                    </AdaptiveCard>
                    <AdaptiveCard className={rcvMobileCardEnterClass(5)}>
                        <div className="text-gray-500 text-xs mb-1">
                            Net Settlement
                        </div>
                        <div className="text-xl font-bold text-green-600">
                            {formatMoney(summary.netSettlement)}
                        </div>
                    </AdaptiveCard>
                </div>
            )}

            {/* ── Filters + Actions bar ── */}
            <div className="flex flex-wrap gap-3 items-center mb-4">
                <div className="flex-1 min-w-[200px] max-w-sm">
                    <Input
                        size="sm"
                        placeholder="Search transactions…"
                        prefix={<HiOutlineSearch className="text-lg" />}
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                    />
                </div>
                <Select
                    size="sm"
                    className="min-w-[160px]"
                    options={sourceOptions}
                    value={sourceOptions.find((o) => o.value === filterSource)}
                    onChange={(opt) => setFilterSource(opt?.value ?? '')}
                />
                <Select
                    size="sm"
                    className="min-w-[160px]"
                    options={[
                        { value: '', label: 'All Companies' },
                        ...companies,
                    ]}
                    value={[
                        { value: '', label: 'All Companies' },
                        ...companies,
                    ].find((o) => o.value === filterCompany)}
                    onChange={(opt) => setFilterCompany(opt?.value ?? '')}
                />
                <Select
                    size="sm"
                    className="min-w-[160px]"
                    options={[
                        { value: '', label: 'All Statuses' },
                        { value: 'DRAFT', label: 'Draft' },
                        { value: 'CONFIRMED', label: 'Confirmed' },
                        { value: 'PICKING', label: 'Picking' },
                        { value: 'PICKED', label: 'Picked' },
                        { value: 'PACKING', label: 'Packing' },
                        { value: 'PACKED', label: 'Packed' },
                        { value: 'SHIPPED', label: 'Shipped' },
                        { value: 'DELIVERED', label: 'Delivered' },
                        { value: 'COMPLETED', label: 'Completed' },
                        { value: 'CANCELLED', label: 'Cancelled' },
                    ]}
                    value={[
                        { value: '', label: 'All Statuses' },
                        { value: 'DRAFT', label: 'Draft' },
                        { value: 'CONFIRMED', label: 'Confirmed' },
                        { value: 'PICKING', label: 'Picking' },
                        { value: 'PICKED', label: 'Picked' },
                        { value: 'PACKING', label: 'Packing' },
                        { value: 'PACKED', label: 'Packed' },
                        { value: 'SHIPPED', label: 'Shipped' },
                        { value: 'DELIVERED', label: 'Delivered' },
                        { value: 'COMPLETED', label: 'Completed' },
                        { value: 'CANCELLED', label: 'Cancelled' },
                    ].find((o) => o.value === filterStatus)}
                    onChange={(opt) => setFilterStatus(opt?.value ?? '')}
                />
                <Button
                    size="sm"
                    variant="plain"
                    icon={<HiOutlineRefresh />}
                    onClick={() => {
                        loadTransactions()
                        loadSummary()
                    }}
                />
                <div className="ml-auto flex flex-wrap gap-2">
                    {canUpdate ? (
                        <Button
                            size="sm"
                            variant="default"
                            icon={<HiOutlineCog />}
                            onClick={() => setSourcesOpen(true)}
                        >
                            Platform pricing &amp; fees
                        </Button>
                    ) : null}
                    <Button
                        size="sm"
                        variant="solid"
                        icon={<HiOutlineDocumentAdd />}
                        onClick={() => setEntry({ mode: 'create' })}
                    >
                        Add External Platform Transaction
                    </Button>
                </div>
            </div>

            {/* ── Transactions table ── */}
            <Card bodyClass="p-0">
                <div className="p-3 sm:p-4">
                    <ExtPlatformResponsiveTable<ExtPlatformTransaction>
                        columns={columns}
                        data={transactions}
                        compact
                        loading={loading}
                        hidePagination
                        tableMinWidthClass="min-w-0"
                        overflow={false}
                        getRowId={(row) => row.id}
                        skeletonAvatarColumns={[]}
                        pagingData={{
                            total,
                            pageIndex: 0,
                            pageSize: 200,
                        }}
                        mobile={transactionsMobile}
                        noData={transactions.length === 0}
                        customNoDataIcon={
                            <div className="flex w-full flex-col items-center gap-3 py-10 text-center">
                                <span className="flex h-14 w-14 items-center justify-center rounded-full bg-primary-subtle text-primary-deep">
                                    <HiOutlineDocumentAdd className="text-2xl" />
                                </span>
                                <p className="text-base font-semibold heading-text">
                                    No transactions found
                                </p>
                                <p className="max-w-md text-sm text-gray-500">
                                    Adjust the filters or record a sale made on
                                    Shopee, Lazada, TikTok Shop or another
                                    channel.
                                </p>
                            </div>
                        }
                    />
                </div>
            </Card>

            <ExtPlatformTransactionDialog
                isOpen={entry !== null}
                editing={entry?.mode === 'edit' ? entry.tx : null}
                sources={sources}
                companies={companies}
                onClose={() => setEntry(null)}
                onSaved={handleSaved}
            />

            {/* ── Detail dialog ── */}
            <ExtPlatformTransactionDetailDialog
                transaction={detailTx}
                canUpdate={canUpdate}
                onClose={() => setDetailTx(null)}
                onUpdated={(updated) => {
                    setDetailTx(updated)
                    loadTransactions()
                    loadSummary()
                }}
                onEdit={(tx) => {
                    setDetailTx(null)
                    setEntry({ mode: 'edit', tx })
                }}
                onDelete={(tx) => {
                    setDetailTx(null)
                    setDeleteTx(tx)
                }}
                onVoid={
                    canUpdate
                        ? (tx) => {
                              setDetailTx(null)
                              setVoidTx(tx)
                          }
                        : undefined
                }
            />

            {/* ── Void (reason required) ── */}
            <POSVoidDialog
                isOpen={!!voidTx}
                documentLabel="Sale"
                receiptNumber={voidTx?.transactionNumber}
                amount={voidTx ? Number(voidTx.grandTotal) : undefined}
                consequence={
                    ['SHIPPED', 'DELIVERED', 'COMPLETED', 'APPROVED'].includes(
                        voidTx?.status ?? '',
                    ) && voidTx?.isCompanyInventory
                        ? 'is voided: the MM goods issue is reversed and the stock returns to inventory.'
                        : 'is voided and any reserved stock is released.'
                }
                reasons={VOID_REASONS}
                saving={voiding}
                onVoid={handleVoid}
                onClose={() => setVoidTx(null)}
                formatPrice={formatMoney}
            />

            <ExtPlatformSalesSourcesDialog
                isOpen={sourcesOpen}
                onClose={() => setSourcesOpen(false)}
                onSaved={setSources}
            />

            {/* ── Delete confirm ── */}
            <ConfirmDialog
                isOpen={!!deleteTx}
                type="danger"
                title="Delete Transaction"
                onClose={() => setDeleteTx(null)}
                onConfirm={handleDelete}
            >
                <p className="text-sm">
                    Delete draft transaction{' '}
                    <strong>{deleteTx?.transactionNumber}</strong>? This cannot
                    be undone.
                </p>
            </ConfirmDialog>
        </PageContainer>
    )
}
