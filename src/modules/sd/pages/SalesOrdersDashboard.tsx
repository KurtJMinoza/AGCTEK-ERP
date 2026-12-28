'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import {
    HiOutlineCheck,
    HiOutlineEye,
    HiOutlineRefresh,
    HiOutlineSearch,
    HiOutlineX,
} from 'react-icons/hi'
import PageContainer from '@/components/shared/PageContainer'
import PageHeader from '@/components/shared/PageHeader'
import Breadcrumb from '@/components/shared/Breadcrumb'
import ErpBackLink from '@/components/erp/ErpBackLink'
import { buildErpBreadcrumbs } from '@/utils/erp-navigation'
import { type ColumnDef } from '@/components/shared/DataTable'
import SdDataTable from '../components/SdDataTable'
import { SdDocCell, SdMoneyCell } from '../components/SdDataTableCells'
import StatusBadge from '@/components/shared/StatusBadge'
import ConfirmDialog from '@/components/shared/ConfirmDialog'
import Card from '@/components/ui/Card'
import Button from '@/components/ui/Button'
import SalesOrderDetailDialog from '../components/SalesOrderDetailDialog'
import {
    formatOrderDateTime,
    formatOrderPrice,
    SalesOrderChannelBadge,
    SalesOrderStatusBadge,
} from '../components/salesOrderPresentation'
import Input from '@/components/ui/Input'
import Select from '@/components/ui/Select'
import Tabs from '@/components/ui/Tabs'
import Alert from '@/components/ui/Alert'
import Notification from '@/components/ui/Notification'
import toast from '@/components/ui/toast'
import {
    paymentMethodLabel,
    markOrderPaymentPaid,
    startSalesOrderFulfillment,
    summarizeSalesOrders,
    type RetailStatusTarget,
    type SalesOrderChannel,
    type SalesOrderDateRange,
    type SalesOrderRecord,
} from '../services/salesOrderDashboardService'
import {
    formatSalesDueDate,
    isDueDatePassed,
} from '../services/salesAnalyticsService'
import { useSalesOrdersStore } from '../store/useSalesOrdersStore'
import { useSalesBranches } from '../hooks/useSalesBranches'
import { orgService } from '@/modules/mm/material-master/services/referenceService'
import useResourceAccess from '@/utils/hooks/useResourceAccess'

const { TabList, TabNav } = Tabs

type ChannelFilter = 'all' | SalesOrderChannel

const ROUTE_PATH = '/modules/sd/sales-orders'
const REFRESH_INTERVAL_MS = 30_000
const SEARCH_DEBOUNCE_MS = 350

type DateRangeOption = { value: SalesOrderDateRange; label: string }

const DATE_RANGE_OPTIONS: DateRangeOption[] = [
    { value: 'all', label: 'All time' },
    { value: 'today', label: 'Today' },
    { value: 'last7days', label: 'Last 7 days' },
    { value: 'last30days', label: 'Last 30 days' },
]

type BranchFilterOption = { value: string; label: string }

type CompanyFilterOption = { value: string; label: string }

const notify = (type: 'success' | 'danger', title: string, message: string) =>
    toast.push(
        <Notification type={type} title={title} closable>
            {message}
        </Notification>,
        { placement: 'top-end' },
    )

/** Admin-only payment collection follows commercial state, not UI visibility. */
const canRecordPayment = (order: SalesOrderRecord) => {
    if (order.channel !== 'E-commerce' || !order.payment) return false
    if (['Completed', 'Cancelled'].includes(order.status)) return false
    if (
        ['Paid', 'Failed', 'Cancelled', 'Refunded'].includes(
            order.payment.status ?? '',
        )
    ) {
        return false
    }
    // A delivery-stage collection is specifically for unpaid COD orders.
    return order.status !== 'Delivered' || order.payment.method === 'COD'
}

const SummaryStat = ({
    label,
    value,
    className,
}: {
    label: string
    value: string | number
    className?: string
}) => (
    <Card className={className}>
        <div className="text-sm text-gray-500">{label}</div>
        <div className="mt-1 break-words text-xl font-bold sm:text-2xl">
            {value}
        </div>
    </Card>
)

const SalesOrdersDashboard = () => {
    const router = useRouter()
    const orders = useSalesOrdersStore((s) => s.orders)
    const loading = useSalesOrdersStore((s) => s.loading)
    const error = useSalesOrdersStore((s) => s.error)
    const lastFetchedAt = useSalesOrdersStore((s) => s.lastFetchedAt)
    const fetchOrders = useSalesOrdersStore((s) => s.fetchOrders)

    const filters = useSalesOrdersStore((s) => s.filters)
    const setFilters = useSalesOrdersStore((s) => s.setFilters)
    const updatingId = useSalesOrdersStore((s) => s.updatingId)
    const updateOrderStatus = useSalesOrdersStore((s) => s.updateOrderStatus)
    const confirmOrder = useSalesOrdersStore((s) => s.confirmOrder)
    const { canUpdate } = useResourceAccess('sd.sales-orders')

    /** Branch filter + labels come from the MM Organization Branch master. */
    const { branches } = useSalesBranches()
    const branchFilterOptions = useMemo<BranchFilterOption[]>(
        () => [
            { value: 'all', label: 'All branches' },
            ...branches.map((branch) => ({
                value: branch.id,
                label: branch.label,
            })),
        ],
        [branches],
    )
    const branchNameOf = useCallback(
        (branchId: string | null | undefined) =>
            branchId
                ? (branches.find((branch) => branch.id === branchId)?.label ??
                  branchId)
                : '—',
        [branches],
    )

    /** Organization / MM companies for the company scope filter. */
    const [companyOptions, setCompanyOptions] = useState<CompanyFilterOption[]>(
        [],
    )
    useEffect(() => {
        let alive = true
        orgService
            .companies()
            .then((rows: { id: string; name: string }[]) => {
                if (!alive) return
                setCompanyOptions(
                    rows.map((company) => ({
                        value: company.id,
                        label: company.name,
                    })),
                )
            })
            .catch(() => undefined)
        return () => {
            alive = false
        }
    }, [])
    const companyFilterOptions = useMemo<CompanyFilterOption[]>(
        () => [{ value: 'all', label: 'All companies' }, ...companyOptions],
        [companyOptions],
    )

    const breadcrumbItems = useMemo(() => buildErpBreadcrumbs(ROUTE_PATH), [])
    const [channel, setChannel] = useState<ChannelFilter>('all')
    const [page, setPage] = useState(1)
    const [pageSize, setPageSize] = useState(10)
    const [selectedSnapshot, setSelectedSnapshot] =
        useState<SalesOrderRecord | null>(null)
    const [searchInput, setSearchInput] = useState(filters.search)
    const [confirmCancelOpen, setConfirmCancelOpen] = useState(false)

    // Deep link from other SD pages (e.g. Billing → "Open sales order").
    const linkedSearch = useSearchParams()?.get('search') ?? null
    useEffect(() => {
        if (linkedSearch) setSearchInput(linkedSearch)
    }, [linkedSearch])

    const selected = selectedSnapshot
        ? (orders.find((order) => order.id === selectedSnapshot.id) ??
          selectedSnapshot)
        : null
    const setSelected = setSelectedSnapshot

    useEffect(() => {
        if (searchInput.trim() === filters.search.trim()) return
        const timer = window.setTimeout(
            () => void setFilters({ search: searchInput }),
            SEARCH_DEBOUNCE_MS,
        )
        return () => window.clearTimeout(timer)
    }, [searchInput, filters.search, setFilters])

    const changeStatus = async (status: RetailStatusTarget) => {
        if (!selected) return
        try {
            const updated = await updateOrderStatus(selected.id, status)
            setSelectedSnapshot(updated)
            notify(
                'success',
                'Status updated',
                `${updated.orderId} is now ${updated.status}.`,
            )
        } catch (error) {
            notify(
                'danger',
                'Status not updated',
                error instanceof Error ? error.message : 'Please try again.',
            )
        }
    }

    /** Approve a Draft order through the canonical SD to MM confirmation pipeline. */
    const approveOrder = useCallback(
        async (order: SalesOrderRecord) => {
            try {
                const updated = await confirmOrder(order.id)
                setSelectedSnapshot((current) =>
                    current?.id === updated.id ? updated : current,
                )
                notify(
                    'success',
                    'Order approved',
                    `${updated.orderId} is now ${updated.status}.`,
                )
            } catch (error) {
                notify(
                    'danger',
                    'Order not approved',
                    error instanceof Error
                        ? error.message
                        : 'Please try again.',
                )
            }
        },
        [confirmOrder],
    )

    const [paymentUpdatingId, setPaymentUpdatingId] = useState<string | null>(
        null,
    )
    const [fulfillmentStartingId, setFulfillmentStartingId] = useState<
        string | null
    >(null)

    /** Admin: verify a bank transfer / collect COD — then picking may start. */
    const markPaid = async (order: SalesOrderRecord) => {
        setPaymentUpdatingId(order.id)
        try {
            const updated = await markOrderPaymentPaid(order.id)
            setSelectedSnapshot(updated)
            await fetchOrders({ force: true })
            notify(
                'success',
                'Payment recorded',
                `${updated.orderId} is now Paid — the warehouse pipeline can proceed.`,
            )
        } catch (error) {
            notify(
                'danger',
                'Payment not updated',
                error instanceof Error ? error.message : 'Please try again.',
            )
        } finally {
            setPaymentUpdatingId(null)
        }
    }

    const goToPicking = async (order: SalesOrderRecord) => {
        setFulfillmentStartingId(order.id)
        try {
            const result = await startSalesOrderFulfillment(order.id)
            notify(
                'success',
                result.created ? 'Fulfillment started' : 'Picking task ready',
                `${order.orderId} is linked to ${result.pickingTask.taskNumber}.`,
            )
            router.push(
                `/modules/mm/warehouse-management/picking?search=${encodeURIComponent(order.orderId)}`,
            )
        } catch (error) {
            notify(
                'danger',
                'Fulfillment could not start',
                error instanceof Error ? error.message : 'Please try again.',
            )
        } finally {
            setFulfillmentStartingId(null)
        }
    }

    const hasActiveFilters =
        filters.search.trim() !== '' ||
        filters.dateRange !== 'all' ||
        filters.branchId !== 'all' ||
        filters.companyId !== 'all'

    useEffect(() => {
        void fetchOrders({ force: true })
        const timer = window.setInterval(() => {
            if (document.visibilityState === 'visible') {
                void fetchOrders({ force: true })
            }
        }, REFRESH_INTERVAL_MS)
        return () => window.clearInterval(timer)
    }, [fetchOrders])

    useEffect(() => {
        if (lastFetchedAt === null) void fetchOrders()
    }, [lastFetchedAt, fetchOrders])

    const summary = useMemo(() => summarizeSalesOrders(orders), [orders])
    const visibleOrders = useMemo(
        () =>
            channel === 'all'
                ? orders
                : orders.filter((order) => order.channel === channel),
        [orders, channel],
    )
    const pagedOrders = useMemo(() => {
        const start = (page - 1) * pageSize
        return visibleOrders.slice(start, start + pageSize)
    }, [visibleOrders, page, pageSize])

    useEffect(() => {
        setPage(1)
    }, [
        channel,
        filters.search,
        filters.dateRange,
        filters.branchId,
        filters.companyId,
    ])

    const columns = useMemo<ColumnDef<SalesOrderRecord>[]>(
        () => [
            {
                header: 'Order',
                id: 'orderId',
                size: 168,
                minSize: 140,
                cell: ({ row }) => (
                    <SdDocCell
                        primary={row.original.orderId}
                        secondary={formatOrderDateTime(row.original.createdAt)}
                    />
                ),
            },
            {
                header: 'Channel',
                id: 'channel',
                size: 152,
                minSize: 132,
                meta: { className: 'hidden sm:table-cell' },
                cell: ({ row }) => (
                    <SalesOrderChannelBadge channel={row.original.channel} />
                ),
            },
            {
                header: 'Company',
                id: 'company',
                size: 120,
                meta: { className: 'hidden lg:table-cell' },
                cell: ({ row }) => (
                    <span className="truncate whitespace-nowrap text-sm">
                        {row.original.company?.name ?? '—'}
                    </span>
                ),
            },
            {
                header: 'Branch',
                id: 'branch',
                size: 120,
                meta: { className: 'hidden xl:table-cell' },
                cell: ({ row }) => (
                    <span className="truncate whitespace-nowrap text-sm">
                        {branchNameOf(row.original.branchId)}
                    </span>
                ),
            },
            {
                header: 'Customer',
                id: 'customer',
                size: 160,
                minSize: 120,
                cell: ({ row }) => {
                    const { channel: orderChannel, customer } = row.original
                    const name =
                        (customer.name.trim() || '') === ''
                            ? orderChannel === 'POS'
                                ? 'Walk-in Customer'
                                : '—'
                            : customer.name
                    return (
                        <div className="min-w-[10rem]">
                            <div className="font-semibold">{name}</div>
                            <div className="text-xs text-gray-500">
                                {customer.email ?? '—'}
                            </div>
                        </div>
                    )
                },
            },
            {
                header: 'Total',
                id: 'totalAmount',
                size: 110,
                meta: { className: 'hidden md:table-cell' },
                cell: ({ row }) => (
                    <SdMoneyCell amount={row.original.totalAmount} emphasize />
                ),
            },
            {
                header: 'Status',
                id: 'orderStatus',
                size: 144,
                minSize: 124,
                cell: ({ row }) => <SalesOrderStatusBadge status={row.original.status} />,
            },
            {
                header: 'Payment',
                id: 'paymentMethod',
                size: 120,
                meta: { className: 'hidden lg:table-cell' },
                cell: ({ row }) => {
                    const payment = row.original.payment
                    if (!payment)
                        return <span className="text-gray-400">—</span>
                    const tenders = row.original.tenders ?? []
                    // A charge (pay later) sale stays "Charge" however its later
                    // collections were paid.
                    const methodLabel =
                        payment.method === 'CHARGE'
                            ? paymentMethodLabel('CHARGE')
                            : tenders.length > 1
                            ? tenders
                                  .map((t) => paymentMethodLabel(t.method))
                                  .join(' + ')
                            : paymentMethodLabel(payment.method)
                    return (
                        <div className="max-w-[14rem] truncate whitespace-nowrap">
                            <span title={methodLabel}>{methodLabel}</span>
                            {payment.isDemo ? (
                                <span className="ml-1.5 rounded bg-gray-100 px-1 py-0.5 text-[10px] font-medium uppercase tracking-wide text-gray-400 dark:bg-gray-800">
                                    Demo
                                </span>
                            ) : null}
                        </div>
                    )
                },
            },
            {
                header: 'Paid',
                id: 'paymentStatus',
                size: 152,
                minSize: 132,
                meta: { className: 'hidden md:table-cell' },
                cell: ({ row }) => {
                    const payment = row.original.payment
                    if (!payment)
                        return <span className="text-gray-400">—</span>
                    const owed = Number(row.original.outstandingBalance ?? 0)
                    const overdue = owed > 0.005 && isDueDatePassed(row.original.dueDate)
                    return (
                        <div className="leading-tight">
                            <StatusBadge
                                className="whitespace-nowrap"
                                tone={
                                    payment.status === 'Paid'
                                        ? 'success'
                                        : payment.status === 'Failed'
                                          ? 'danger'
                                          : 'warning'
                                }
                            >
                                {payment.status ?? '—'}
                            </StatusBadge>
                            {owed > 0.005 ? (
                                <div
                                    className={
                                        overdue
                                            ? 'mt-0.5 whitespace-nowrap text-[10px] font-semibold text-red-600 dark:text-red-400'
                                            : 'mt-0.5 whitespace-nowrap text-[10px] text-gray-500'
                                    }
                                >
                                    {overdue ? 'Overdue · ' : 'Due '}
                                    {formatOrderPrice(owed)}
                                    {row.original.dueDate
                                        ? ` · ${formatSalesDueDate(row.original.dueDate)}`
                                        : ''}
                                </div>
                            ) : null}
                        </div>
                    )
                },
            },
            {
                header: '',
                id: 'actions',
                cell: ({ row }) => (
                    <div className="flex items-center gap-2 whitespace-nowrap">
                        <Button
                            size="xs"
                            variant="default"
                            icon={<HiOutlineEye />}
                            onClick={() => setSelected(row.original)}
                        >
                            View Details
                        </Button>
                        {row.original.status === 'Draft' && canUpdate ? (
                            <Button
                                size="xs"
                                variant="solid"
                                customColorClass={() =>
                                    'bg-emerald-600 hover:bg-emerald-700 text-white'
                                }
                                icon={<HiOutlineCheck />}
                                loading={updatingId === row.original.id}
                                disabled={updatingId !== null}
                                onClick={() => void approveOrder(row.original)}
                            >
                                Approve Order
                            </Button>
                        ) : null}
                    </div>
                ),
            },
        ],
        [approveOrder, branchNameOf, canUpdate, setSelected, updatingId],
    )

    return (
        <PageContainer>
            <ErpBackLink items={breadcrumbItems} />
            <Breadcrumb items={breadcrumbItems} className="mb-4" />
            <PageHeader
                title="Sales Orders & Billing - Mission Control"
                description="POS fast-track sales and e-commerce standard orders for the retail division."
                actions={
                    <Button
                        size="sm"
                        icon={<HiOutlineRefresh />}
                        loading={loading}
                        onClick={() => void fetchOrders({ force: true })}
                    >
                        Refresh
                    </Button>
                }
            />

            {error ? (
                <Alert showIcon type="danger" className="mb-4">
                    {error}
                </Alert>
            ) : null}

            <Tabs
                value={channel}
                onChange={(value) => {
                    setPage(1)
                    setChannel(value as ChannelFilter)
                }}
            >
                <TabList>
                    <TabNav value="all" className="shrink-0 whitespace-nowrap">
                        All Orders ({summary.orderCount})
                    </TabNav>
                    <TabNav value="POS" className="shrink-0 whitespace-nowrap">
                        POS
                        <span className="hidden sm:inline">
                            &nbsp;Fast-Track
                        </span>
                        &nbsp;({summary.posCount})
                    </TabNav>
                    <TabNav
                        value="E-commerce"
                        className="shrink-0 whitespace-nowrap"
                    >
                        E-commerce
                        <span className="hidden sm:inline">&nbsp;Standard</span>
                        &nbsp;({summary.ecommerceCount})
                    </TabNav>
                </TabList>
            </Tabs>

            <div className="mt-4 flex flex-col gap-3 md:flex-row md:items-center">
                <Input
                    className="md:max-w-md"
                    prefix={<HiOutlineSearch className="text-lg" />}
                    placeholder="Search order ID, customer name or email..."
                    value={searchInput}
                    onChange={(e) => setSearchInput(e.target.value)}
                />
                <div className="md:w-48">
                    <Select<DateRangeOption>
                        isSearchable={false}
                        options={DATE_RANGE_OPTIONS}
                        value={DATE_RANGE_OPTIONS.find(
                            (option) => option.value === filters.dateRange,
                        )}
                        onChange={(option) =>
                            void setFilters({
                                dateRange: option?.value ?? 'all',
                            })
                        }
                    />
                </div>
                <div className="md:w-56">
                    <Select<BranchFilterOption>
                        isSearchable={false}
                        options={branchFilterOptions}
                        value={branchFilterOptions.find(
                            (option) => option.value === filters.branchId,
                        )}
                        onChange={(option) =>
                            void setFilters({
                                branchId: option?.value ?? 'all',
                            })
                        }
                    />
                </div>
                <div className="md:w-56">
                    <Select<CompanyFilterOption>
                        isSearchable={false}
                        options={companyFilterOptions}
                        value={companyFilterOptions.find(
                            (option) => option.value === filters.companyId,
                        )}
                        onChange={(option) =>
                            void setFilters({
                                companyId: option?.value ?? 'all',
                            })
                        }
                    />
                </div>
                {hasActiveFilters ? (
                    <Button
                        size="sm"
                        variant="plain"
                        className="self-start md:self-auto"
                        onClick={() => {
                            setSearchInput('')
                            void setFilters({
                                search: '',
                                dateRange: 'all',
                                branchId: 'all',
                                companyId: 'all',
                            })
                        }}
                    >
                        Clear filters
                    </Button>
                ) : null}
            </div>

            <div className="my-4 grid grid-cols-2 gap-4 sm:grid-cols-3">
                <SummaryStat label="Orders" value={summary.orderCount} />
                <SummaryStat
                    label="Pending Delivery"
                    value={summary.pendingDeliveryCount}
                />
                <SummaryStat
                    className="col-span-2 sm:col-span-1"
                    label="Gross Sales"
                    value={formatOrderPrice(summary.totalRevenue)}
                />
            </div>

            <Card>
                <SdDataTable
                    columns={columns}
                    data={pagedOrders}
                    loading={loading && orders.length === 0}
                    noData={!loading && visibleOrders.length === 0}
                    pagingData={{
                        total: visibleOrders.length,
                        pageIndex: page,
                        pageSize,
                    }}
                    onPaginationChange={setPage}
                    onSelectChange={(size) => {
                        setPageSize(size)
                        setPage(1)
                    }}
                />
            </Card>

            <SalesOrderDetailDialog
                order={selected}
                isOpen={selected !== null}
                branchName={
                    selected ? branchNameOf(selected.branchId) : '—'
                }
                onClose={() => setSelected(null)}
                footer={
                    selected ? (
                        <>
                            {canUpdate && selected.status === 'Draft' ? (
                                <Button
                                    size="sm"
                                    variant="solid"
                                    customColorClass={() =>
                                        'bg-emerald-600 hover:bg-emerald-700 text-white'
                                    }
                                    icon={<HiOutlineCheck />}
                                    loading={updatingId === selected.id}
                                    disabled={updatingId !== null}
                                    onClick={() => void approveOrder(selected)}
                                >
                                    Approve Order
                                </Button>
                            ) : null}
                            {canUpdate && canRecordPayment(selected) ? (
                                <Button
                                    size="sm"
                                    variant="solid"
                                    icon={<HiOutlineCheck />}
                                    loading={paymentUpdatingId === selected.id}
                                    onClick={() => void markPaid(selected)}
                                >
                                    {selected.payment?.status ===
                                    'Pending Verification'
                                        ? 'Verify & Mark Paid'
                                        : 'Mark Paid'}
                                </Button>
                            ) : null}
                            {canUpdate &&
                            selected.channel === 'E-commerce' &&
                            (selected.status === 'Pending Delivery' ||
                                selected.status === 'Delivered') ? (
                                <>
                                    {selected.status === 'Pending Delivery' ? (
                                        <>
                                            <span className="mr-auto hidden text-xs text-gray-500 lg:inline">
                                                Fulfillment via picking, pack,
                                                dispatch, and delivery.
                                            </span>
                                            <Button
                                                size="sm"
                                                loading={
                                                    fulfillmentStartingId ===
                                                    selected.id
                                                }
                                                disabled={
                                                    fulfillmentStartingId !==
                                                    null
                                                }
                                                onClick={() =>
                                                    void goToPicking(selected)
                                                }
                                            >
                                                Go to Picking
                                            </Button>
                                            {selected.customerCancel
                                                ?.canCancel ? (
                                                <Button
                                                    size="sm"
                                                    variant="solid"
                                                    customColorClass={() =>
                                                        'bg-red-500 hover:bg-red-600 text-white'
                                                    }
                                                    icon={<HiOutlineX />}
                                                    disabled={
                                                        updatingId ===
                                                        selected.id
                                                    }
                                                    onClick={() =>
                                                        setConfirmCancelOpen(
                                                            true,
                                                        )
                                                    }
                                                >
                                                    Cancel Order
                                                </Button>
                                            ) : null}
                                        </>
                                    ) : (
                                        <>
                                            <span className="mr-auto hidden text-xs text-gray-500 lg:inline">
                                                Mark completed after delivery
                                                evidence is accepted.
                                            </span>
                                            <Button
                                                size="sm"
                                                variant="solid"
                                                icon={<HiOutlineCheck />}
                                                loading={
                                                    updatingId === selected.id
                                                }
                                                onClick={() =>
                                                    void changeStatus(
                                                        'Completed',
                                                    )
                                                }
                                            >
                                                Mark Completed
                                            </Button>
                                        </>
                                    )}
                                </>
                            ) : null}
                            <Button
                                size="sm"
                                variant="solid"
                                onClick={() => setSelected(null)}
                            >
                                Close
                            </Button>
                        </>
                    ) : null
                }
            />

            <ConfirmDialog
                isOpen={confirmCancelOpen}
                type="danger"
                title="Cancel this order?"
                cancelText="Keep order"
                confirmText="Cancel Order"
                confirmButtonProps={{
                    customColorClass: () =>
                        'bg-red-500 hover:bg-red-600 text-white',
                }}
                onClose={() => setConfirmCancelOpen(false)}
                onRequestClose={() => setConfirmCancelOpen(false)}
                onCancel={() => setConfirmCancelOpen(false)}
                onConfirm={() => {
                    setConfirmCancelOpen(false)
                    void changeStatus('Cancelled')
                }}
            >
                <p>
                    {selected?.orderId} will be marked Cancelled. This cannot be
                    undone from the dashboard.
                </p>
            </ConfirmDialog>
        </PageContainer>
    )
}

export default SalesOrdersDashboard
