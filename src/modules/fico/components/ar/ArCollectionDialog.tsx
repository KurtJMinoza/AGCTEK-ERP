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
    type ArCollectionReference,
    type ArOpenItemRow,
} from '../../services/accountsReceivableService'
import { formatFicoDate } from '../ficoTableUi'
import { formatMoney } from '../journal/journalUi'
import {
    arAmount,
    isMarketplaceReceivableOpenItem,
    isOrdinaryReceivableOpenItem,
} from './arUtils'

export type ArCollectionCustomerOption = {
    customerId: string
    label: string
    currencyCode: string
}

type AllocationDraft = {
    openItemId: string
    amount: string
}

type Props = {
    companyId: string
    open: boolean
    customers: ArCollectionCustomerOption[]
    customerId?: string
    currencyCode: string
    onClose: () => void
    onSuccess: () => void
}

const readFileAsBase64 = (file: File) =>
    new Promise<{ contentBase64: string; mimeType: string }>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => {
            const result = String(reader.result ?? '')
            const comma = result.indexOf(',')
            resolve({
                contentBase64: comma >= 0 ? result.slice(comma + 1) : result,
                mimeType: file.type || 'application/octet-stream',
            })
        }
        reader.onerror = () => reject(new Error('Unable to read attachment'))
        reader.readAsDataURL(file)
    })

const ArCollectionDialog = ({
    companyId,
    open,
    customers,
    customerId: initialCustomerId,
    currencyCode: defaultCurrency,
    onClose,
    onSuccess,
}: Props) => {
    const [customerId, setCustomerId] = useState(initialCustomerId ?? '')
    const [collectionDate, setCollectionDate] = useState<Date | null>(new Date())
    const [postingDate, setPostingDate] = useState<Date | null>(new Date())
    const [paymentMethodCode, setPaymentMethodCode] = useState('CASH')
    const [treasuryAccountId, setTreasuryAccountId] = useState('')
    const [bankAccountId, setBankAccountId] = useState('')
    const [totalAmount, setTotalAmount] = useState('')
    const [paymentReference, setPaymentReference] = useState('')
    const [remarks, setRemarks] = useState('')
    const [attachmentFile, setAttachmentFile] = useState<File | null>(null)
    const [allocations, setAllocations] = useState<AllocationDraft[]>([])
    const [invoices, setInvoices] = useState<ArOpenItemRow[]>([])
    const [marketplaceReceivables, setMarketplaceReceivables] = useState<ArOpenItemRow[]>([])
    const [reference, setReference] = useState<ArCollectionReference | null>(null)
    const [loading, setLoading] = useState(false)
    const [error, setError] = useState('')

    const selectedCustomer = customers.find((c) => c.customerId === customerId)
    const currencyCode = selectedCustomer?.currencyCode || defaultCurrency

    useEffect(() => {
        if (!open) return
        setCustomerId(initialCustomerId ?? '')
        setCollectionDate(new Date())
        setPostingDate(new Date())
        setPaymentMethodCode('CASH')
        setTreasuryAccountId('')
        setBankAccountId('')
        setTotalAmount('')
        setPaymentReference('')
        setRemarks('')
        setAttachmentFile(null)
        setAllocations([])
        setError('')
        void accountsReceivableService
            .fetchCollectionReference(companyId)
            .then(setReference)
            .catch(() => setReference(null))
    }, [open, companyId, initialCustomerId])

    useEffect(() => {
        if (!open || !customerId) {
            setInvoices([])
            setMarketplaceReceivables([])
            setAllocations([])
            return
        }
        void accountsReceivableService
            .fetchOpenItems(companyId, false, undefined, customerId)
            .then((rows) => {
                const allReceivables = rows.filter((row) =>
                    isOrdinaryReceivableOpenItem(row) ||
                    isMarketplaceReceivableOpenItem(row),
                )
                const marketplaceItems = allReceivables.filter(isMarketplaceReceivableOpenItem)
                const receivable = allReceivables
                    .filter(isOrdinaryReceivableOpenItem)
                    .slice()
                    .sort((a, b) => {
                        const aDue = a.dueDate ? new Date(a.dueDate).getTime() : Number.MAX_SAFE_INTEGER
                        const bDue = b.dueDate ? new Date(b.dueDate).getTime() : Number.MAX_SAFE_INTEGER
                        return aDue - bDue
                    })
                setInvoices(receivable)
                setMarketplaceReceivables(marketplaceItems)
                setAllocations(
                    receivable.map((row) => ({ openItemId: row.id, amount: '' })),
                )
            })
            .catch(() => {
                setInvoices([])
                setMarketplaceReceivables([])
                setAllocations([])
            })
    }, [open, companyId, customerId])

    const allocatedTotal = useMemo(
        () =>
            allocations.reduce((sum, row) => sum + (Number(row.amount) || 0), 0),
        [allocations],
    )
    const collectionTotal = Number(totalAmount) || 0
    const unallocated = Math.max(0, collectionTotal - allocatedTotal)
    const allocationExceedsCollection = allocatedTotal > collectionTotal
    const marketplaceOnlyCustomer = marketplaceReceivables.length > 0 && invoices.length === 0

    const setAllocationAmount = (openItemId: string, amount: string) => {
        setAllocations((prev) =>
            prev.map((row) =>
                row.openItemId === openItemId ? { ...row, amount } : row,
            ),
        )
    }

    const applyOldestDueFirst = () => {
        let remaining = collectionTotal
        if (!(remaining > 0)) {
            setError('Enter the collection amount before suggesting allocations.')
            return
        }
        setAllocations(
            invoices.map((invoice) => {
                if (!(remaining > 0)) {
                    return { openItemId: invoice.id, amount: '' }
                }
                const open = arAmount(invoice.openAmount)
                const apply = Math.min(open, remaining)
                remaining = Number((remaining - apply).toFixed(4))
                return {
                    openItemId: invoice.id,
                    amount: apply > 0 ? String(apply) : '',
                }
            }),
        )
        setError('')
    }

    const clearAllocations = () => {
        setAllocations(invoices.map((row) => ({ openItemId: row.id, amount: '' })))
    }

    const submit = async () => {
        if (!customerId) {
            setError('Select a customer.')
            return
        }
        if (marketplaceOnlyCustomer) {
            setError('This customer has marketplace receivables. Record the actual payout from the E-Commerce Sales transaction; ordinary customer collections cannot clear marketplace AR.')
            return
        }
        if (!collectionDate || !postingDate) {
            setError('Collection and posting dates are required.')
            return
        }
        if (!(collectionTotal > 0)) {
            setError('Enter a positive collection amount.')
            return
        }
        if (allocationExceedsCollection) {
            setError('Allocated amount cannot exceed the collection amount.')
            return
        }
        for (const draft of allocations) {
            const amt = Number(draft.amount) || 0
            if (!(amt > 0)) continue
            const invoice = invoices.find((row) => row.id === draft.openItemId)
            if (!invoice) continue
            if (amt - arAmount(invoice.openAmount) > 0.0001) {
                setError('An allocation exceeds the outstanding invoice balance.')
                return
            }
        }

        setLoading(true)
        setError('')
        try {
            const attachment = attachmentFile
                ? {
                      fileName: attachmentFile.name,
                      ...(await readFileAsBase64(attachmentFile)),
                      documentType: 'RECEIPT',
                  }
                : undefined
            await accountsReceivableService.postCollection({
                companyId,
                customerId,
                paymentDate: dayjs(collectionDate).format('YYYY-MM-DD'),
                postingDate: dayjs(postingDate).format('YYYY-MM-DD'),
                currencyCode,
                totalAmount: collectionTotal,
                paymentMethodCode: paymentMethodCode || undefined,
                treasuryAccountId: treasuryAccountId || undefined,
                bankAccountId: bankAccountId || undefined,
                paymentReference: paymentReference.trim() || undefined,
                remarks: remarks.trim() || undefined,
                allocations: allocations
                    .filter((row) => Number(row.amount) > 0)
                    .map((row) => ({
                        openItemId: row.openItemId,
                        amount: Number(row.amount),
                    })),
                attachment,
            })
            onSuccess()
            onClose()
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Collection failed.')
        } finally {
            setLoading(false)
        }
    }

    return (
        <Dialog isOpen={open} width={920} onClose={onClose} onRequestClose={onClose}>
            <h4 className="mb-1 text-lg font-semibold heading-text">
                Record customer collection
            </h4>
            <p className="mb-4 text-sm text-gray-500">
                Posts through the existing AR collections API — Dr cash/bank, Cr AR.
            </p>
            {error ? (
                <Alert showIcon className="mb-3" type="danger">
                    {error}
                </Alert>
            ) : null}
            {marketplaceReceivables.length > 0 ? (
                <Alert showIcon className="mb-3" type="info">
                    Marketplace receivables are excluded from ordinary collection allocations. Record the actual payout from the E-Commerce Sales transaction to clear the marketplace AR with its confirmed fees and deductions.
                </Alert>
            ) : null}

            <div className="grid gap-3 md:grid-cols-2">
                <FormItem label="Customer" asterisk>
                    <select
                        className="w-full rounded-md border border-gray-200 bg-white px-3 py-2 text-sm dark:border-gray-600 dark:bg-gray-800"
                        value={customerId}
                        onChange={(e) => setCustomerId(e.target.value)}
                    >
                        <option value="">Choose customer…</option>
                        {customers.map((customer) => (
                            <option key={customer.customerId} value={customer.customerId}>
                                {customer.label}
                            </option>
                        ))}
                    </select>
                </FormItem>
                <FormItem label={`Collection amount (${currencyCode})`} asterisk>
                    <Input
                        size="sm"
                        type="number"
                        min={0}
                        step="0.01"
                        value={totalAmount}
                        onChange={(e) => setTotalAmount(e.target.value)}
                    />
                </FormItem>
                <FormItem label="Collection date" asterisk>
                    <DatePicker
                        size="sm"
                        value={collectionDate}
                        onChange={(d) => setCollectionDate(d)}
                    />
                </FormItem>
                <FormItem label="Posting date" asterisk>
                    <DatePicker
                        size="sm"
                        value={postingDate}
                        onChange={(d) => setPostingDate(d)}
                    />
                </FormItem>
                <FormItem label="Payment method" asterisk>
                    <select
                        className="w-full rounded-md border border-gray-200 bg-white px-3 py-2 text-sm dark:border-gray-600 dark:bg-gray-800"
                        value={paymentMethodCode}
                        onChange={(e) => setPaymentMethodCode(e.target.value)}
                    >
                        {(reference?.paymentMethods ?? [{ code: 'CASH', label: 'Cash' }]).map(
                            (method) => (
                                <option key={method.code} value={method.code}>
                                    {method.label}
                                </option>
                            ),
                        )}
                    </select>
                </FormItem>
                <FormItem label="Treasury account">
                    <select
                        className="w-full rounded-md border border-gray-200 bg-white px-3 py-2 text-sm dark:border-gray-600 dark:bg-gray-800"
                        value={treasuryAccountId}
                        onChange={(e) => {
                            setTreasuryAccountId(e.target.value)
                            if (e.target.value) setBankAccountId('')
                        }}
                    >
                        <option value="">— Auto by payment method —</option>
                        {(reference?.treasuryAccounts ?? []).map((account) => (
                            <option key={account.id} value={account.id}>
                                {account.accountCode} · {account.accountName}
                            </option>
                        ))}
                    </select>
                </FormItem>
                <FormItem label="Cash / bank G/L (optional override)">
                    <select
                        className="w-full rounded-md border border-gray-200 bg-white px-3 py-2 text-sm dark:border-gray-600 dark:bg-gray-800"
                        value={bankAccountId}
                        onChange={(e) => {
                            setBankAccountId(e.target.value)
                            if (e.target.value) setTreasuryAccountId('')
                        }}
                    >
                        <option value="">— Use determination / treasury —</option>
                        {(reference?.bankGlAccounts ?? []).map((account) => (
                            <option key={account.id} value={account.id}>
                                {account.accountCode} · {account.accountName}
                            </option>
                        ))}
                    </select>
                </FormItem>
                <FormItem label="External reference">
                    <Input
                        size="sm"
                        value={paymentReference}
                        onChange={(e) => setPaymentReference(e.target.value)}
                    />
                </FormItem>
                <FormItem label="Remarks" className="md:col-span-2">
                    <Input
                        size="sm"
                        value={remarks}
                        onChange={(e) => setRemarks(e.target.value)}
                    />
                </FormItem>
                <FormItem label="Supporting attachment" className="md:col-span-2">
                    <input
                        type="file"
                        className="block w-full text-sm text-gray-600"
                        onChange={(e) => setAttachmentFile(e.target.files?.[0] ?? null)}
                    />
                </FormItem>
            </div>

            <div className="mt-5 rounded-lg border border-gray-200 p-3 dark:border-gray-700">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <div>
                        <h5 className="text-sm font-semibold">Invoice allocation</h5>
                        <p className="text-xs text-gray-500">
                            Oldest-due invoices listed first. Leave blank for unallocated
                            receipt.
                        </p>
                    </div>
                    <div className="flex gap-2">
                        <Button size="sm" variant="plain" onClick={clearAllocations}>
                            Clear
                        </Button>
                        <Button size="sm" variant="plain" onClick={applyOldestDueFirst}>
                            Oldest-due first
                        </Button>
                    </div>
                </div>
                <div className="max-h-72 overflow-auto">
                    <table className="min-w-full text-left text-xs">
                        <thead className="sticky top-0 bg-gray-50 text-gray-500 dark:bg-gray-900">
                            <tr>
                                <th className="px-2 py-2">Invoice</th>
                                <th className="px-2 py-2">Invoice date</th>
                                <th className="px-2 py-2">Due date</th>
                                <th className="px-2 py-2 text-right">Original</th>
                                <th className="px-2 py-2 text-right">Outstanding</th>
                                <th className="px-2 py-2 text-right">Allocate</th>
                                <th className="px-2 py-2 text-right">Remaining</th>
                            </tr>
                        </thead>
                        <tbody>
                            {!customerId ? (
                                <tr>
                                    <td
                                        colSpan={7}
                                        className="px-2 py-6 text-center text-gray-500"
                                    >
                                        Select a customer to load outstanding invoices.
                                    </td>
                                </tr>
                            ) : null}
                            {customerId && !invoices.length ? (
                                <tr>
                                    <td
                                        colSpan={7}
                                        className="px-2 py-6 text-center text-gray-500"
                                    >
                                        {marketplaceOnlyCustomer
                                            ? 'Only marketplace receivables are open. Record the payout from the related E-Commerce Sales transaction.'
                                            : 'No open receivable invoices for this customer.'}
                                    </td>
                                </tr>
                            ) : null}
                            {invoices.map((invoice) => {
                                const draft = allocations.find(
                                    (row) => row.openItemId === invoice.id,
                                )
                                const allocated = Number(draft?.amount) || 0
                                const remaining = Math.max(
                                    0,
                                    arAmount(invoice.openAmount) - allocated,
                                )
                                return (
                                    <tr
                                        key={invoice.id}
                                        className="border-t border-gray-100 dark:border-gray-800"
                                    >
                                        <td className="px-2 py-2 font-mono">
                                            {invoice.document?.referenceNumber ??
                                                invoice.id.slice(-8)}
                                        </td>
                                        <td className="px-2 py-2">
                                            {formatFicoDate(
                                                invoice.document?.documentDate ??
                                                    invoice.baselineDate,
                                            )}
                                        </td>
                                        <td className="px-2 py-2">
                                            {formatFicoDate(invoice.dueDate)}
                                        </td>
                                        <td className="px-2 py-2 text-right tabular-nums">
                                            {formatMoney(
                                                currencyCode,
                                                String(invoice.originalAmount ?? invoice.openAmount),
                                            )}
                                        </td>
                                        <td className="px-2 py-2 text-right tabular-nums">
                                            {formatMoney(
                                                currencyCode,
                                                String(invoice.openAmount),
                                            )}
                                        </td>
                                        <td className="px-2 py-2 text-right">
                                            <Input
                                                size="sm"
                                                type="number"
                                                min={0}
                                                step="0.01"
                                                className="ml-auto max-w-[110px]"
                                                value={draft?.amount ?? ''}
                                                onChange={(e) =>
                                                    setAllocationAmount(
                                                        invoice.id,
                                                        e.target.value,
                                                    )
                                                }
                                            />
                                        </td>
                                        <td className="px-2 py-2 text-right tabular-nums">
                                            {formatMoney(currencyCode, String(remaining))}
                                        </td>
                                    </tr>
                                )
                            })}
                        </tbody>
                    </table>
                </div>
                <div className="mt-3 grid gap-2 rounded-md bg-gray-50 p-3 text-xs dark:bg-gray-900/40 sm:grid-cols-3">
                    <div>
                        Collection{' '}
                        <span className="font-semibold tabular-nums">
                            {formatMoney(currencyCode, String(collectionTotal))}
                        </span>
                    </div>
                    <div>
                        Allocated{' '}
                        <span className="font-semibold tabular-nums">
                            {formatMoney(currencyCode, String(allocatedTotal))}
                        </span>
                    </div>
                    <div>
                        Unallocated{' '}
                        <span className="font-semibold tabular-nums">
                            {formatMoney(currencyCode, String(unallocated))}
                        </span>
                    </div>
                </div>
                {allocationExceedsCollection && (
                    <p role="alert" className="mt-2 text-xs font-medium text-red-600">
                        Allocated total exceeds the collection by {formatMoney(currencyCode, String(allocatedTotal - collectionTotal))}. Reduce invoice allocations before posting.
                    </p>
                )}
            </div>

            <div className="mt-6 flex justify-end gap-2">
                <Button size="sm" variant="plain" disabled={loading} onClick={onClose}>
                    Cancel
                </Button>
                <Button size="sm" variant="solid" loading={loading} disabled={loading || allocationExceedsCollection || marketplaceOnlyCustomer} onClick={submit}>
                    Post collection
                </Button>
            </div>
        </Dialog>
    )
}

export default ArCollectionDialog
