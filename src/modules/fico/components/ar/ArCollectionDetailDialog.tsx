'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import Dialog from '@/components/ui/Dialog'
import Button from '@/components/ui/Button'
import Alert from '@/components/ui/Alert'
import Tag from '@/components/ui/Tag'
import {
    accountsReceivableService,
    type ArPaymentDetail,
} from '../../services/accountsReceivableService'
import { formatFicoDate } from '../ficoTableUi'
import { formatMoney } from '../journal/journalUi'
import { arAmount } from './arUtils'

type Props = {
    companyId: string
    paymentId: string | null
    open: boolean
    onClose: () => void
}

const ArCollectionDetailDialog = ({
    companyId,
    paymentId,
    open,
    onClose,
}: Props) => {
    const [loading, setLoading] = useState(false)
    const [error, setError] = useState('')
    const [detail, setDetail] = useState<ArPaymentDetail | null>(null)

    useEffect(() => {
        if (!open || !paymentId) return
        let active = true
        void Promise.resolve().then(() => {
            if (!active) return
            setLoading(true)
            setError('')
            return accountsReceivableService
                .fetchPayment(paymentId, companyId)
                .then((result) => {
                    if (active) setDetail(result)
                })
                .catch((err) => {
                    if (!active) return
                    setDetail(null)
                    setError(err instanceof Error ? err.message : 'Unable to load detail.')
                })
                .finally(() => {
                    if (active) setLoading(false)
                })
        })
        return () => {
            active = false
        }
    }, [open, paymentId, companyId])

    return (
        <Dialog isOpen={open} width={720} onClose={onClose} onRequestClose={onClose}>
            <h4 className="mb-1 text-lg font-semibold heading-text">Collection detail</h4>
            <p className="mb-4 text-sm text-gray-500">
                Allocations, attachments, and journal reference.
            </p>
            {error ? (
                <Alert showIcon className="mb-3" type="danger">
                    {error}
                </Alert>
            ) : null}
            {loading ? <p className="text-sm text-gray-500">Loading…</p> : null}
            {detail ? (
                <div className="space-y-4">
                    <div className="rounded-md border border-gray-200 p-3 text-sm dark:border-gray-700">
                        <div className="flex flex-wrap gap-x-4 gap-y-1">
                            <span className="font-mono">{detail.paymentNumber}</span>
                            <Tag>{detail.status}</Tag>
                            <span>
                                {detail.customer?.customerNumber} ·{' '}
                                {detail.customer?.companyName}
                            </span>
                            <span>{formatFicoDate(detail.paymentDate)}</span>
                            <span className="tabular-nums font-medium">
                                {formatMoney(detail.currencyCode, detail.cashAmount ?? detail.totalAmount)}
                            </span>
                        </div>
                        <div className="mt-2 flex flex-wrap gap-x-4 text-xs text-gray-500">
                            <span>Method {detail.paymentMethodCode ?? '—'}</span>
                            <span>AR cleared {detail.allocatedAmount}</span>
                            {detail.cashAmount && detail.cashAmount !== detail.totalAmount ? (
                                <span>Gross receivable cleared {detail.totalAmount}</span>
                            ) : null}
                            <span>Unallocated {detail.unallocatedAmount}</span>
                            {detail.paymentReference ? (
                                <span>Ref {detail.paymentReference}</span>
                            ) : null}
                            {detail.journalEntryId ? (
                                <Link
                                    className="text-primary hover:underline"
                                    href={`/modules/fico/journal-entries/${detail.journalEntryId}`}
                                >
                                    Journal{' '}
                                    {detail.journalEntry?.documentNumber ??
                                        detail.journalEntryId.slice(-8)}
                                </Link>
                            ) : null}
                        </div>
                        {detail.remarks ? (
                            <p className="mt-2 text-xs text-gray-600">{detail.remarks}</p>
                        ) : null}
                    </div>

                    <div>
                        <h5 className="mb-2 text-sm font-semibold">Allocations</h5>
                        <div className="max-h-56 space-y-2 overflow-y-auto">
                            {!detail.allocations.length ? (
                                <p className="text-sm text-gray-500">
                                    Fully unallocated receipt.
                                </p>
                            ) : null}
                            {detail.allocations.map((allocation) => (
                                <div
                                    key={allocation.id}
                                    className="rounded-md border border-gray-100 px-3 py-2 text-sm dark:border-gray-700"
                                >
                                    <div className="flex justify-between gap-2">
                                        <span className="font-mono text-xs">
                                            {allocation.openItem?.document?.referenceNumber ?? 'AR item'}
                                        </span>
                                        <span className="tabular-nums font-medium">
                                            {arAmount(allocation.amount).toFixed(2)}
                                        </span>
                                    </div>
                                    <div className="mt-1 text-xs text-gray-500">
                                        {allocation.status}
                                        {allocation.openItem?.document?.dueDate
                                            ? ` · due ${formatFicoDate(allocation.openItem.document.dueDate)}`
                                            : ''}
                                    </div>
                                </div>
                            ))}
                        </div>
                    </div>

                    <div>
                        <h5 className="mb-2 text-sm font-semibold">Attachments</h5>
                        {!detail.attachments?.length ? (
                            <p className="text-sm text-gray-500">No attachments.</p>
                        ) : (
                            <ul className="space-y-1 text-sm">
                                {detail.attachments.map((file) => (
                                    <li key={file.id} className="font-mono text-xs">
                                        {file.fileName} · {file.documentType}
                                    </li>
                                ))}
                            </ul>
                        )}
                    </div>
                </div>
            ) : null}
            <div className="mt-6 flex justify-end">
                <Button size="sm" variant="plain" onClick={onClose}>
                    Close
                </Button>
            </div>
        </Dialog>
    )
}

export default ArCollectionDetailDialog
