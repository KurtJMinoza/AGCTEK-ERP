'use client'

import { useMemo, useState } from 'react'
import Link from 'next/link'
import {
    HiOutlineDocumentText,
    HiOutlineEye,
    HiOutlineReply,
    HiOutlineSearch,
    HiOutlineX,
} from 'react-icons/hi'
import Button from '@/components/ui/Button'
import Input from '@/components/ui/Input'
import Segment from '@/components/ui/Segment'
import Tooltip from '@/components/ui/Tooltip'
import StatusBadge from '@/components/shared/StatusBadge'
import type { ArPaymentRow } from '../../services/accountsReceivableService'
import type { ColumnDef, FicoMobileConfig } from '../FicoResponsiveTable'
import {
    FICO_TABLE_COL_RIGHT,
    ficoStatusTone,
    formatFicoDate,
} from '../ficoTableUi'
import { formatJournalMoney } from '../journal/journalUi'
import FicoLedgerTable from '../workbench/FicoLedgerTable'
import { arAmount, customerDisplayName } from './arUtils'

type Props = {
    payments: ArPaymentRow[]
    loading: boolean
    busyId: string | null
    onView: (id: string) => void
    onReverse: (payment: ArPaymentRow) => void
}

const filters = ['All', 'Posted', 'Reversed']
const secondary = 'mt-1 block text-xs text-gray-500 dark:text-gray-400'
const paymentTone = (status: string) =>
    ficoStatusTone(status, { POSTED: 'success', REVERSED: 'warning' })

function methodLabel(code?: string | null) {
    if (!code) return '—'
    if (code === 'GCASH') return 'GCash'
    return code[0] + code.slice(1).toLowerCase().replaceAll('_', ' ')
}

function JournalLink({ payment }: { payment: ArPaymentRow }) {
    if (!payment.journalEntryId) return <span className="text-gray-500">—</span>
    return (
        <Link
            href={`/modules/fico/journal-entries/${payment.journalEntryId}`}
            className="text-xs font-medium text-primary hover:underline"
        >
            {payment.journalEntry?.documentNumber || 'View journal'}
        </Link>
    )
}

function Customer({ payment }: { payment: ArPaymentRow }) {
    const name = customerDisplayName(payment)
    const code = payment.customer?.customerNumber
    return (
        <div>
            <span className="heading-text font-medium">{name}</span>
            {code && name !== code && <span className={secondary}>{code}</span>}
        </div>
    )
}

function Method({ payment }: { payment: ArPaymentRow }) {
    return (
        <div>
            {methodLabel(payment.paymentMethodCode)}
            {payment.paymentReference && (
                <span className={secondary}>{payment.paymentReference}</span>
            )}
        </div>
    )
}

function unallocatedStyle(payment: ArPaymentRow) {
    return payment.status === 'POSTED' &&
        arAmount(payment.unallocatedAmount) > 0
        ? 'font-semibold text-amber-700 dark:text-amber-300'
        : 'text-gray-500 dark:text-gray-400'
}

export default function ArCollectionsTable({
    payments,
    loading,
    busyId,
    onView,
    onReverse,
}: Props) {
    const [query, setQuery] = useState('')
    const [filter, setFilter] = useState('All')
    const [page, setPage] = useState(1)
    const [pageSize, setPageSize] = useState(10)
    const search = query.trim().toLowerCase()
    const filtered = useMemo(
        () =>
            payments.filter((payment) => {
                if (filter !== 'All' && payment.status !== filter.toUpperCase())
                    return false
                if (!search) return true
                return [
                    payment.paymentNumber,
                    payment.paymentReference,
                    payment.customer?.customerNumber,
                    payment.customer?.companyName,
                    payment.customer?.contactName,
                    payment.customerId,
                    payment.journalEntry?.documentNumber,
                    payment.paymentMethodCode,
                    methodLabel(payment.paymentMethodCode),
                ].some((value) => value?.toLowerCase().includes(search))
            }),
        [filter, payments, search],
    )
    const current = Math.min(
        page,
        Math.max(1, Math.ceil(filtered.length / pageSize)),
    )
    const start = (current - 1) * pageSize
    const rows = filtered.slice(start, start + pageSize)

    const actions = (payment: ArPaymentRow) => (
        <div
            className="inline-flex items-center gap-1 lg:min-w-[4.25rem]"
            role="group"
            aria-label={`Actions for ${payment.paymentNumber}`}
        >
            <Tooltip title="View collection">
                <Button
                    type="button"
                    size="xs"
                    variant="plain"
                    className="!size-8 !p-0 hover:!text-primary"
                    aria-label={`View collection ${payment.paymentNumber}`}
                    icon={<HiOutlineEye className="text-lg" />}
                    onClick={() => onView(payment.id)}
                />
            </Tooltip>
            {payment.status === 'POSTED' && (
                <Tooltip title="Reverse collection">
                    <Button
                        type="button"
                        size="xs"
                        variant="plain"
                        className="!size-8 !p-0 hover:!bg-red-50 hover:!text-red-600 dark:hover:!bg-red-500/10"
                        aria-label={`Reverse collection ${payment.paymentNumber}`}
                        icon={<HiOutlineReply className="text-lg" />}
                        disabled={Boolean(busyId) || loading}
                        loading={busyId === payment.id}
                        onClick={() => onReverse(payment)}
                    />
                </Tooltip>
            )}
        </div>
    )

    const columns: ColumnDef<ArPaymentRow>[] = [
        {
            header: 'Collection',
            size: 200,
            cell: ({ row: { original: payment } }) => (
                <button
                    type="button"
                    className="group flex w-full items-center gap-2 text-left text-xs"
                    onClick={() => onView(payment.id)}
                >
                    <span aria-hidden className="hidden size-8 shrink-0 items-center justify-center rounded-lg bg-primary-subtle text-lg text-primary-deep xl:flex">
                        <HiOutlineDocumentText />
                    </span>
                    <span className="min-w-0">
                        <span className="font-semibold text-primary group-hover:underline">
                            {payment.paymentNumber}
                        </span>
                        <span className={secondary}>
                            {formatFicoDate(payment.paymentDate)}
                        </span>
                    </span>
                </button>
            ),
        },
        {
            header: 'Customer',
            size: 180,
            cell: ({ row }) => <Customer payment={row.original} />,
        },
        {
            header: 'Method',
            size: 166,
            cell: ({ row }) => <Method payment={row.original} />,
        },
        {
            header: 'Cash received',
            size: 151,
            meta: FICO_TABLE_COL_RIGHT,
            cell: ({ row: { original: payment } }) => (
                <div className="tabular-nums">
                    <span className="heading-text font-semibold">
                        {formatJournalMoney(
                            payment.currencyCode,
                            payment.cashAmount,
                        )}
                    </span>
                    <span className={secondary}>
                        Gross{' '}
                        {formatJournalMoney(
                            payment.currencyCode,
                            payment.totalAmount,
                        )}
                    </span>
                </div>
            ),
        },
        {
            header: 'Allocated',
            size: 179,
            meta: FICO_TABLE_COL_RIGHT,
            cell: ({ row: { original: payment } }) => (
                <div className="tabular-nums">
                    <span className="heading-text font-semibold">
                        {formatJournalMoney(
                            payment.currencyCode,
                            payment.allocatedAmount,
                        )}
                    </span>
                    <span
                        className={`mt-1 block text-xs ${unallocatedStyle(payment)}`}
                    >
                        Unallocated{' '}
                        {formatJournalMoney(
                            payment.currencyCode,
                            payment.unallocatedAmount,
                        )}
                    </span>
                </div>
            ),
        },
        {
            header: 'Posting',
            size: 143,
            cell: ({ row: { original: payment } }) => (
                <div className="flex flex-col items-start gap-1">
                    <StatusBadge tone={paymentTone(payment.status)}>
                        {payment.status}
                    </StatusBadge>
                    <JournalLink payment={payment} />
                </div>
            ),
        },
        {
            header: 'Actions',
            size: 104,
            meta: FICO_TABLE_COL_RIGHT,
            cell: ({ row }) => actions(row.original),
        },
    ]

    const mobile: FicoMobileConfig<ArPaymentRow> = {
        title: (payment) => payment.paymentNumber,
        subtitle: (payment) => formatFicoDate(payment.paymentDate),
        status: ({ status }) => ({ text: status, tone: paymentTone(status) }),
        fields: [
            {
                label: 'Customer',
                value: (payment) => <Customer payment={payment} />,
            },
            {
                label: 'Method',
                value: (payment) => <Method payment={payment} />,
            },
            {
                label: 'Cash received',
                value: (payment) =>
                    formatJournalMoney(
                        payment.currencyCode,
                        payment.cashAmount,
                    ),
            },
            {
                label: 'Receipt gross',
                value: (payment) =>
                    formatJournalMoney(
                        payment.currencyCode,
                        payment.totalAmount,
                    ),
            },
            {
                label: 'Allocated',
                value: (payment) =>
                    formatJournalMoney(
                        payment.currencyCode,
                        payment.allocatedAmount,
                    ),
            },
            {
                label: 'Unallocated',
                value: (payment) => (
                    <span className={unallocatedStyle(payment)}>
                        {formatJournalMoney(
                            payment.currencyCode,
                            payment.unallocatedAmount,
                        )}
                    </span>
                ),
            },
            {
                label: 'Journal',
                value: (payment) => <JournalLink payment={payment} />,
            },
            { label: 'Actions', align: 'right', value: actions },
        ],
    }

    return (
        <FicoLedgerTable
            title="Customer collections"
            description={
                loading
                    ? 'Loading collections…'
                    : filtered.length
                      ? `Showing ${start + 1}–${start + rows.length} of ${filtered.length}`
                      : '0 collections'
            }
            className="mt-4 [&>div:first-child>div]:mb-0
                [&_.fico-ledger-table]:[overflow-wrap:anywhere] max-lg:[&_.fico-ledger-table]:p-3
                [&_tbody_td]:!py-3 [&_thead_th]:!py-3 [&_dt]:!text-gray-500 dark:[&_dt]:!text-gray-400
                [&_.pagination]:my-3 lg:[&_.pagination]:mx-3 max-sm:[&_.pagination_ul]:flex
                max-sm:[&_.pagination_ul]:flex-wrap max-sm:[&_.pagination_ul]:justify-center max-sm:[&_.pagination-pager]:mx-0"
            toolbar={
                <>
                    <div className="w-full sm:w-64">
                        <Input
                            size="sm"
                            aria-label="Search collections"
                            placeholder="Customer, receipt or journal"
                            prefix={<HiOutlineSearch />}
                            value={query}
                            onChange={(event) => {
                                setQuery(event.target.value)
                                setPage(1)
                            }}
                            suffix={
                                query ? (
                                    <button
                                        type="button"
                                        aria-label="Clear search"
                                        onClick={() => {
                                            setQuery('')
                                            setPage(1)
                                        }}
                                    >
                                        <HiOutlineX />
                                    </button>
                                ) : undefined
                            }
                        />
                    </div>
                    <Segment
                        size="xs"
                        value={filter}
                        className="!gap-0 max-sm:w-full"
                        onChange={(value) => {
                            setFilter(String(value || 'All'))
                            setPage(1)
                        }}
                    >
                        {filters.map((status) => (
                            <Segment.Item
                                key={status}
                                value={status}
                                aria-pressed={status === filter}
                                className="!h-8 flex-1 !px-2 !text-xs focus-visible:ring-2 focus-visible:ring-primary sm:!px-3"
                            >
                                {status}
                            </Segment.Item>
                        ))}
                    </Segment>
                </>
            }
            instanceId="ar-collections"
            compact
            fit
            tableMinWidthClass="min-w-[1000px]"
            mobile={mobile}
            getRowId={(row) => row.id}
            columns={columns}
            data={rows}
            loading={loading}
            noData={!loading && !filtered.length}
            customNoDataIcon={
                <div className="py-6 text-center text-sm text-gray-500">
                    {payments.length
                        ? 'No collections match your filters.'
                        : 'No collections recorded yet.'}
                </div>
            }
            pagingData={{
                pageIndex: current,
                pageSize,
                total: filtered.length,
            }}
            onPaginationChange={setPage}
            onSelectChange={(size) => {
                setPageSize(size)
                setPage(1)
            }}
            hidePagination={filtered.length <= 10}
        />
    )
}
