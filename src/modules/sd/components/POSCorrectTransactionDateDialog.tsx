'use client'

import { useEffect, useState } from 'react'
import Dialog from '@/components/ui/Dialog'
import Button from '@/components/ui/Button'
import Input from '@/components/ui/Input'
import DatePicker from '@/components/ui/DatePicker'
import type { PosReceipt } from '../services/posService'

type Props = {
    isOpen: boolean
    receipt: PosReceipt | null
    saving?: boolean
    onCorrect: (input: {
        transactionDate: string
        reason: string
    }) => Promise<void>
    onClose: () => void
}

const parseYmdLocal = (ymd: string | null | undefined): Date | null => {
    if (!ymd) return null
    const [y, m, d] = ymd.slice(0, 10).split('-').map(Number)
    if (!y || !m || !d) return null
    return new Date(y, m - 1, d)
}

const toLocalYmd = (date: Date): string => {
    const y = date.getFullYear()
    const m = String(date.getMonth() + 1).padStart(2, '0')
    const d = String(date.getDate()).padStart(2, '0')
    return `${y}-${m}-${d}`
}

const startOfToday = () => {
    const now = new Date()
    return new Date(now.getFullYear(), now.getMonth(), now.getDate())
}

const receiptYmd = (receipt: PosReceipt | null): string | null => {
    if (!receipt) return null
    if (receipt.transactionDate) return receipt.transactionDate.slice(0, 10)
    return toLocalYmd(new Date(receipt.completedAt))
}

/**
 * Supervisor correction of a completed POS receipt's commercial date.
 * Cascades linked MM/FICO document dates where safe; posted journal
 * postingDate stays immutable.
 */
const POSCorrectTransactionDateDialog = ({
    isOpen,
    receipt,
    saving = false,
    onCorrect,
    onClose,
}: Props) => {
    const [date, setDate] = useState<Date | null>(null)
    const [reason, setReason] = useState('')
    const [error, setError] = useState<string | null>(null)

    useEffect(() => {
        if (!isOpen) return
        setDate(parseYmdLocal(receiptYmd(receipt)))
        setReason('')
        setError(null)
    }, [isOpen, receipt])

    const submit = async () => {
        const clean = reason.trim()
        if (!clean) {
            setError('Enter why the transaction date is corrected.')
            return
        }
        if (!date) {
            setError('Choose the corrected transaction date.')
            return
        }
        if (date > startOfToday()) {
            setError('The transaction date cannot be in the future.')
            return
        }
        setError(null)
        try {
            await onCorrect({
                transactionDate: toLocalYmd(date),
                reason: clean,
            })
            setReason('')
        } catch (err) {
            setError(
                err instanceof Error
                    ? err.message
                    : 'Unable to correct the transaction date.',
            )
        }
    }

    return (
        <Dialog
            isOpen={isOpen}
            width={560}
            aria={{ labelledby: 'pos-correct-date-title' }}
            onClose={onClose}
            onRequestClose={onClose}
        >
            <h5 id="pos-correct-date-title" className="mb-1">
                Correct transaction date
            </h5>
            <p className="mb-4 text-sm text-gray-500 dark:text-gray-400">
                {receipt
                    ? `Receipt ${receipt.receiptNumber}`
                    : 'This sale'}{' '}
                · supervisor action. Linked document dates update where safe;
                posted G/L posting dates stay immutable.
            </p>

            <div className="space-y-3">
                <div>
                    <label className="mb-1 block text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">
                        Current date
                    </label>
                    <p className="text-sm font-semibold heading-text">
                        {receiptYmd(receipt) ?? '—'}
                    </p>
                </div>

                <div>
                    <label className="mb-1 block text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">
                        Corrected date
                    </label>
                    <DatePicker
                        size="sm"
                        value={date}
                        maxDate={startOfToday()}
                        clearable={false}
                        onChange={(value) => setDate(value)}
                    />
                </div>

                <div>
                    <label
                        htmlFor="pos-correct-date-reason"
                        className="mb-1 block text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400"
                    >
                        Reason
                    </label>
                    <Input
                        id="pos-correct-date-reason"
                        autoFocus
                        placeholder="Why is the transaction date corrected?"
                        value={reason}
                        onChange={(e) => setReason(e.target.value)}
                    />
                </div>

                {error ? (
                    <p className="text-sm text-red-500" role="alert">
                        {error}
                    </p>
                ) : null}
            </div>

            <div className="mt-5 flex justify-end gap-2">
                <Button size="sm" disabled={saving} onClick={onClose}>
                    Cancel
                </Button>
                <Button
                    size="sm"
                    variant="solid"
                    loading={saving}
                    disabled={saving}
                    onClick={() => void submit()}
                >
                    Correct date
                </Button>
            </div>
        </Dialog>
    )
}

export default POSCorrectTransactionDateDialog
