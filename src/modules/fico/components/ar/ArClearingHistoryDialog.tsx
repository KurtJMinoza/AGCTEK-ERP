'use client'

import { useEffect, useState } from 'react'
import Dialog from '@/components/ui/Dialog'
import Button from '@/components/ui/Button'
import Alert from '@/components/ui/Alert'
import Tag from '@/components/ui/Tag'
import { formatFicoDate } from '../ficoTableUi'
import { formatMoney } from '../journal/journalUi'
import {
    accountsReceivableService,
    type ArOpenItemClearingHistory,
} from '../../services/accountsReceivableService'
import { arAmount } from './arUtils'

type Props = {
    companyId: string
    openItemId: string | null
    open: boolean
    onClose: () => void
}

const ArClearingHistoryDialog = ({
    companyId,
    openItemId,
    open,
    onClose,
}: Props) => {
    const [loading, setLoading] = useState(false)
    const [error, setError] = useState('')
    const [history, setHistory] = useState<ArOpenItemClearingHistory | null>(null)

    useEffect(() => {
        if (!open || !openItemId) return
        let active = true
        void Promise.resolve().then(() => {
            if (!active) return
            setLoading(true)
            setError('')
            return accountsReceivableService
                .fetchOpenItemClearingHistory(openItemId, companyId)
                .then((result) => {
                    if (active) setHistory(result)
                })
                .catch((err) => {
                    if (!active) return
                    setHistory(null)
                    setError(err instanceof Error ? err.message : 'Unable to load history.')
                })
                .finally(() => {
                    if (active) setLoading(false)
                })
        })
        return () => {
            active = false
        }
    }, [open, openItemId, companyId])

    return (
        <Dialog isOpen={open} width={720} onClose={onClose} onRequestClose={onClose}>
            <h4 className="mb-1 text-lg font-semibold heading-text">
                Clearing history
            </h4>
            <p className="mb-4 text-sm text-gray-500">
                Collections and open-item clearings for this receivable position.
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
                        <span>{history.openItem.document.referenceNumber || history.openItem.document.journalEntry?.documentNumber || 'AR item'}</span>
                        {history.openItem.document.reasonCode ? <Tag>{history.openItem.document.reasonCode}</Tag> : null}
                        <span>
                            Open{' '}
                            {formatMoney(
                                history.openItem.currencyCode,
                                String(arAmount(history.openItem.openAmount)),
                            )}
                        </span>
                        <Tag>{history.openItem.status}</Tag>
                    </div>
                    <div className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1 border-t border-gray-100 pt-2 text-xs dark:border-gray-700 sm:grid-cols-4">
                        <span>Original {history.balances.originalReceivableAmount}</span>
                        <span>Outstanding {history.balances.outstandingReceivableAmount}</span>
                        <span>Customer collections {history.balances.actualCollectedAmount}</span>
                        <span>Marketplace payout {history.balances.marketplacePayoutAmount}</span>
                        <span>Marketplace fees {history.balances.marketplaceFeeAmount}</span>
                        <span>Reversed {history.balances.reversedAmount}</span>
                        <span>Adjusted {history.balances.adjustedAmount}</span>
                        <span>Total cleared {history.balances.totalClearedAmount}</span>
                    </div>
                </div>
            ) : null}
            <div className="max-h-96 space-y-2 overflow-y-auto">
                {loading ? <p className="text-sm text-gray-500">Loading…</p> : null}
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
                                {event.reasonCode ? <Tag>{event.reasonCode}</Tag> : null}
                                {event.role ? (
                                    <Tag className="bg-gray-100">{event.role}</Tag>
                                ) : null}
                                <span className="text-gray-500">{event.status}</span>
                            </div>
                            <span className="tabular-nums font-medium">
                                {arAmount(event.amount).toFixed(2)}
                            </span>
                        </div>
                        <div className="mt-1 flex flex-wrap gap-x-3 text-xs text-gray-500">
                            <span>{formatFicoDate(event.date)}</span>
                            {event.reference ? (
                                <span className="font-mono">{event.reference}</span>
                            ) : null}
                            {event.journalDocumentNumber ? <span>Journal {event.journalDocumentNumber}</span> : null}
                            {event.reversalJournalDocumentNumber ? (
                                <span>
                                    Reversal {event.reversalJournalDocumentNumber}
                                </span>
                            ) : null}
                            {event.reasonDetail ? <span>{event.reasonDetail}</span> : null}
                            {event.triggerEvent ? <span>Event {event.triggerEvent}</span> : null}
                            <span>{event.responsible === 'SYSTEM' ? 'System' : 'User'}{event.reversedBy ? ` · reversed by ${event.reversedBy}` : ''}</span>
                            {event.systemTimestamp ? <span>Posted {new Date(event.systemTimestamp).toLocaleString()}</span> : null}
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

export default ArClearingHistoryDialog
