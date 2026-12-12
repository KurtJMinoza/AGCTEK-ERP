'use client'

import { useEffect, useMemo, useState } from 'react'
import Dialog from '@/components/ui/Dialog'
import Button from '@/components/ui/Button'
import Input from '@/components/ui/Input'
import DatePicker from '@/components/ui/DatePicker'
import Select from '@/components/ui/Select'
import { FormItem } from '@/components/ui/Form'
import Alert from '@/components/ui/Alert'
import dayjs from 'dayjs'
import { accountsPayableService } from '../../services/accountsPayableService'
import type {
    ApAdjustmentPreview,
    ApAdjustmentReasonOption,
    CreateApAdjustmentInput,
    CreateApDirectInvoiceInput,
} from '../../types/accountsPayable'

type Mode = 'adjustment' | 'direct-invoice'

type Props = {
    companyId: string
    open: boolean
    onClose: () => void
    onSuccess: () => void
}

const docTypeOptions = [
    { value: 'CREDIT_MEMO', label: 'Credit memo (reduce payable)' },
    { value: 'DEBIT_ADJUSTMENT', label: 'Debit adjustment (increase payable)' },
    { value: 'ADVANCE', label: 'Supplier advance' },
]

const memoOriginOptions = [
    { value: 'SUPPLIER_CREDIT_MEMO', label: 'Supplier credit memo' },
    { value: 'BUYER_DEBIT_MEMO', label: 'Buyer debit memo (liability reduction)' },
]

const invoiceKindOptions = [
    { value: 'EXPENSE_INVOICE', label: 'Expense invoice' },
    { value: 'NON_PO_INVOICE', label: 'Non-PO invoice' },
]

const ApAdjustmentDialog = ({ companyId, open, onClose, onSuccess }: Props) => {
    const [mode, setMode] = useState<Mode>('adjustment')
    const [supplierId, setSupplierId] = useState('')
    const [documentType, setDocumentType] = useState<CreateApAdjustmentInput['documentType']>(
        'CREDIT_MEMO',
    )
    const [memoOrigin, setMemoOrigin] =
        useState<NonNullable<CreateApAdjustmentInput['memoOrigin']>>('SUPPLIER_CREDIT_MEMO')
    const [reasonCode, setReasonCode] = useState('')
    const [reasons, setReasons] = useState<ApAdjustmentReasonOption[]>([])
    const [invoiceKind, setInvoiceKind] =
        useState<CreateApDirectInvoiceInput['invoiceKind']>('EXPENSE_INVOICE')
    const [supplierInvoiceNumber, setSupplierInvoiceNumber] = useState('')
    const [referenceNumber, setReferenceNumber] = useState('')
    const [referencedDocumentId, setReferencedDocumentId] = useState('')
    const [supplierReturnId, setSupplierReturnId] = useState('')
    const [amount, setAmount] = useState('')
    const [grossAmount, setGrossAmount] = useState('')
    const [taxAmount, setTaxAmount] = useState('')
    const [currencyCode, setCurrencyCode] = useState('PHP')
    const [reason, setReason] = useState('')
    const [overrideEligible, setOverrideEligible] = useState(false)
    const [overrideApprover, setOverrideApprover] = useState('')
    const [overrideReason, setOverrideReason] = useState('')
    const [documentDate, setDocumentDate] = useState<Date | null>(new Date())
    const [postingDate, setPostingDate] = useState<Date | null>(new Date())
    const [preview, setPreview] = useState<ApAdjustmentPreview | null>(null)
    const [loading, setLoading] = useState(false)
    const [error, setError] = useState('')

    useEffect(() => {
        if (!open) return
        setError('')
        setPreview(null)
    }, [open])

    useEffect(() => {
        if (!open || mode !== 'adjustment' || documentType === 'ADVANCE') {
            setReasons([])
            return
        }
        void accountsPayableService
            .fetchAdjustmentReasons(documentType)
            .then((rows) => {
                setReasons(rows)
                if (!rows.find((r) => r.code === reasonCode)) {
                    setReasonCode(rows[0]?.code ?? '')
                }
            })
            .catch(() => setReasons([]))
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, mode, documentType])

    const selectedReason = useMemo(
        () => reasons.find((r) => r.code === reasonCode) ?? null,
        [reasons, reasonCode],
    )

    const buildAdjustmentPayload = (): CreateApAdjustmentInput | null => {
        if (!supplierId.trim() || !documentDate || !postingDate) return null
        const parsed = Number(amount)
        if (!(parsed > 0)) return null
        return {
            companyId,
            supplierId: supplierId.trim(),
            documentType,
            documentDate: dayjs(documentDate).format('YYYY-MM-DD'),
            postingDate: dayjs(postingDate).format('YYYY-MM-DD'),
            currencyCode: currencyCode.trim().toUpperCase(),
            amount: parsed,
            taxAmount: taxAmount.trim() ? Number(taxAmount) : undefined,
            referenceNumber: referenceNumber.trim() || undefined,
            reasonCode: documentType === 'ADVANCE' ? undefined : reasonCode || undefined,
            memoOrigin:
                documentType === 'CREDIT_MEMO'
                    ? memoOrigin
                    : documentType === 'DEBIT_ADJUSTMENT'
                      ? 'SUPPLIER_ADDITIONAL_CHARGE'
                      : undefined,
            reason: reason.trim() || undefined,
            referencedDocumentId: referencedDocumentId.trim() || undefined,
            supplierReturnId: supplierReturnId.trim() || undefined,
            overrideEligible: overrideEligible || undefined,
            overrideEligibleApprovedBy: overrideApprover.trim() || undefined,
            overrideEligibleReason: overrideReason.trim() || undefined,
        }
    }

    const runPreview = async () => {
        const payload = buildAdjustmentPayload()
        if (!payload) {
            setError('Supplier, dates, and a positive amount are required for preview.')
            return
        }
        setLoading(true)
        setError('')
        try {
            const result = await accountsPayableService.previewAdjustment(payload)
            setPreview(result)
        } catch (e) {
            setPreview(null)
            setError(e instanceof Error ? e.message : 'Preview failed')
        } finally {
            setLoading(false)
        }
    }

    const submit = async () => {
        if (!supplierId.trim()) {
            setError('Supplier id is required.')
            return
        }
        if (!documentDate || !postingDate) {
            setError('Document and posting dates are required.')
            return
        }
        setLoading(true)
        setError('')
        try {
            if (mode === 'adjustment') {
                const payload = buildAdjustmentPayload()
                if (!payload) {
                    setError('Amount must be greater than zero.')
                    setLoading(false)
                    return
                }
                const posted = await accountsPayableService.postAdjustment(payload)
                setPreview(null)
                onSuccess()
                onClose()
                if (posted.journalEntryId) {
                    // keep quiet; workbench reloads
                }
            } else {
                const gross = Number(grossAmount)
                if (!supplierInvoiceNumber.trim()) {
                    setError('Supplier invoice number is required.')
                    setLoading(false)
                    return
                }
                if (!gross || gross <= 0) {
                    setError('Gross amount must be greater than zero.')
                    setLoading(false)
                    return
                }
                await accountsPayableService.postDirectSupplierInvoice({
                    companyId,
                    supplierId: supplierId.trim(),
                    invoiceKind,
                    supplierInvoiceNumber: supplierInvoiceNumber.trim(),
                    documentDate: dayjs(documentDate).format('YYYY-MM-DD'),
                    postingDate: dayjs(postingDate).format('YYYY-MM-DD'),
                    currencyCode: currencyCode.trim().toUpperCase(),
                    grossAmount: gross,
                    taxAmount: taxAmount.trim() ? Number(taxAmount) : undefined,
                    reason: reason.trim() || undefined,
                })
                onSuccess()
                onClose()
            }
        } catch (e) {
            setError(e instanceof Error ? e.message : 'Post failed')
        } finally {
            setLoading(false)
        }
    }

    return (
        <Dialog isOpen={open} onClose={onClose} width={560}>
            <h4 className="mb-1 text-lg font-semibold">Post AP document</h4>
            <p className="mb-4 text-sm text-gray-500">
                Credit memos and debit adjustments never edit posted invoices.
            </p>
            {error ? <Alert className="mb-3" type="danger" showIcon title={error} /> : null}
            <div className="max-h-[70vh] space-y-3 overflow-y-auto pr-1">
                <FormItem label="Mode">
                    <Select
                        size="sm"
                        value={{
                            value: mode,
                            label: mode === 'adjustment' ? 'Adjustment' : 'Direct invoice',
                        }}
                        options={[
                            { value: 'adjustment', label: 'Credit / debit / advance' },
                            { value: 'direct-invoice', label: 'Expense or non-PO invoice' },
                        ]}
                        onChange={(opt) => opt && setMode(opt.value as Mode)}
                    />
                </FormItem>
                <FormItem label="Supplier id" asterisk>
                    <Input
                        size="sm"
                        value={supplierId}
                        onChange={(e) => setSupplierId(e.target.value)}
                        placeholder="From MM supplier master"
                    />
                </FormItem>
                {mode === 'adjustment' ? (
                    <>
                        <FormItem label="Document type" asterisk>
                            <Select
                                size="sm"
                                value={docTypeOptions.find((o) => o.value === documentType)}
                                options={docTypeOptions}
                                onChange={(opt) => {
                                    if (!opt) return
                                    const next =
                                        opt.value as CreateApAdjustmentInput['documentType']
                                    setDocumentType(next)
                                    setPreview(null)
                                    if (next === 'DEBIT_ADJUSTMENT') {
                                        setReasonCode('ADDITIONAL_CHARGE')
                                    }
                                }}
                            />
                        </FormItem>
                        {documentType === 'CREDIT_MEMO' ? (
                            <FormItem label="Memo origin">
                                <Select
                                    size="sm"
                                    value={memoOriginOptions.find((o) => o.value === memoOrigin)}
                                    options={memoOriginOptions}
                                    onChange={(opt) =>
                                        opt &&
                                        setMemoOrigin(
                                            opt.value as NonNullable<
                                                CreateApAdjustmentInput['memoOrigin']
                                            >,
                                        )
                                    }
                                />
                            </FormItem>
                        ) : null}
                        {documentType !== 'ADVANCE' ? (
                            <FormItem label="Adjustment reason" asterisk>
                                <Select
                                    size="sm"
                                    value={
                                        reasons
                                            .map((r) => ({ value: r.code, label: r.label }))
                                            .find((o) => o.value === reasonCode) ?? null
                                    }
                                    options={reasons.map((r) => ({
                                        value: r.code,
                                        label: `${r.label} (${r.offsetRoute})`,
                                    }))}
                                    onChange={(opt) => {
                                        if (!opt) return
                                        setReasonCode(opt.value)
                                        setPreview(null)
                                    }}
                                />
                            </FormItem>
                        ) : null}
                        <FormItem label="Net amount" asterisk>
                            <Input size="sm" value={amount} onChange={(e) => setAmount(e.target.value)} />
                        </FormItem>
                        <FormItem label="Tax amount (optional)">
                            <Input
                                size="sm"
                                value={taxAmount}
                                onChange={(e) => setTaxAmount(e.target.value)}
                            />
                        </FormItem>
                        <FormItem label="Reference">
                            <Input
                                size="sm"
                                value={referenceNumber}
                                onChange={(e) => setReferenceNumber(e.target.value)}
                            />
                        </FormItem>
                        {selectedReason?.requiresReferencedDocument || referencedDocumentId ? (
                            <FormItem label="Original AP document id" asterisk={selectedReason?.requiresReferencedDocument}>
                                <Input
                                    size="sm"
                                    value={referencedDocumentId}
                                    onChange={(e) => setReferencedDocumentId(e.target.value)}
                                    placeholder="Referenced FicoApDocument id"
                                />
                            </FormItem>
                        ) : (
                            <FormItem label="Original AP document id (optional)">
                                <Input
                                    size="sm"
                                    value={referencedDocumentId}
                                    onChange={(e) => setReferencedDocumentId(e.target.value)}
                                />
                            </FormItem>
                        )}
                        {selectedReason?.requiresSupplierReturn || reasonCode === 'RETURNED_GOODS' ? (
                            <FormItem label="Posted supplier return id" asterisk>
                                <Input
                                    size="sm"
                                    value={supplierReturnId}
                                    onChange={(e) => setSupplierReturnId(e.target.value)}
                                    placeholder="MM supplier return — inventory already reduced"
                                />
                            </FormItem>
                        ) : null}
                        <label className="flex items-center gap-2 text-sm text-gray-600">
                            <input
                                type="checkbox"
                                checked={overrideEligible}
                                onChange={(e) => setOverrideEligible(e.target.checked)}
                            />
                            Override eligible amount (separately approved)
                        </label>
                        {overrideEligible ? (
                            <>
                                <FormItem label="Override approver user id" asterisk>
                                    <Input
                                        size="sm"
                                        value={overrideApprover}
                                        onChange={(e) => setOverrideApprover(e.target.value)}
                                    />
                                </FormItem>
                                <FormItem label="Override reason" asterisk>
                                    <Input
                                        size="sm"
                                        value={overrideReason}
                                        onChange={(e) => setOverrideReason(e.target.value)}
                                    />
                                </FormItem>
                            </>
                        ) : null}
                    </>
                ) : (
                    <>
                        <FormItem label="Invoice kind">
                            <Select
                                size="sm"
                                value={invoiceKindOptions.find((o) => o.value === invoiceKind)}
                                options={invoiceKindOptions}
                                onChange={(opt) =>
                                    opt &&
                                    setInvoiceKind(
                                        opt.value as CreateApDirectInvoiceInput['invoiceKind'],
                                    )
                                }
                            />
                        </FormItem>
                        <FormItem label="Supplier invoice number">
                            <Input
                                size="sm"
                                value={supplierInvoiceNumber}
                                onChange={(e) => setSupplierInvoiceNumber(e.target.value)}
                            />
                        </FormItem>
                        <FormItem label="Gross amount">
                            <Input
                                size="sm"
                                value={grossAmount}
                                onChange={(e) => setGrossAmount(e.target.value)}
                            />
                        </FormItem>
                        <FormItem label="Tax amount (optional)">
                            <Input
                                size="sm"
                                value={taxAmount}
                                onChange={(e) => setTaxAmount(e.target.value)}
                            />
                        </FormItem>
                    </>
                )}
                <FormItem label="Currency">
                    <Input
                        size="sm"
                        className="max-w-[80px]"
                        value={currencyCode}
                        onChange={(e) => setCurrencyCode(e.target.value)}
                    />
                </FormItem>
                <div className="grid gap-3 sm:grid-cols-2">
                    <FormItem label="Document date">
                        <DatePicker value={documentDate} onChange={setDocumentDate} size="sm" />
                    </FormItem>
                    <FormItem label="Posting date">
                        <DatePicker value={postingDate} onChange={setPostingDate} size="sm" />
                    </FormItem>
                </div>
                <FormItem label="Reason / note">
                    <Input size="sm" value={reason} onChange={(e) => setReason(e.target.value)} />
                </FormItem>
                {preview ? (
                    <div className="rounded-md border border-gray-200 p-3 text-sm dark:border-gray-700">
                        <p className="mb-2 font-medium">
                            Accounting preview · {preview.offsetRoute ?? '—'} · liability{' '}
                            {preview.amounts.liabilityAmount}
                        </p>
                        {preview.eligible.required ? (
                            <p className="mb-2 text-xs text-gray-500">
                                Eligible {preview.eligible.eligibleAmount} · prior CMs{' '}
                                {preview.eligible.priorAdjustments}
                                {preview.eligible.exceeds ? ' · exceeds (override required)' : ''}
                            </p>
                        ) : null}
                        <div className="space-y-1">
                            {preview.lines.map((line, idx) => (
                                <div
                                    key={`${line.accountCode}-${idx}`}
                                    className="flex justify-between gap-2 font-mono text-xs"
                                >
                                    <span>
                                        {line.accountCode} · {line.description}
                                    </span>
                                    <span>
                                        Dr {line.debit} / Cr {line.credit}
                                    </span>
                                </div>
                            ))}
                        </div>
                        {preview.note ? (
                            <p className="mt-2 text-xs text-gray-500">{preview.note}</p>
                        ) : null}
                    </div>
                ) : null}
            </div>
            <div className="mt-4 flex justify-end gap-2">
                <Button size="sm" variant="plain" onClick={onClose}>
                    Cancel
                </Button>
                {mode === 'adjustment' && documentType !== 'ADVANCE' ? (
                    <Button size="sm" variant="plain" loading={loading} onClick={() => void runPreview()}>
                        Preview
                    </Button>
                ) : null}
                <Button size="sm" variant="solid" loading={loading} onClick={() => void submit()}>
                    Post
                </Button>
            </div>
        </Dialog>
    )
}

export default ApAdjustmentDialog
