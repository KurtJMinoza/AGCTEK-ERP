'use client'

import { useEffect, useMemo, useState } from 'react'
import Dialog from '@/components/ui/Dialog'
import Button from '@/components/ui/Button'
import Input from '@/components/ui/Input'
import Notification from '@/components/ui/Notification'
import toast from '@/components/ui/toast'
import {
    POS_TENDER_METHODS,
    type PosTenderInput,
    type PosTenderMethod,
} from '../types/pos.schema'
import {
    applyPosPaymentCorrection,
    newIdempotencyKey,
    previewPosPaymentCorrection,
    type PosPaymentCorrectionPreview,
    type PosReceipt,
} from '../services/posService'
import { listPaymentMethods } from '../services/posPaymentMethodService'

type TargetStatus = 'UNPAID' | 'PARTIALLY_PAID' | 'PAID'

type TenderRow = {
    method: PosTenderMethod
    amount: string
    tenderAmount: string
    referenceNumber: string
    bankName: string
    transactionDate: string
}

type Props = {
    isOpen: boolean
    receipt: PosReceipt | null
    posSessionId?: string | null
    saving?: boolean
    onClose: () => void
    onCorrect: (result: Awaited<ReturnType<typeof applyPosPaymentCorrection>>) => Promise<void>
    formatPrice: (value: number) => string
}

const FALLBACK_METHODS: PosTenderMethod[] = [
    'CASH',
    'GCASH',
    'BANK_TRANSFER',
    'CARD',
    'CHEQUE',
]

const blankTender = (): TenderRow => ({
    method: 'CASH',
    amount: '',
    tenderAmount: '',
    referenceNumber: '',
    bankName: '',
    transactionDate: '',
})

const POSPaymentCorrectionDialog = ({
    isOpen,
    receipt,
    posSessionId,
    saving = false,
    onClose,
    onCorrect,
    formatPrice,
}: Props) => {
    const [target, setTarget] = useState<TargetStatus>('UNPAID')
    const [reason, setReason] = useState('')
    const [rows, setRows] = useState<TenderRow[]>([blankTender()])
    const [methods, setMethods] = useState<PosTenderMethod[]>(FALLBACK_METHODS)
    const [preview, setPreview] = useState<PosPaymentCorrectionPreview | null>(null)
    const [loadingPreview, setLoadingPreview] = useState(false)
    const [submitting, setSubmitting] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const [idempotencyKey, setIdempotencyKey] = useState('')

    useEffect(() => {
        if (!isOpen || !receipt) return
        setTarget(
            Number(receipt.outstandingBalance ?? 0) > 0.005
                ? Number(receipt.outstandingBalance ?? 0) < receipt.total - 0.005
                    ? 'PARTIALLY_PAID'
                    : 'UNPAID'
                : 'PAID',
        )
        setReason('')
        setRows([blankTender()])
        setPreview(null)
        setError(null)
        setIdempotencyKey(newIdempotencyKey('pos-payment-correction'))
        listPaymentMethods(true)
            .then((items) => {
                const codes = items
                    .map((item) => item.code)
                    .filter(
                        (code): code is PosTenderMethod =>
                            POS_TENDER_METHODS.includes(
                                code as PosTenderMethod,
                            ) && code !== 'SALARY_LOAN',
                    )
                if (codes.length) setMethods(codes)
            })
            .catch(() => {})
    }, [isOpen, receipt])

    const amount = useMemo(
        () => rows.reduce((sum, row) => sum + Number(row.amount || 0), 0),
        [rows],
    )

    const updateRow = (index: number, patch: Partial<TenderRow>) => {
        setRows((current) =>
            current.map((row, rowIndex) =>
                rowIndex === index ? { ...row, ...patch } : row,
            ),
        )
        setPreview(null)
    }

    const buildTenders = (): PosTenderInput[] =>
        rows
            .filter((row) => Number(row.amount) > 0)
            .map((row) => ({
                method: row.method,
                amount: Number(row.amount),
                tenderAmount:
                    row.method === 'CASH'
                        ? Number(row.tenderAmount || row.amount)
                        : undefined,
                referenceNumber: row.referenceNumber.trim() || undefined,
                bankName: row.bankName.trim() || undefined,
                transactionDate: row.transactionDate || undefined,
            }))

    const request = () => ({
        targetPaymentStatus: target,
        reason: reason.trim(),
        tenders: target === 'UNPAID' ? [] : buildTenders(),
        posSessionId: posSessionId ?? receipt?.posSessionId ?? undefined,
        idempotencyKey,
    })

    const loadPreview = async () => {
        if (!receipt) return
        if (!reason.trim()) {
            setError('Enter the correction reason before previewing.')
            return
        }
        setLoadingPreview(true)
        setError(null)
        try {
            setPreview(await previewPosPaymentCorrection(receipt.salesOrderId, request()))
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Unable to preview correction.')
        } finally {
            setLoadingPreview(false)
        }
    }

    const confirm = async () => {
        if (!receipt || !preview) return
        setError(null)
        setSubmitting(true)
        try {
            const result = await applyPosPaymentCorrection(receipt.salesOrderId, request())
            toast.push(
                <Notification type="success" title="Payment corrected" closable>
                    {result.paymentStatus} · {formatPrice(result.paidAmount)} paid · {formatPrice(result.outstandingBalance)} outstanding
                </Notification>,
                { placement: 'top-end' },
            )
            await onCorrect(result)
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Unable to apply correction.')
        } finally {
            setSubmitting(false)
        }
    }

    if (!receipt) return null

    return (
        <Dialog
            isOpen={isOpen}
            width={760}
            aria={{ labelledby: 'pos-payment-correction-title' }}
            onClose={onClose}
            onRequestClose={onClose}
        >
            <h5 id="pos-payment-correction-title" className="mb-1">Correct payment</h5>
            <p className="mb-4 text-sm text-gray-500 dark:text-gray-400">
                {receipt.receiptNumber} · {formatPrice(receipt.total)} · original sale and revenue remain unchanged
            </p>

            <div className="space-y-4">
                <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
                    This is an accounting correction, not a refund. Posted journals are preserved and a linked adjustment journal will be created.
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                        <label className="mb-1 block text-xs font-semibold uppercase text-gray-500">Corrected payment status</label>
                        <select
                            className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm dark:border-gray-600 dark:bg-gray-800"
                            value={target}
                            onChange={(event) => {
                                setTarget(event.target.value as TargetStatus)
                                setPreview(null)
                            }}
                        >
                            <option value="UNPAID">Unpaid</option>
                            <option value="PARTIALLY_PAID">Partially paid</option>
                            <option value="PAID">Paid</option>
                        </select>
                    </div>
                    <div>
                        <label className="mb-1 block text-xs font-semibold uppercase text-gray-500">Correction reason</label>
                        <Input value={reason} maxLength={500} onChange={(event) => { setReason(event.target.value); setPreview(null) }} placeholder="Why is the payment record wrong?" />
                    </div>
                </div>

                {target !== 'UNPAID' ? (
                    <div className="space-y-3 rounded-xl border border-gray-200 p-3 dark:border-gray-700">
                        <div className="flex items-center justify-between">
                            <div>
                                <div className="text-xs font-semibold uppercase text-gray-500">Actual replacement tender(s)</div>
                                <div className="text-xs text-gray-500">Use verified payment evidence. Split allocations are supported.</div>
                            </div>
                            <Button size="xs" onClick={() => setRows((current) => [...current, blankTender()])}>Add tender</Button>
                        </div>
                        {rows.map((row, index) => (
                            <div key={index} className="grid gap-2 rounded-lg bg-gray-50 p-2 dark:bg-gray-800/60 sm:grid-cols-[1fr_1fr_1fr_auto]">
                                <select
                                    className="rounded-lg border border-gray-300 bg-white px-2 py-2 text-sm dark:border-gray-600 dark:bg-gray-800"
                                    value={row.method}
                                    onChange={(event) => updateRow(index, { method: event.target.value as PosTenderMethod })}
                                >
                                    {methods.map((method) => <option key={method} value={method}>{method}</option>)}
                                </select>
                                <Input type="number" min="0.01" step="0.01" value={row.amount} onChange={(event) => updateRow(index, { amount: event.target.value })} placeholder="Applied amount" />
                                <Input value={row.referenceNumber} onChange={(event) => updateRow(index, { referenceNumber: event.target.value })} placeholder="Reference (if required)" />
                                <Button size="xs" variant="plain" disabled={rows.length === 1} onClick={() => setRows((current) => current.filter((_, rowIndex) => rowIndex !== index))}>Remove</Button>
                                {row.method === 'CASH' ? <Input className="sm:col-span-2" type="number" min={row.amount || '0'} step="0.01" value={row.tenderAmount} onChange={(event) => updateRow(index, { tenderAmount: event.target.value })} placeholder="Cash received (optional if exact)" /> : null}
                                {row.method === 'BANK_TRANSFER' ? <>
                                    <Input value={row.bankName} onChange={(event) => updateRow(index, { bankName: event.target.value })} placeholder="Bank name" />
                                    <Input type="date" value={row.transactionDate} onChange={(event) => updateRow(index, { transactionDate: event.target.value })} />
                                </> : null}
                            </div>
                        ))}
                        <div className="text-right text-sm font-semibold">Replacement paid amount: {formatPrice(amount)}</div>
                    </div>
                ) : null}

                {preview ? (
                    <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-4 dark:border-emerald-500/30 dark:bg-emerald-500/10">
                        <div className="mb-2 text-xs font-bold uppercase tracking-wide text-emerald-700 dark:text-emerald-300">Financial impact preview</div>
                        <div className="grid gap-2 text-sm sm:grid-cols-3">
                            <div>Current: <strong>{preview.current.paymentStatus}</strong><br />Paid {formatPrice(preview.current.paidAmount)}<br />AR {formatPrice(preview.current.outstandingBalance)}</div>
                            <div>After: <strong>{preview.proposed.paymentStatus}</strong><br />Paid {formatPrice(preview.proposed.paidAmount)}<br />AR {formatPrice(preview.proposed.outstandingBalance)}</div>
                            <div>Adjustment journal<br /><strong>{preview.adjustment.lines.length} line(s)</strong><br />Revenue / inventory unchanged</div>
                        </div>
                        <div className="mt-3 space-y-1 border-t border-emerald-200 pt-2 text-xs dark:border-emerald-500/30">
                            {preview.adjustment.lines.map((line, index) => <div key={`${line.glAccountId}-${index}`} className="flex justify-between gap-3"><span>{line.description} · {line.glAccountId}</span><span>{line.debit !== '0' ? `Dr ${formatPrice(Number(line.debit))}` : `Cr ${formatPrice(Number(line.credit))}`}</span></div>)}
                        </div>
                        {preview.requiresApproval ? <div className="mt-3 text-xs font-semibold text-amber-700 dark:text-amber-300">Administrator approval is required at confirmation.</div> : null}
                    </div>
                ) : null}

                {error ? <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300">{error}</div> : null}
            </div>

            <div className="mt-5 flex justify-end gap-2">
                <Button size="sm" onClick={onClose} disabled={saving || loadingPreview || submitting}>Cancel</Button>
                {!preview ? <Button size="sm" variant="solid" loading={loadingPreview} onClick={() => void loadPreview()}>Preview correction</Button> : <Button size="sm" variant="solid" loading={saving || submitting} onClick={() => void confirm()}>Confirm correction</Button>}
            </div>
        </Dialog>
    )
}

export default POSPaymentCorrectionDialog
