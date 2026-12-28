'use client'

import { useEffect, useState, type ReactNode } from 'react'
import Link from 'next/link'
import {
    HiOutlineArrowNarrowRight,
    HiOutlineCalendar,
    HiOutlineCash,
    HiOutlineCheckCircle,
    HiOutlineChevronDown,
    HiOutlineClock,
    HiOutlineDocumentText,
    HiOutlineLibrary,
    HiOutlineRefresh,
    HiOutlineReply,
} from 'react-icons/hi'
import FormDialog from '@/components/shared/FormDialog'
import StatusBadge from '@/components/shared/StatusBadge'
import Alert from '@/components/ui/Alert'
import Button from '@/components/ui/Button'
import Skeleton from '@/components/ui/Skeleton'
import Timeline from '@/components/ui/Timeline'
import {
    ficoMobileCardEnterClass,
    ficoStatusTone,
    formatFicoDate,
} from '../ficoTableUi'
import { formatJournalMoney } from '../journal/journalUi'
import {
    accountsReceivableService,
    type ArOpenItemClearingHistory,
} from '../../services/accountsReceivableService'

type Props = {
    companyId: string
    openItemId: string | null
    open: boolean
    onClose: () => void
}

type History = ArOpenItemClearingHistory

const label = (value: string) =>
    value.charAt(0).toUpperCase() +
    value.slice(1).toLowerCase().replaceAll('_', ' ')

const timestamp = (value: string) =>
    new Date(value).toLocaleString('en-US', {
        dateStyle: 'medium',
        timeStyle: 'medium',
    })

function ClearingStatus({ status }: { status: string }) {
    return (
        <StatusBadge
            tone={ficoStatusTone(status, {
                CLEARED: 'success',
                PARTIALLY_CLEARED: 'info',
                OPEN: 'warning',
                REVERSED: 'danger',
                CANCELLED: 'danger',
            })}
            prefix={
                status === 'CLEARED' ? (
                    <HiOutlineCheckCircle className="mr-1 text-base" />
                ) : undefined
            }
        >
            {label(status)}
        </StatusBadge>
    )
}

function JournalLink({
    id,
    number,
}: {
    id?: string | null
    number?: string | null
}) {
    if (!id)
        return (
            <span className="text-xs text-gray-500">
                {number || 'Not posted'}
            </span>
        )
    return (
        <Link
            href={`/modules/fico/journal-entries/${id}`}
            className="group inline-flex max-w-full items-center gap-1 rounded text-sm font-semibold text-primary hover:underline focus-visible:outline-2"
        >
            <span className="min-w-0">{number || 'View journal'}</span>
            <HiOutlineArrowNarrowRight
                aria-hidden
                className="shrink-0 motion-safe:transition-transform motion-safe:group-hover:translate-x-0.5"
            />
        </Link>
    )
}

function BalanceSummary({ history }: { history: History }) {
    const { openItem, balances, clearingDate, clearingReason, traceability } =
        history
    const reference =
        openItem.document.referenceNumber ||
        traceability.transactionNumber ||
        openItem.document.journalEntry?.documentNumber ||
        'AR item'
    const amounts = [
        ['Original amount', balances.originalReceivableAmount],
        ['Total cleared', balances.totalClearedAmount],
        ['Outstanding', balances.outstandingReceivableAmount],
    ]
    const breakdown = [
        ['Marketplace payout', balances.marketplacePayoutAmount],
        ['Marketplace fees', balances.marketplaceFeeAmount],
        ['Customer collections', balances.actualCollectedAmount],
        ['Reversed', balances.reversedAmount],
        ['Adjusted', balances.adjustedAmount],
    ]
    return (
        <section
            aria-label="Receivable summary"
            className="rounded-xl border border-gray-200 dark:border-gray-700"
        >
            <div className="rounded-t-xl bg-gray-50 p-4 dark:bg-gray-900/40">
                <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                        <h5 className="heading-text text-lg font-semibold">
                            {reference}
                        </h5>
                        <p className="mt-0.5 text-xs">
                            {label(openItem.itemType)} ·{' '}
                            {label(openItem.direction)}
                            {openItem.document.reasonCode &&
                                ` · ${label(openItem.document.reasonCode)}`}
                            {traceability.transactionNumber &&
                                traceability.transactionNumber !== reference &&
                                ` · External sale ${traceability.transactionNumber}`}
                        </p>
                    </div>
                    <ClearingStatus status={openItem.status} />
                </div>
                <dl className="mt-4 grid gap-2 sm:grid-cols-3 sm:gap-4 sm:divide-x sm:divide-gray-200 dark:sm:divide-gray-700">
                    {amounts.map(([title, amount], index) => (
                        <div
                            key={title}
                            className="flex flex-wrap items-baseline justify-between gap-1 sm:block sm:pl-4 sm:first:pl-0"
                        >
                            <dt className="text-xs font-medium">{title}</dt>
                            <dd
                                className={`text-base font-semibold tabular-nums sm:mt-1 sm:text-lg ${index === 2 && openItem.status === 'CLEARED' ? 'text-emerald-700 dark:text-emerald-400' : 'heading-text'}`}
                            >
                                {formatJournalMoney(
                                    openItem.currencyCode,
                                    amount,
                                )}
                            </dd>
                        </div>
                    ))}
                </dl>
            </div>
            <dl className="grid grid-cols-2 gap-x-3 gap-y-3 border-t border-gray-200 px-4 py-3 text-xs sm:grid-cols-3 md:grid-cols-5 dark:border-gray-700">
                {breakdown.map(([title, amount]) => (
                    <div key={title}>
                        <dt>{title}</dt>
                        <dd className="heading-text mt-1 text-sm font-medium tabular-nums">
                            {formatJournalMoney(openItem.currencyCode, amount)}
                        </dd>
                    </div>
                ))}
            </dl>
            {(openItem.dueDate || clearingDate || clearingReason) && (
                <div className="mx-4 flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-gray-100 py-3 text-xs dark:border-gray-700">
                    {openItem.dueDate && (
                        <span className="inline-flex items-center gap-1.5">
                            <HiOutlineCalendar
                                aria-hidden
                                className="text-base"
                            />
                            Original due date {formatFicoDate(openItem.dueDate)}
                        </span>
                    )}
                    {clearingDate && (
                        <span>Cleared {timestamp(clearingDate)}</span>
                    )}
                    {clearingReason && (
                        <span>Reason · {label(clearingReason)}</span>
                    )}
                </div>
            )}
        </section>
    )
}

function DocumentRow({
    icon,
    title,
    reference,
    children,
}: {
    icon: ReactNode
    title: string
    reference?: string | null
    children: ReactNode
}) {
    return (
        <li className="flex items-start gap-3 px-3 py-3 sm:items-center sm:px-4">
            <span
                aria-hidden
                className="bg-primary-subtle text-primary-deep flex size-8 shrink-0 items-center justify-center rounded-lg text-lg"
            >
                {icon}
            </span>
            <div className="flex min-w-0 flex-1 flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                    <p className="heading-text text-sm font-medium">{title}</p>
                    {reference && <p className="mt-0.5 text-xs">{reference}</p>}
                </div>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 sm:justify-end">
                    {children}
                </div>
            </div>
        </li>
    )
}

function DocumentFlow({ history }: { history: History }) {
    const { document } = history.openItem
    const { revenueJournal, settlementJournals, reversalJournal } =
        history.traceability
    return (
        <section aria-label="Financial document flow">
            <h5 className="heading-text mb-2.5 text-sm font-semibold">
                Financial document flow
            </h5>
            <ul className="divide-y divide-gray-100 rounded-xl border border-gray-200 dark:divide-gray-700 dark:border-gray-700">
                <DocumentRow
                    icon={<HiOutlineDocumentText />}
                    title="Revenue journal"
                    reference={
                        revenueJournal?.postedAt &&
                        formatFicoDate(revenueJournal.postedAt)
                    }
                >
                    <JournalLink
                        id={document.journalEntryId}
                        number={
                            document.journalEntry?.documentNumber ??
                            revenueJournal?.documentNumber
                        }
                    />
                </DocumentRow>
                {settlementJournals.map((entry) => (
                    <DocumentRow
                        key={entry.settlementId}
                        icon={<HiOutlineLibrary />}
                        title="Settlement"
                        reference={
                            entry.settlementReference || entry.settlementNumber
                        }
                    >
                        {entry.bankReconciliationStatus === 'RECONCILED' ? (
                            <StatusBadge tone="success">
                                Bank reconciled
                            </StatusBadge>
                        ) : (
                            <StatusBadge
                                tone="warning"
                                className="!whitespace-normal"
                            >
                                Bank reconciliation pending
                            </StatusBadge>
                        )}
                        <JournalLink
                            id={entry.journalEntryId}
                            number={entry.journalDocumentNumber}
                        />
                        {entry.reversalJournalEntryId && (
                            <span className="text-xs">
                                Reversal{' '}
                                <JournalLink
                                    id={entry.reversalJournalEntryId}
                                    number={entry.reversalJournalDocumentNumber}
                                />
                            </span>
                        )}
                    </DocumentRow>
                ))}
                {document.reversalJournalEntryId && (
                    <DocumentRow
                        icon={<HiOutlineReply />}
                        title="Reversal journal"
                    >
                        <JournalLink
                            id={document.reversalJournalEntryId}
                            number={reversalJournal?.documentNumber}
                        />
                    </DocumentRow>
                )}
            </ul>
        </section>
    )
}

function ClearingEvent({
    event,
    currency,
}: {
    event: History['events'][number]
    currency: string
}) {
    const { settlement } = event
    return (
        <div className="space-y-2.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                    <span className="heading-text text-sm font-semibold">
                        {label(event.kind)}
                    </span>
                    {event.role && <span>{label(event.role)}</span>}
                    {event.reasonCode && <span>{label(event.reasonCode)}</span>}
                    <ClearingStatus status={event.status} />
                </div>
                <span className="heading-text text-base font-semibold tabular-nums">
                    {formatJournalMoney(currency, event.amount)}
                </span>
            </div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <span>{formatFicoDate(event.date)}</span>
                {event.reference && <span>{event.reference}</span>}
                {event.journalEntryId && (
                    <JournalLink
                        id={event.journalEntryId}
                        number={event.journalDocumentNumber}
                    />
                )}
                {event.reversalJournalEntryId && (
                    <span>
                        Reversal{' '}
                        <JournalLink
                            id={event.reversalJournalEntryId}
                            number={event.reversalJournalDocumentNumber}
                        />
                    </span>
                )}
            </div>
            {event.reasonDetail && <p>{event.reasonDetail}</p>}
            {settlement && (
                <div className="rounded-lg bg-gray-50 p-3 dark:bg-gray-900/40">
                    <dl className="grid gap-2 sm:grid-cols-3">
                        {[
                            ['Cash received', settlement.actualCashReceived],
                            ['Deductions', settlement.marketplaceDeductions],
                            ['Total cleared', settlement.totalClearedAmount],
                        ].map(([title, amount]) => (
                            <div
                                key={title}
                                className="flex flex-wrap justify-between gap-1 sm:block"
                            >
                                <dt>{title}</dt>
                                <dd className="heading-text font-semibold tabular-nums sm:mt-1 sm:text-sm">
                                    {formatJournalMoney(currency, amount)}
                                </dd>
                            </div>
                        ))}
                    </dl>
                    <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 border-t border-gray-200 pt-2 dark:border-gray-700">
                        <span>Bank · {settlement.bankAccountCode}</span>
                        {settlement.bankStatementReference && (
                            <span>
                                Statement · {settlement.bankStatementReference}
                            </span>
                        )}
                        <span>
                            Settlement ·{' '}
                            {settlement.settlementReference ||
                                settlement.settlementNumber}
                        </span>
                    </div>
                </div>
            )}
            <details className="group">
                <summary className="inline-flex cursor-pointer list-none items-center gap-1 font-semibold text-primary hover:underline">
                    Posting details
                    <HiOutlineChevronDown
                        aria-hidden
                        className="group-open:rotate-180 motion-safe:transition-transform"
                    />
                </summary>
                <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1.5">
                    {event.systemTimestamp && (
                        <span>Posted {timestamp(event.systemTimestamp)}</span>
                    )}
                    <span>
                        Posted by{' '}
                        {event.responsible === 'SYSTEM' ? 'system' : 'user'}
                    </span>
                    {event.reversedBy && (
                        <span>Reversed by {event.reversedBy}</span>
                    )}
                    {event.triggerEvent && (
                        <span>Event · {event.triggerEvent}</span>
                    )}
                </div>
            </details>
        </div>
    )
}

function HistoryBody({
    companyId,
    openItemId,
}: {
    companyId: string
    openItemId: string
}) {
    const [history, setHistory] = useState<History | null>(null)
    const [error, setError] = useState('')

    useEffect(() => {
        let active = true
        accountsReceivableService
            .fetchOpenItemClearingHistory(openItemId, companyId)
            .then((result) => {
                if (active) setHistory(result)
            })
            .catch((err) => {
                if (active)
                    setError(
                        err instanceof Error
                            ? err.message
                            : 'Unable to load history.',
                    )
            })
        return () => {
            active = false
        }
    }, [openItemId, companyId])

    if (error)
        return (
            <Alert showIcon type="danger">
                {error}
            </Alert>
        )
    if (!history)
        return (
            <div role="status" className="space-y-4">
                <span className="sr-only">Loading clearing history</span>
                <Skeleton height={182} />
                <Skeleton height={96} />
                <Skeleton height={64} />
            </div>
        )

    return (
        <div className="space-y-5 text-gray-600 [overflow-wrap:anywhere] dark:text-gray-300">
            <BalanceSummary history={history} />
            <DocumentFlow history={history} />
            <section aria-label="Clearing activity">
                <h5 className="heading-text mb-3 flex items-center gap-2 text-sm font-semibold">
                    Clearing activity
                    <span className="rounded-full bg-gray-100 px-2 py-0.5 text-xs text-gray-600 dark:bg-gray-700 dark:text-gray-200">
                        {history.events.length}
                    </span>
                </h5>
                {history.events.length ? (
                    <Timeline className="[&_.timeline-item-wrapper]:min-w-0 [&_.timeline-item-content]:min-w-0 [&_.timeline-item-content]:ml-3">
                        {history.events.map((event, index) => (
                            <Timeline.Item
                                key={`${event.kind}-${event.id}`}
                                className={ficoMobileCardEnterClass(index)}
                                media={
                                    <span
                                        aria-hidden
                                        className="bg-primary-subtle text-primary-deep flex size-8 items-center justify-center rounded-full text-lg"
                                    >
                                        {event.kind === 'PAYMENT' ? (
                                            <HiOutlineCash />
                                        ) : (
                                            <HiOutlineDocumentText />
                                        )}
                                    </span>
                                }
                            >
                                <ClearingEvent
                                    event={event}
                                    currency={history.openItem.currencyCode}
                                />
                            </Timeline.Item>
                        ))}
                    </Timeline>
                ) : (
                    <p className="rounded-lg bg-gray-50 p-4 text-center text-sm dark:bg-gray-900/40">
                        No allocation events yet.
                    </p>
                )}
            </section>
        </div>
    )
}

export default function ArClearingHistoryDialog({
    companyId,
    openItemId,
    open,
    onClose,
}: Props) {
    const [revision, setRevision] = useState(0)
    return (
        <FormDialog
            isOpen={open}
            onClose={onClose}
            shouldCloseOnOverlayClick
            width={860}
            contentLabel="Clearing history"
            icon={<HiOutlineClock />}
            title="Clearing history"
            description="Accounts receivable"
            footer={
                <>
                    <Button
                        size="sm"
                        variant="plain"
                        className="mr-auto"
                        icon={<HiOutlineRefresh />}
                        onClick={() => setRevision((value) => value + 1)}
                    >
                        Refresh
                    </Button>
                    <Button size="sm" variant="solid" onClick={onClose}>
                        Close
                    </Button>
                </>
            }
        >
            {open && openItemId && (
                <HistoryBody
                    key={`${companyId}:${openItemId}:${revision}`}
                    companyId={companyId}
                    openItemId={openItemId}
                />
            )}
        </FormDialog>
    )
}
