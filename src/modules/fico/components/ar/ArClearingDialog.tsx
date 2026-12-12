'use client'

import { useEffect, useMemo, useState } from 'react'
import dayjs from 'dayjs'
import Dialog from '@/components/ui/Dialog'
import Button from '@/components/ui/Button'
import Input from '@/components/ui/Input'
import DatePicker from '@/components/ui/DatePicker'
import { FormItem } from '@/components/ui/Form'
import Alert from '@/components/ui/Alert'
import {
    accountsReceivableService,
    type ArOpenItemRow,
} from '../../services/accountsReceivableService'
import {
    arAmount,
    isCustomerCreditOpenItem,
    isOrdinaryReceivableOpenItem,
} from './arUtils'

export type ArClearingCustomerOption = {
    customerId: string
    label: string
    currencyCode: string
}

type Props = {
    companyId: string
    open: boolean
    customers: ArClearingCustomerOption[]
    customerId?: string
    customerLabel?: string
    currencyCode: string
    openItems?: ArOpenItemRow[]
    debitItemId?: string
    creditItemId?: string
    onClose: () => void
    onSuccess: () => void
}

const ArClearingDialog = ({
    companyId,
    open,
    customers,
    customerId: initialCustomerId,
    customerLabel: initialCustomerLabel,
    currencyCode: defaultCurrency,
    openItems: openItemsProp,
    debitItemId: initialDebitId,
    creditItemId: initialCreditId,
    onClose,
    onSuccess,
}: Props) => {
    const [clearingDate, setClearingDate] = useState<Date | null>(new Date())
    const [reference, setReference] = useState('')
    const [reasonCode, setReasonCode] = useState<'CREDIT_MEMO' | 'WRITE_OFF' | 'AUTHORIZED_ADJUSTMENT'>('AUTHORIZED_ADJUSTMENT')
    const [reasonDetail, setReasonDetail] = useState('')
    const [customerId, setCustomerId] = useState(initialCustomerId ?? '')
    const [debitItemId, setDebitItemId] = useState(initialDebitId ?? '')
    const [creditItemId, setCreditItemId] = useState(initialCreditId ?? '')
    const [amount, setAmount] = useState('')
    const [loading, setLoading] = useState(false)
    const [error, setError] = useState('')
    const [openItems, setOpenItems] = useState<ArOpenItemRow[]>(openItemsProp ?? [])

    const selectedCustomer = useMemo(
        () => customers.find((c) => c.customerId === customerId) ?? null,
        [customers, customerId],
    )
    const currencyCode = selectedCustomer?.currencyCode || defaultCurrency
    const customerLabel =
        selectedCustomer?.label ||
        initialCustomerLabel ||
        'Select a customer'

    useEffect(() => {
        if (!open) return
        setCustomerId(initialCustomerId ?? '')
        setDebitItemId(initialDebitId ?? '')
        setCreditItemId(initialCreditId ?? '')
        setAmount('')
        setReference('')
        setReasonCode('AUTHORIZED_ADJUSTMENT')
        setReasonDetail('')
        setError('')
        setClearingDate(new Date())
    }, [open, initialCustomerId, initialDebitId, initialCreditId])

    useEffect(() => {
        if (!open || !customerId) {
            setOpenItems([])
            return
        }
        void accountsReceivableService
            .fetchOpenItems(companyId, false, undefined, customerId)
            .then(setOpenItems)
            .catch(() =>
                setOpenItems(
                    (openItemsProp ?? []).filter((row) => row.customerId === customerId),
                ),
            )
    }, [open, companyId, customerId, openItemsProp])

    const debitOptions = useMemo(
        () => openItems.filter(isOrdinaryReceivableOpenItem),
        [openItems],
    )
    const creditOptions = useMemo(
        () => openItems.filter(isCustomerCreditOpenItem),
        [openItems],
    )

    useEffect(() => {
        if (!debitItemId || !creditItemId || amount) return
        const debit = openItems.find((r) => r.id === debitItemId)
        const credit = openItems.find((r) => r.id === creditItemId)
        if (!debit || !credit) return
        const suggested = Math.min(
            arAmount(debit.openAmount),
            arAmount(credit.openAmount),
        )
        if (suggested > 0) setAmount(String(suggested))
    }, [debitItemId, creditItemId, openItems, amount])

    const preview = useMemo(() => {
        const debit = openItems.find((r) => r.id === debitItemId)
        const credit = openItems.find((r) => r.id === creditItemId)
        const amt = Number(amount)
        if (!debit || !credit || !(amt > 0)) return null
        return {
            debitRemaining: Math.max(0, arAmount(debit.openAmount) - amt),
            creditRemaining: Math.max(0, arAmount(credit.openAmount) - amt),
        }
    }, [openItems, debitItemId, creditItemId, amount])

    const submit = async () => {
        if (!customerId) {
            setError('Select a customer.')
            return
        }
        if (!clearingDate) {
            setError('Clearing date is required.')
            return
        }
        const amt = Number(amount)
        if (!(amt > 0)) {
            setError('Enter a positive clearing amount.')
            return
        }
        if (!debitItemId || !creditItemId) {
            setError(
                'Select both a receivable (invoice) and a credit (memo / advance / unapplied).',
            )
            return
        }
        if (reasonCode !== 'CREDIT_MEMO' && !reasonDetail.trim()) {
            setError('Enter the approved adjustment or write-off reason.')
            return
        }
        setLoading(true)
        setError('')
        try {
            await accountsReceivableService.postClearing({
                companyId,
                customerId,
                clearingDate: dayjs(clearingDate).format('YYYY-MM-DD'),
                currencyCode,
                reasonCode,
                reasonDetail: reasonDetail.trim() || undefined,
                reference: reference.trim() || undefined,
                allocations: [
                    {
                        debitOpenItemId: debitItemId,
                        creditOpenItemId: creditItemId,
                        amount: amt,
                    },
                ],
            })
            onSuccess()
            onClose()
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Clearing failed.')
        } finally {
            setLoading(false)
        }
    }

    const labelFor = (row: ArOpenItemRow) => {
        const ref = row.document?.referenceNumber ?? row.id.slice(-8)
        return `${row.itemType} · ${ref} · ${arAmount(row.openAmount).toFixed(2)}`
    }

    return (
        <Dialog isOpen={open} width={560} onClose={onClose} onRequestClose={onClose}>
            <h4 className="mb-1 text-lg font-semibold heading-text">Post AR clearing</h4>
            <p className="mb-4 text-sm text-gray-500">{customerLabel}</p>
            {error ? (
                <Alert showIcon className="mb-3" type="danger">
                    {error}
                </Alert>
            ) : null}
            <div className="space-y-3">
                <FormItem label="Customer" asterisk>
                    <select
                        className="w-full rounded-md border border-gray-200 bg-white px-3 py-2 text-sm dark:border-gray-600 dark:bg-gray-800"
                        value={customerId}
                        onChange={(e) => {
                            setCustomerId(e.target.value)
                            setDebitItemId('')
                            setCreditItemId('')
                            setAmount('')
                        }}
                    >
                        <option value="">Choose customer…</option>
                        {customers.map((customer) => (
                            <option
                                key={customer.customerId}
                                value={customer.customerId}
                            >
                                {customer.label}
                            </option>
                        ))}
                    </select>
                </FormItem>
                <FormItem label="Clearing date" asterisk>
                    <DatePicker
                        size="sm"
                        value={clearingDate}
                        onChange={(d) => setClearingDate(d)}
                    />
                </FormItem>
                <FormItem label="Reference">
                    <Input
                        size="sm"
                        value={reference}
                        onChange={(e) => setReference(e.target.value)}
                    />
                </FormItem>
                <FormItem label="Clearing reason" asterisk>
                    <select
                        className="w-full rounded-md border border-gray-200 bg-white px-3 py-2 text-sm dark:border-gray-600 dark:bg-gray-800"
                        value={reasonCode}
                        onChange={(event) => setReasonCode(event.target.value as typeof reasonCode)}
                    >
                        <option value="CREDIT_MEMO">Credit memo</option>
                        <option value="WRITE_OFF">Write off</option>
                        <option value="AUTHORIZED_ADJUSTMENT">Authorized adjustment</option>
                    </select>
                </FormItem>
                <FormItem label="Reason details" asterisk={reasonCode !== 'CREDIT_MEMO'}>
                    <Input size="sm" value={reasonDetail} onChange={(event) => setReasonDetail(event.target.value)} />
                </FormItem>
                <FormItem label="Debit item (invoice / receivable)" asterisk>
                    <select
                        className="w-full rounded-md border border-gray-200 bg-white px-3 py-2 text-sm dark:border-gray-600 dark:bg-gray-800"
                        value={debitItemId}
                        disabled={!customerId}
                        onChange={(e) => setDebitItemId(e.target.value)}
                    >
                        <option value="">Choose…</option>
                        {debitOptions.map((row) => (
                            <option key={row.id} value={row.id}>
                                {labelFor(row)}
                            </option>
                        ))}
                    </select>
                </FormItem>
                <FormItem
                    label="Credit item (credit memo / advance / unapplied)"
                    asterisk
                >
                    <select
                        className="w-full rounded-md border border-gray-200 bg-white px-3 py-2 text-sm dark:border-gray-600 dark:bg-gray-800"
                        value={creditItemId}
                        disabled={!customerId}
                        onChange={(e) => setCreditItemId(e.target.value)}
                    >
                        <option value="">Choose…</option>
                        {creditOptions.map((row) => (
                            <option key={row.id} value={row.id}>
                                {labelFor(row)}
                            </option>
                        ))}
                    </select>
                </FormItem>
                <FormItem label={`Amount (${currencyCode})`} asterisk>
                    <Input
                        size="sm"
                        type="number"
                        min={0}
                        step="0.01"
                        value={amount}
                        onChange={(e) => setAmount(e.target.value)}
                    />
                </FormItem>
                {preview ? (
                    <div className="rounded-md border border-gray-100 bg-gray-50 px-3 py-2 text-xs text-gray-600 dark:border-gray-700 dark:bg-gray-900/40 dark:text-gray-300">
                        <div>
                            Invoice remaining after clear:{' '}
                            <span className="tabular-nums font-medium">
                                {preview.debitRemaining.toFixed(2)}
                            </span>
                        </div>
                        <div>
                            Credit remaining after clear:{' '}
                            <span className="tabular-nums font-medium">
                                {preview.creditRemaining.toFixed(2)}
                            </span>
                        </div>
                    </div>
                ) : null}
            </div>
            <div className="mt-6 flex justify-end gap-2">
                <Button size="sm" variant="plain" disabled={loading} onClick={onClose}>
                    Cancel
                </Button>
                <Button size="sm" variant="solid" loading={loading} onClick={submit}>
                    Post clearing
                </Button>
            </div>
        </Dialog>
    )
}

export default ArClearingDialog
