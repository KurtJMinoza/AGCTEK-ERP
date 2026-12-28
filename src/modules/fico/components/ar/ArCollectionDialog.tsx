'use client'

import { useEffect, useMemo, useState } from 'react'
import dayjs from 'dayjs'
import { HiOutlineCash, HiOutlineDocumentText } from 'react-icons/hi'
import ArPostingForm, {
    PostingAttachment,
    PostingDateField,
    postingSelectProps,
    readFileAsBase64,
} from './ArPostingForm'
import Button from '@/components/ui/Button'
import Input from '@/components/ui/Input'
import Select from '@/components/ui/Select'
import { FormItem } from '@/components/ui/Form'
import Alert from '@/components/ui/Alert'
import {
    accountsReceivableService,
    type ArCollectionReference,
    type ArOpenItemRow,
} from '../../services/accountsReceivableService'
import { formatFicoDate } from '../ficoTableUi'
import { formatJournalMoney } from '../journal/journalUi'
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
    const [collectionDate, setCollectionDate] = useState<Date | null>(
        new Date(),
    )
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
    const [marketplaceReceivables, setMarketplaceReceivables] = useState<
        ArOpenItemRow[]
    >([])
    const [reference, setReference] = useState<ArCollectionReference | null>(
        null,
    )
    const [loading, setLoading] = useState(false)
    const [invoiceState, setInvoiceState] = useState<
        'loading' | 'ready' | 'failed'
    >('ready')
    const [retry, setRetry] = useState(0)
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
        let active = true
        setReference(null)
        void accountsReceivableService
            .fetchCollectionReference(companyId)
            .then((result) => {
                if (active) setReference(result)
            })
            .catch(() => {
                if (active) setReference(null)
            })
        return () => {
            active = false
        }
    }, [open, companyId, initialCustomerId])

    useEffect(() => {
        setInvoices([])
        setMarketplaceReceivables([])
        setAllocations([])
        if (!open || !customerId) {
            setInvoiceState('ready')
            return
        }
        let active = true
        setInvoiceState('loading')
        void accountsReceivableService
            .fetchOpenItems(companyId, false, undefined, customerId)
            .then((rows) => {
                if (!active) return
                setInvoiceState('ready')
                const allReceivables = rows.filter(
                    (row) =>
                        isOrdinaryReceivableOpenItem(row) ||
                        isMarketplaceReceivableOpenItem(row),
                )
                const marketplaceItems = allReceivables.filter(
                    isMarketplaceReceivableOpenItem,
                )
                const receivable = allReceivables
                    .filter(isOrdinaryReceivableOpenItem)
                    .slice()
                    .sort((a, b) => {
                        const aDue = a.dueDate
                            ? new Date(a.dueDate).getTime()
                            : Number.MAX_SAFE_INTEGER
                        const bDue = b.dueDate
                            ? new Date(b.dueDate).getTime()
                            : Number.MAX_SAFE_INTEGER
                        return aDue - bDue
                    })
                setInvoices(receivable)
                setMarketplaceReceivables(marketplaceItems)
                setAllocations(
                    receivable.map((row) => ({
                        openItemId: row.id,
                        amount: '',
                    })),
                )
            })
            .catch(() => {
                if (active) setInvoiceState('failed')
            })
        return () => {
            active = false
        }
    }, [open, companyId, customerId, retry])

    const allocatedTotal = useMemo(
        () =>
            allocations.reduce(
                (sum, row) => sum + Math.max(0, arAmount(row.amount)),
                0,
            ),
        [allocations],
    )
    const collectionTotal = Number(totalAmount) || 0
    const hasNegativeAllocation = allocations.some(
        (row) => Number(row.amount) < 0,
    )
    const unallocated = Math.max(0, collectionTotal - allocatedTotal)
    const allocationExceedsCollection = allocatedTotal > collectionTotal
    const marketplaceOnlyCustomer =
        marketplaceReceivables.length > 0 && invoices.length === 0

    const setAllocationAmount = (openItemId: string, amount: string) => {
        setError('')
        setAllocations((prev) =>
            prev.map((row) =>
                row.openItemId === openItemId ? { ...row, amount } : row,
            ),
        )
    }

    const applyOldestDueFirst = () => {
        let remaining = collectionTotal
        if (!(remaining > 0)) {
            setError(
                'Enter the collection amount before suggesting allocations.',
            )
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
        setError('')
        setAllocations(
            invoices.map((row) => ({ openItemId: row.id, amount: '' })),
        )
    }

    const submit = async () => {
        if (!customerId) {
            setError('Select a customer.')
            return
        }
        if (marketplaceOnlyCustomer) {
            setError(
                'This customer has marketplace receivables. Record the actual payout from the E-Commerce Sales transaction; ordinary customer collections cannot clear marketplace AR.',
            )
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
                setError(
                    'An allocation exceeds the outstanding invoice balance.',
                )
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

    const money = (value: number | string) =>
        formatJournalMoney(currencyCode, String(value))
    const methods = reference?.paymentMethods ?? [
        { code: 'CASH', label: 'Cash' },
    ]
    const accountLabel = (account: {
        accountCode: string
        accountName: string
    }) => `${account.accountCode} · ${account.accountName}`
    const totals = (
        <dl className="flex flex-wrap justify-between gap-x-3 gap-y-1 sm:gap-x-6">
            {[
                ['Collection', money(collectionTotal)],
                ['Allocated', money(allocatedTotal)],
                allocationExceedsCollection
                    ? ['Over by', money(allocatedTotal - collectionTotal)]
                    : ['Unallocated', money(unallocated)],
            ].map(([label, value]) => (
                <div key={label} className="min-w-0">
                    <dt className="text-xs text-gray-500 dark:text-gray-400">
                        {label}
                    </dt>
                    <dd
                        className={`break-words text-xs font-bold tabular-nums sm:text-sm ${label === 'Over by' ? 'text-red-600 dark:text-red-300' : label === 'Unallocated' ? 'text-primary-deep dark:text-blue-300' : 'heading-text'}`}
                    >
                        {value}
                    </dd>
                </div>
            ))}
        </dl>
    )

    return (
        <ArPostingForm
            open={open}
            width={980}
            title="Record customer collection"
            description="Record a payment and apply it to open invoices or leave it unallocated."
            icon={<HiOutlineCash />}
            loading={loading}
            disabled={
                hasNegativeAllocation ||
                allocationExceedsCollection ||
                marketplaceOnlyCustomer ||
                invoiceState !== 'ready'
            }
            error={
                hasNegativeAllocation
                    ? 'Invoice allocations cannot be negative.'
                    : allocationExceedsCollection
                      ? 'Allocated amounts exceed the payment. Reduce the allocations before posting.'
                      : error
            }
            confirmText="Post collection"
            onSubmit={submit}
            onClose={onClose}
            summary={totals}
        >
            <div className="grid gap-3 sm:grid-cols-2 sm:gap-x-4 lg:grid-cols-6 lg:[&>.form-item]:col-span-2">
                <FormItem
                    label="Customer"
                    htmlFor="receipt-customer"
                    asterisk
                    className="lg:!col-span-4"
                >
                    <Select
                        {...postingSelectProps}
                        inputId="receipt-customer"
                        placeholder="Search by name or customer number"
                        isClearable
                        value={selectedCustomer ?? null}
                        options={customers}
                        getOptionValue={(customer) => customer.customerId}
                        onChange={(customer) => {
                            setCustomerId(customer?.customerId ?? '')
                            setError('')
                        }}
                    />
                </FormItem>
                <FormItem
                    label={`Collection amount (${currencyCode})`}
                    htmlFor="receipt-total"
                    asterisk
                >
                    <Input
                        id="receipt-total"
                        size="sm"
                        type="number"
                        min={0}
                        step="0.01"
                        inputMode="decimal"
                        placeholder="0.00"
                        className="font-bold tabular-nums"
                        value={totalAmount}
                        onChange={(e) => {
                            setError('')
                            setTotalAmount(e.target.value)
                        }}
                    />
                </FormItem>
                <PostingDateField
                    id="receipt-date"
                    label="Collection date"
                    value={collectionDate}
                    onChange={setCollectionDate}
                />
                <PostingDateField
                    id="receipt-posting"
                    label="Posting date"
                    value={postingDate}
                    onChange={setPostingDate}
                />
                <FormItem
                    label="Payment method"
                    htmlFor="receipt-method"
                    asterisk
                >
                    <Select
                        {...postingSelectProps}
                        inputId="receipt-method"
                        value={
                            methods.find(
                                (method) => method.code === paymentMethodCode,
                            ) ?? null
                        }
                        options={methods}
                        getOptionValue={(method) => method.code}
                        placeholder="Choose payment method"
                        onChange={(method) =>
                            method && setPaymentMethodCode(method.code)
                        }
                    />
                </FormItem>
                <FormItem
                    label="External reference"
                    htmlFor="receipt-reference"
                >
                    <Input
                        id="receipt-reference"
                        size="sm"
                        value={paymentReference}
                        placeholder="Receipt or transfer number"
                        onChange={(e) => setPaymentReference(e.target.value)}
                    />
                </FormItem>
                <FormItem label="Treasury account" htmlFor="receipt-treasury">
                    <Select
                        {...postingSelectProps}
                        inputId="receipt-treasury"
                        isClearable
                        placeholder="Auto by payment method"
                        options={reference?.treasuryAccounts ?? []}
                        value={
                            reference?.treasuryAccounts.find(
                                (a) => a.id === treasuryAccountId,
                            ) ?? null
                        }
                        getOptionLabel={accountLabel}
                        getOptionValue={(a) => a.id}
                        onChange={(account) => {
                            setTreasuryAccountId(account?.id ?? '')
                            if (account) setBankAccountId('')
                        }}
                    />
                </FormItem>
                <FormItem
                    label="Cash or bank G/L override"
                    htmlFor="receipt-gl"
                >
                    <Select
                        {...postingSelectProps}
                        inputId="receipt-gl"
                        isClearable
                        placeholder="Use automatic account selection"
                        options={reference?.bankGlAccounts ?? []}
                        value={
                            reference?.bankGlAccounts.find(
                                (a) => a.id === bankAccountId,
                            ) ?? null
                        }
                        getOptionLabel={accountLabel}
                        getOptionValue={(a) => a.id}
                        onChange={(account) => {
                            setBankAccountId(account?.id ?? '')
                            if (account) setTreasuryAccountId('')
                        }}
                    />
                </FormItem>
            </div>

            <section className="space-y-3 border-y border-gray-200 py-4 dark:border-gray-700">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <h5 className="flex items-center gap-2 text-sm font-semibold">
                        <HiOutlineDocumentText
                            className="text-lg text-primary"
                            aria-hidden
                        />
                        Invoice allocation
                        {invoices.length > 0 && (
                            <span className="rounded-full bg-primary-subtle px-2 text-xs leading-5 text-primary-deep dark:text-blue-300">
                                {invoices.length}
                            </span>
                        )}
                    </h5>
                    {invoices.length > 0 && (
                        <div className="flex items-center gap-2">
                            <Button
                                size="sm"
                                variant="plain"
                                onClick={clearAllocations}
                            >
                                Clear
                            </Button>
                            <Button size="sm" onClick={applyOldestDueFirst}>
                                Oldest-due first
                            </Button>
                        </div>
                    )}
                </div>
                {marketplaceReceivables.length > 0 && (
                    <Alert showIcon type="info">
                        {marketplaceOnlyCustomer
                            ? 'Only marketplace receivables are open. '
                            : 'Marketplace receivables are excluded. '}
                        Record the payout from the related E-Commerce Sales
                        transaction.
                    </Alert>
                )}
                {invoiceState === 'failed' ? (
                    <Alert showIcon type="danger">
                        Could not load open invoices.{' '}
                        <button
                            type="button"
                            className="font-semibold underline"
                            onClick={() => setRetry((n) => n + 1)}
                        >
                            Retry
                        </button>
                    </Alert>
                ) : !invoices.length && !marketplaceOnlyCustomer ? (
                    <div
                        role="status"
                        className="rounded-xl border border-dashed border-gray-300 bg-gray-50/60 p-4 text-center text-sm text-gray-500 dark:border-gray-600 dark:bg-gray-900/40 dark:text-gray-400"
                    >
                        {!customerId
                            ? 'Choose a customer to see open invoices.'
                            : invoiceState === 'loading'
                              ? 'Loading invoices…'
                              : 'No open invoices. This payment will remain unallocated.'}
                    </div>
                ) : null}
                {invoices.length > 0 && (
                    <div className="max-h-72 overflow-y-auto rounded-xl border border-gray-200 dark:border-gray-700 max-md:max-h-none">
                        <table
                            className="w-full text-left text-xs tabular-nums max-md:block md:table-fixed"
                            aria-label="Open invoices"
                        >
                            <thead className="sticky top-0 z-10 bg-gray-50 text-gray-600 max-md:sr-only dark:bg-gray-900 dark:text-gray-300">
                                <tr className="[&_th]:px-3 [&_th]:py-2.5 [&_th]:font-semibold">
                                    <th className="w-[21%]">Invoice</th>
                                    <th className="w-[14%]">Due date</th>
                                    <th className="text-right">Original</th>
                                    <th className="text-right">Outstanding</th>
                                    <th className="text-right">Allocate</th>
                                    <th className="text-right">Remaining</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-gray-200 max-md:block dark:divide-gray-700">
                                {invoices.map((invoice, index) => {
                                    const draft = allocations[index]
                                    const allocated = Number(draft?.amount) || 0
                                    const balance = arAmount(invoice.openAmount)
                                    const invoiceRef =
                                        invoice.document?.referenceNumber ??
                                        invoice.id.slice(-8)
                                    const over = allocated - balance > 0.0001
                                    return (
                                        <tr
                                            key={invoice.id}
                                            className="focus-within:bg-primary-subtle/50 max-md:grid max-md:grid-cols-2 max-md:items-center max-md:gap-3 max-md:p-3 md:[&_td]:px-3 md:[&_td]:py-2 [&_td]:[overflow-wrap:anywhere]"
                                        >
                                            <td>
                                                <span className="block font-semibold heading-text">
                                                    {invoiceRef}
                                                </span>
                                                <span className="text-gray-500 dark:text-gray-400">
                                                    {formatFicoDate(
                                                        invoice.document
                                                            ?.documentDate ??
                                                            invoice.baselineDate,
                                                    )}
                                                </span>
                                            </td>
                                            <td className="max-md:text-right">
                                                <span className="md:hidden">
                                                    Due{' '}
                                                </span>
                                                {formatFicoDate(
                                                    invoice.dueDate,
                                                )}
                                            </td>
                                            <td className="md:text-right">
                                                <span className="block text-gray-500 md:hidden dark:text-gray-400">
                                                    Original
                                                </span>
                                                {money(
                                                    invoice.originalAmount ??
                                                        invoice.openAmount,
                                                )}
                                            </td>
                                            <td className="text-right font-semibold heading-text">
                                                <span className="block font-normal text-gray-500 md:hidden dark:text-gray-400">
                                                    Outstanding
                                                </span>
                                                {money(invoice.openAmount)}
                                            </td>
                                            <td>
                                                <span className="mb-1 block md:hidden">
                                                    Allocate
                                                </span>
                                                <Input
                                                    size="sm"
                                                    type="number"
                                                    aria-label={`Allocate to ${invoiceRef}`}
                                                    min={0}
                                                    step="0.01"
                                                    inputMode="decimal"
                                                    placeholder="0.00"
                                                    className="!px-2 text-right tabular-nums"
                                                    invalid={
                                                        over || allocated < 0
                                                    }
                                                    value={draft?.amount ?? ''}
                                                    onChange={(e) =>
                                                        setAllocationAmount(
                                                            invoice.id,
                                                            e.target.value,
                                                        )
                                                    }
                                                />
                                            </td>
                                            <td
                                                className={
                                                    over
                                                        ? 'text-right font-semibold text-red-600 dark:text-red-300'
                                                        : 'text-right'
                                                }
                                            >
                                                <span
                                                    className={
                                                        over
                                                            ? 'block'
                                                            : 'block text-gray-500 md:hidden dark:text-gray-400'
                                                    }
                                                >
                                                    {over
                                                        ? 'Over by'
                                                        : 'Remaining'}
                                                </span>
                                                {money(
                                                    over
                                                        ? allocated - balance
                                                        : Math.max(
                                                              0,
                                                              balance -
                                                                  Math.max(
                                                                      0,
                                                                      allocated,
                                                                  ),
                                                          ),
                                                )}
                                            </td>
                                        </tr>
                                    )
                                })}
                            </tbody>
                        </table>
                    </div>
                )}
                <div className="hidden [@media(max-height:480px)]:block">
                    {totals}
                </div>
            </section>

            <div className="grid gap-3">
                <FormItem label="Remarks" htmlFor="receipt-remarks">
                    <Input
                        id="receipt-remarks"
                        size="sm"
                        value={remarks}
                        placeholder="Add a note about this payment"
                        onChange={(e) => setRemarks(e.target.value)}
                    />
                </FormItem>
                <PostingAttachment
                    file={attachmentFile}
                    onChange={setAttachmentFile}
                />
            </div>
        </ArPostingForm>
    )
}

export default ArCollectionDialog
