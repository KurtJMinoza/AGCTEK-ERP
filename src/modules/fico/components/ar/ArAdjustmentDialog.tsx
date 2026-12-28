'use client'

import { useEffect, useMemo, useState } from 'react'
import { HiOutlineAdjustments } from 'react-icons/hi'
import ArPostingForm, {
    PostingAttachment,
    PostingDateField,
    postingSelectProps,
    readFileAsBase64,
} from './ArPostingForm'
import { formatJournalMoney } from '../journal/journalUi'
import Input from '@/components/ui/Input'
import Select from '@/components/ui/Select'
import { FormItem } from '@/components/ui/Form'
import dayjs from 'dayjs'
import {
    accountsReceivableService,
    type ArAdjustmentDocumentType,
    type ArAdjustmentReasonOption,
    type CreateArAdjustmentInput,
} from '../../services/accountsReceivableService'

export type ArAdjustmentCustomerOption = {
    customerId: string
    label: string
    currencyCode: string
}

type Props = {
    companyId: string
    open: boolean
    customers: ArAdjustmentCustomerOption[]
    customerId?: string
    currencyCode?: string
    onClose: () => void
    onSuccess: () => void
}

const docTypeOptions: Array<{
    value: ArAdjustmentDocumentType
    label: string
}> = [
    { value: 'CREDIT_MEMO', label: 'Customer credit memo' },
    { value: 'DEBIT_MEMO', label: 'Customer debit memo' },
    { value: 'ADVANCE', label: 'Customer advance' },
    { value: 'WRITE_OFF', label: 'Receivable write-off' },
]

const ArAdjustmentDialog = ({
    companyId,
    open,
    customers,
    customerId: seedCustomerId,
    currencyCode: seedCurrency,
    onClose,
    onSuccess,
}: Props) => {
    const [customerId, setCustomerId] = useState(seedCustomerId ?? '')
    const [documentType, setDocumentType] =
        useState<ArAdjustmentDocumentType>('CREDIT_MEMO')
    const [reasonCode, setReasonCode] = useState('')
    const [reasons, setReasons] = useState<ArAdjustmentReasonOption[]>([])
    const [referencedDocumentId, setReferencedDocumentId] = useState('')
    const [amount, setAmount] = useState('')
    const [taxAmount, setTaxAmount] = useState('')
    const [currencyCode, setCurrencyCode] = useState(seedCurrency ?? 'PHP')
    const [reason, setReason] = useState('')
    const [referenceNumber, setReferenceNumber] = useState('')
    const [approvedBy, setApprovedBy] = useState('')
    const [bankAccountId, setBankAccountId] = useState('')
    const [documentDate, setDocumentDate] = useState<Date | null>(new Date())
    const [postingDate, setPostingDate] = useState<Date | null>(new Date())
    const [attachmentFile, setAttachmentFile] = useState<File | null>(null)
    const [loading, setLoading] = useState(false)
    const [manualCustomer, setManualCustomer] = useState(false)
    const [loadingReasons, setLoadingReasons] = useState(false)
    const [reasonRetry, setReasonRetry] = useState(0)
    const [error, setError] = useState('')

    useEffect(() => {
        if (!open) return
        setError('')
        setManualCustomer(false)
        setCustomerId(seedCustomerId ?? '')
        setCurrencyCode(seedCurrency ?? 'PHP')
        setDocumentType('CREDIT_MEMO')
        setReasonCode('')
        setReferencedDocumentId('')
        setAmount('')
        setTaxAmount('')
        setReason('')
        setReferenceNumber('')
        setApprovedBy('')
        setBankAccountId('')
        setAttachmentFile(null)
        setDocumentDate(new Date())
        setPostingDate(new Date())
    }, [open, seedCustomerId, seedCurrency])

    useEffect(() => {
        if (!open) return
        let active = true
        setReasons([])
        setLoadingReasons(true)
        void accountsReceivableService
            .fetchAdjustmentReasons(documentType)
            .then((rows) => {
                if (!active) return
                setReasons(rows)
                setReasonCode((code) =>
                    rows.some((row) => row.code === code)
                        ? code
                        : (rows[0]?.code ?? ''),
                )
            })
            .catch(() => {
                if (active) setReasonCode('')
            })
            .finally(() => {
                if (active) setLoadingReasons(false)
            })
        return () => {
            active = false
        }
    }, [open, documentType, reasonRetry])

    const selectedReason = useMemo(
        () => reasons.find((row) => row.code === reasonCode) ?? null,
        [reasons, reasonCode],
    )

    const customerOptions = useMemo(
        () =>
            customers.map((row) => ({
                value: row.customerId,
                label: row.label,
            })),
        [customers],
    )

    const buildPayload = async (): Promise<CreateArAdjustmentInput | null> => {
        if (!customerId.trim() || !documentDate || !postingDate) return null
        const parsed = Number(amount)
        if (!(parsed > 0)) return null
        const attachment = attachmentFile
            ? {
                  fileName: attachmentFile.name,
                  documentType:
                      documentType === 'WRITE_OFF'
                          ? 'WRITE_OFF_APPROVAL'
                          : documentType === 'CREDIT_MEMO'
                            ? 'CREDIT_MEMO_SUPPORT'
                            : documentType === 'DEBIT_MEMO'
                              ? 'DEBIT_NOTE'
                              : 'OTHER',
                  ...(await readFileAsBase64(attachmentFile)),
              }
            : undefined
        return {
            companyId,
            customerId: customerId.trim(),
            documentType,
            documentDate: dayjs(documentDate).format('YYYY-MM-DD'),
            postingDate: dayjs(postingDate).format('YYYY-MM-DD'),
            currencyCode: currencyCode.trim().toUpperCase(),
            amount: parsed,
            taxAmount:
                documentType === 'ADVANCE' || documentType === 'WRITE_OFF'
                    ? undefined
                    : taxAmount.trim()
                      ? Number(taxAmount)
                      : undefined,
            referenceNumber: referenceNumber.trim() || undefined,
            reasonCode: reasonCode || undefined,
            reason: reason.trim() || undefined,
            referencedDocumentId: referencedDocumentId.trim() || undefined,
            bankAccountId: bankAccountId.trim() || undefined,
            approvedBy: approvedBy.trim() || undefined,
            attachment,
        }
    }

    const submit = async () => {
        if (!customerId.trim()) {
            setError('Customer is required.')
            return
        }
        if (!documentDate || !postingDate) {
            setError('Document and posting dates are required.')
            return
        }
        if (
            selectedReason?.requiresReferencedDocument &&
            !referencedDocumentId.trim()
        ) {
            setError('Original document reference is required for this reason.')
            return
        }
        if (selectedReason?.requiresDetailReason && !reason.trim()) {
            setError('A detail reason is required for this adjustment.')
            return
        }
        if (
            (documentType === 'WRITE_OFF' ||
                selectedReason?.requiresApproval) &&
            !approvedBy.trim()
        ) {
            setError(
                'Write-offs and approved adjustments require an approver user id.',
            )
            return
        }
        setLoading(true)
        setError('')
        try {
            const payload = await buildPayload()
            if (!payload) {
                setError('Amount must be greater than zero.')
                return
            }
            await accountsReceivableService.postAdjustment(payload)
            onSuccess()
            onClose()
        } catch (e) {
            setError(e instanceof Error ? e.message : 'Post failed')
        } finally {
            setLoading(false)
        }
    }

    const customer = customerOptions.find((opt) => opt.value === customerId)
    const useCustomerId =
        manualCustomer || !customerOptions.length || (!!customerId && !customer)
    const reasonOptions = reasons.map((row) => ({
        value: row.code,
        label: row.label,
    }))
    const isMemo =
        documentType === 'CREDIT_MEMO' || documentType === 'DEBIT_MEMO'
    const needsApproval =
        documentType === 'WRITE_OFF' || selectedReason?.requiresApproval

    return (
        <ArPostingForm
            open={open}
            width={780}
            title="Post customer adjustment"
            description="Adjust the customer’s receivable balance. Inventory stays unchanged."
            icon={<HiOutlineAdjustments />}
            loading={loading}
            disabled={loadingReasons || !selectedReason}
            error={error}
            confirmText="Post adjustment"
            onSubmit={submit}
            onClose={onClose}
            summary={
                <div className="flex flex-wrap items-baseline gap-x-3 max-sm:justify-between">
                    <span className="text-xs font-medium text-gray-500 dark:text-gray-400">
                        {isMemo ? 'Amount before tax' : 'Adjustment amount'}
                    </span>
                    <strong className="break-all text-base tabular-nums heading-text">
                        {formatJournalMoney(
                            currencyCode.trim().toUpperCase(),
                            String(Number(amount) || 0),
                        )}
                    </strong>
                </div>
            }
        >
            <div className="grid gap-3 sm:grid-cols-2 sm:gap-x-4">
                <div className="relative min-w-0 sm:col-span-2">
                    <FormItem
                        label={useCustomerId ? 'Customer ID' : 'Customer'}
                        htmlFor="adjust-customer"
                        asterisk
                    >
                        {useCustomerId ? (
                            <Input
                                id="adjust-customer"
                                size="sm"
                                value={customerId}
                                placeholder="Enter the sales customer ID"
                                onChange={(e) => setCustomerId(e.target.value)}
                            />
                        ) : (
                            <Select
                                {...postingSelectProps}
                                inputId="adjust-customer"
                                value={customer ?? null}
                                options={customerOptions}
                                placeholder="Search by name or customer number"
                                onChange={(opt) => {
                                    if (!opt) return
                                    setCustomerId(opt.value)
                                    const match = customers.find(
                                        (row) => row.customerId === opt.value,
                                    )
                                    if (match?.currencyCode)
                                        setCurrencyCode(match.currencyCode)
                                }}
                            />
                        )}
                    </FormItem>
                    {customerOptions.length > 0 && (
                        <button
                            type="button"
                            className="absolute right-0 top-0 text-xs font-semibold leading-5 text-primary hover:underline"
                            onClick={() => {
                                setManualCustomer(!useCustomerId)
                                if (!customer) setCustomerId('')
                            }}
                        >
                            {useCustomerId
                                ? 'Search customers'
                                : 'Enter ID instead'}
                        </button>
                    )}
                </div>
                <FormItem
                    label="Adjustment type"
                    htmlFor="adjust-type"
                    asterisk
                >
                    <Select
                        {...postingSelectProps}
                        inputId="adjust-type"
                        value={docTypeOptions.find(
                            (opt) => opt.value === documentType,
                        )}
                        options={docTypeOptions}
                        isSearchable={false}
                        onChange={(opt) => {
                            if (!opt) return
                            setDocumentType(opt.value)
                            setError('')
                        }}
                    />
                </FormItem>
                <FormItem
                    label="Adjustment reason"
                    htmlFor="adjust-reason"
                    asterisk
                >
                    <Select
                        {...postingSelectProps}
                        inputId="adjust-reason"
                        value={
                            reasonOptions.find(
                                (opt) => opt.value === reasonCode,
                            ) ?? null
                        }
                        options={reasonOptions}
                        isLoading={loadingReasons}
                        placeholder={
                            loadingReasons
                                ? 'Loading reasons…'
                                : 'Choose a reason'
                        }
                        onChange={(opt) => opt && setReasonCode(opt.value)}
                    />
                    {!loadingReasons && !reasonOptions.length && (
                        <p
                            role="alert"
                            className="mt-1 text-xs text-red-600 dark:text-red-300"
                        >
                            No reasons available.{' '}
                            <button
                                type="button"
                                className="font-semibold underline"
                                onClick={() => setReasonRetry((n) => n + 1)}
                            >
                                Retry
                            </button>
                        </p>
                    )}
                </FormItem>
            </div>

            <section className="rounded-xl border border-gray-200 bg-gray-50/70 p-3 sm:p-4 dark:border-gray-700 dark:bg-gray-900/30 [&_input]:bg-white dark:[&_input]:bg-gray-800">
                <h5 className="mb-3 text-sm font-semibold">Amount and dates</h5>
                <div className="grid grid-cols-[minmax(0,1fr)_5.5rem] gap-3 sm:grid-cols-[minmax(0,1fr)_auto_6rem]">
                    <FormItem
                        label={isMemo ? 'Net amount' : 'Amount'}
                        htmlFor="adjust-amount"
                        className={isMemo ? '' : 'sm:col-span-2'}
                        asterisk
                    >
                        <Input
                            id="adjust-amount"
                            size="sm"
                            type="number"
                            min={0}
                            step="0.01"
                            inputMode="decimal"
                            className="font-semibold tabular-nums"
                            placeholder="0.00"
                            value={amount}
                            onChange={(e) => setAmount(e.target.value)}
                        />
                    </FormItem>
                    {isMemo && (
                        <FormItem
                            label="Tax amount"
                            htmlFor="adjust-tax"
                            className="max-sm:order-last max-sm:col-span-2"
                        >
                            <Input
                                id="adjust-tax"
                                size="sm"
                                type="number"
                                min={0}
                                step="0.01"
                                inputMode="decimal"
                                placeholder="0.00"
                                value={taxAmount}
                                onChange={(e) => setTaxAmount(e.target.value)}
                            />
                        </FormItem>
                    )}
                    <FormItem label="Currency" htmlFor="adjust-currency">
                        <Input
                            id="adjust-currency"
                            size="sm"
                            className="uppercase"
                            value={currencyCode}
                            onChange={(e) => setCurrencyCode(e.target.value)}
                        />
                    </FormItem>
                </div>
                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                    <PostingDateField
                        id="adjust-date"
                        label="Document date"
                        value={documentDate}
                        onChange={setDocumentDate}
                    />
                    <PostingDateField
                        id="adjust-posting"
                        label="Posting date"
                        value={postingDate}
                        onChange={setPostingDate}
                    />
                </div>
            </section>

            <section className="space-y-3">
                <h5 className="text-sm font-semibold">Supporting details</h5>
                <div className="grid gap-3 sm:grid-cols-2 sm:gap-x-4">
                    <FormItem label="Reference" htmlFor="adjust-reference">
                        <Input
                            id="adjust-reference"
                            size="sm"
                            placeholder="Reference number"
                            value={referenceNumber}
                            onChange={(e) => setReferenceNumber(e.target.value)}
                        />
                    </FormItem>
                    <FormItem
                        label="Original AR document ID"
                        htmlFor="adjust-original"
                        asterisk={selectedReason?.requiresReferencedDocument}
                    >
                        <Input
                            id="adjust-original"
                            size="sm"
                            placeholder="Enter the original document ID"
                            value={referencedDocumentId}
                            onChange={(e) =>
                                setReferencedDocumentId(e.target.value)
                            }
                        />
                    </FormItem>
                    {documentType === 'ADVANCE' && (
                        <FormItem
                            label="Cash or bank G/L account ID"
                            htmlFor="adjust-bank"
                        >
                            <Input
                                id="adjust-bank"
                                size="sm"
                                placeholder="Leave blank for automatic selection"
                                value={bankAccountId}
                                onChange={(e) =>
                                    setBankAccountId(e.target.value)
                                }
                            />
                        </FormItem>
                    )}
                    {needsApproval && (
                        <FormItem
                            label="Approver user ID"
                            htmlFor="adjust-approver"
                            asterisk
                        >
                            <Input
                                id="adjust-approver"
                                size="sm"
                                placeholder="Enter the approver’s user ID"
                                value={approvedBy}
                                onChange={(e) => setApprovedBy(e.target.value)}
                            />
                        </FormItem>
                    )}
                    <FormItem
                        label="Reason or note"
                        htmlFor="adjust-note"
                        asterisk={selectedReason?.requiresDetailReason}
                        className="sm:col-span-2"
                    >
                        <Input
                            id="adjust-note"
                            size="sm"
                            placeholder="Explain why this adjustment is needed"
                            value={reason}
                            onChange={(e) => setReason(e.target.value)}
                        />
                    </FormItem>
                </div>
                <PostingAttachment
                    file={attachmentFile}
                    onChange={setAttachmentFile}
                />
            </section>
        </ArPostingForm>
    )
}

export default ArAdjustmentDialog
