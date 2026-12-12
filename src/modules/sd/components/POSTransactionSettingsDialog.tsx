'use client'

import { useEffect, useState } from 'react'
import Dialog from '@/components/ui/Dialog'
import Button from '@/components/ui/Button'
import Input from '@/components/ui/Input'
import DatePicker from '@/components/ui/DatePicker'
import type { PosSession } from '../services/posService'

type Props = {
    isOpen: boolean
    shift: PosSession | null
    saving?: boolean
    onSave: (input: {
        businessDate: string | null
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

/**
 * Cashier transaction settings: choose the business date applied to new sales
 * in the open shift (backdating forgotten encodings). Does not rewrite posted
 * receipts — those use the supervisor correct-date action.
 */
const POSTransactionSettingsDialog = ({
    isOpen,
    shift,
    saving = false,
    onSave,
    onClose,
}: Props) => {
    const [date, setDate] = useState<Date | null>(null)
    const [reason, setReason] = useState('')
    const [error, setError] = useState<string | null>(null)

    useEffect(() => {
        if (!isOpen) return
        setDate(parseYmdLocal(shift?.businessDate) ?? startOfToday())
        setReason(shift?.businessDateReason ?? '')
        setError(null)
    }, [isOpen, shift?.businessDate, shift?.businessDateReason])

    const submit = async (clear: boolean) => {
        const clean = reason.trim()
        if (!clean) {
            setError('Enter why the business date is changing.')
            return
        }
        if (!clear && !date) {
            setError('Choose a business date, or clear the override.')
            return
        }
        if (!clear && date && date > startOfToday()) {
            setError('The business date cannot be in the future.')
            return
        }
        setError(null)
        try {
            await onSave({
                businessDate: clear ? null : toLocalYmd(date!),
                reason: clean,
            })
        } catch (err) {
            setError(
                err instanceof Error
                    ? err.message
                    : 'Unable to update the business date.',
            )
        }
    }

    const hasOverride = Boolean(shift?.businessDate)

    return (
        <Dialog
            isOpen={isOpen}
            width={520}
            aria={{ labelledby: 'pos-tx-settings-title' }}
            onClose={onClose}
            onRequestClose={onClose}
        >
            <h5 id="pos-tx-settings-title" className="mb-1">
                Transaction settings
            </h5>
            <p className="mb-4 text-sm text-gray-500 dark:text-gray-400">
                Set the business date for new sales on this register. Use this
                when encoding forgotten sales. Posted receipts need a supervisor
                date correction instead.
            </p>

            <div className="space-y-3">
                <div>
                    <label className="mb-1 block text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">
                        Business date for new sales
                    </label>
                    <DatePicker
                        size="sm"
                        value={date}
                        maxDate={startOfToday()}
                        clearable={false}
                        onChange={(value) => setDate(value)}
                    />
                    <p className="mt-1 text-xs text-gray-500">
                        {hasOverride
                            ? `Override active: ${shift?.businessDate}`
                            : 'No override — new sales use today.'}
                    </p>
                </div>

                <div>
                    <label
                        htmlFor="pos-tx-settings-reason"
                        className="mb-1 block text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400"
                    >
                        Reason
                    </label>
                    <Input
                        id="pos-tx-settings-reason"
                        placeholder="Why is the business date set or cleared?"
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

            <div className="mt-5 flex flex-wrap justify-end gap-2">
                <Button size="sm" disabled={saving} onClick={onClose}>
                    Cancel
                </Button>
                {hasOverride ? (
                    <Button
                        size="sm"
                        loading={saving}
                        disabled={saving}
                        onClick={() => void submit(true)}
                    >
                        Use today
                    </Button>
                ) : null}
                <Button
                    size="sm"
                    variant="solid"
                    loading={saving}
                    disabled={saving}
                    onClick={() => void submit(false)}
                >
                    Save
                </Button>
            </div>
        </Dialog>
    )
}

export default POSTransactionSettingsDialog
