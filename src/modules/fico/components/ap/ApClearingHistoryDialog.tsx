'use client'

import { useEffect, useState } from 'react'
import Dialog from '@/components/ui/Dialog'
import Button from '@/components/ui/Button'
import Alert from '@/components/ui/Alert'
import Tag from '@/components/ui/Tag'
import { formatFicoDate } from '../ficoTableUi'
import { formatMoney } from '../journal/journalUi'
import { accountsPayableService } from '../../services/accountsPayableService'
import type { ApOpenItemClearingHistory } from '../../types/accountsPayable'
import { apAmount } from './apUtils'

type Props = {
    companyId: string
    openItemId: string | null
    open: boolean
    onClose: () => void
}

const ApClearingHistoryDialog = ({
    companyId,
    openItemId,
    open,
    onClose,
}: Props) => {
    const [loading, setLoading] = useState(false)
    const [error, setError] = useState('')
    const [history, setHistory] = useState<ApOpenItemClearingHistory | null>(null)

    useEffect(() => {
        if (!open || !openItemId) return
        setLoading(true)
        setError('')
        void accountsPayableService
            .fetchOpenItemClearingHistory(openItemId, companyId)
            .then(setHistory)
            .catch((err) => {
                setHistory(null)
                setError(err instanceof Error ? err.message : 'Unable to load history.')
            })
            .finally(() => setLoading(false))
    }, [open, openItemId, companyId])

    return (
        <Dialog isOpen={open} width={720} onClose={onClose} onRequestClose={onClose}>
            <h4 className="mb-1 text-lg font-semibold heading-text">
                Clearing history
            </h4>
            <p className="mb-4 text-sm text-gray-500">
                Allocations, residual transfers, and reversals for this open item.
            </p>
            {error ? (
                <Alert showIcon className="mb-3" type="danger">
                    {error}
                </Alert>
            ) : null}
            {history ? (
                <div className="mb-4 rounded-md border border-gray-200 p-3 text-sm dark:border-gray-700">
                    <div className="flex flex-wrap gap-x-4 gap-y-1">
                        <span>
                            {history.openItem.itemType} · {history.openItem.direction}
                        </span>
                        <span className="font-mono text-xs">{history.openItem.id.slice(-10)}</span>
                        <span>
                            Open{' '}
                            {formatMoney(
                                history.openItem.currencyCode,
                                String(apAmount(history.openItem.openAmount)),
                            )}
                        </span>
                        <Tag>{history.openItem.status}</Tag>
                    </div>
                </div>
            ) : null}
            <div className="max-h-96 space-y-2 overflow-y-auto">
                {loading ? (
                    <p className="text-sm text-gray-500">Loading…</p>
                ) : null}
                {!loading && history && !history.events.length ? (
                    <p className="text-sm text-gray-500">No allocation events yet.</p>
                ) : null}
                {history?.events.map((event) => (
                    <div
                        key={`${event.kind}-${event.id}`}
                        className="rounded-md border border-gray-100 px-3 py-2 text-sm dark:border-gray-700"
                    >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2">
                                <Tag>{event.kind}</Tag>
                                {event.allocationMode ? (
                                    <Tag className="bg-gray-100">{event.allocationMode}</Tag>
                                ) : null}
                                <span className="text-gray-500">{event.status}</span>
                            </div>
                            <span className="tabular-nums font-medium">
                                {apAmount(event.amount).toFixed(2)}
                            </span>
                        </div>
                        <div className="mt-1 flex flex-wrap gap-x-3 text-xs text-gray-500">
                            <span>{formatFicoDate(event.date)}</span>
                            {event.reference ? (
                                <span className="font-mono">{event.reference}</span>
                            ) : null}
                            {event.residualOpenItemId ? (
                                <span>Residual {event.residualOpenItemId.slice(-8)}</span>
                            ) : null}
                            {event.reversalJournalEntryId ? (
                                <span>Reversal JE {event.reversalJournalEntryId.slice(-8)}</span>
                            ) : null}
                        </div>
                    </div>
                ))}
            </div>
            <div className="mt-6 flex justify-end">
                <Button size="sm" variant="plain" onClick={onClose}>
                    Close
                </Button>
            </div>
        </Dialog>
    )
}

export default ApClearingHistoryDialog
