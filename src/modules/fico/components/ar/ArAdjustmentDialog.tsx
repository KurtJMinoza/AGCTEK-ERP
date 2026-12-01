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

const docTypeOptions: Array<{ value: ArAdjustmentDocumentType; label: string }> = [
    { value: 'CREDIT_MEMO', label: 'Customer credit memo' },
    { value: 'DEBIT_MEMO', label: 'Customer debit memo' },
    { value: 'ADVANCE', label: 'Customer advance' },
    { value: 'WRITE_OFF', label: 'Receivable write-off' },
]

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
    const [error, setError] = useState('')

    useEffect(() => {
        if (!open) return
        setError('')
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
        if (!open) {
            setReasons([])
            return
        }
        void accountsReceivableService
            .fetchAdjustmentReasons(documentType)
            .then((rows) => {
                setReasons(rows)
                if (!rows.find((row) => row.code === reasonCode)) {
                    setReasonCode(rows[0]?.code ?? '')
                }
            })
            .catch(() => setReasons([]))
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, documentType])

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
        if (selectedReason?.requiresReferencedDocument && !referencedDocumentId.trim()) {
            setError('Original document reference is required for this reason.')
            return
        }
        if (selectedReason?.requiresDetailReason && !reason.trim()) {
            setError('A detail reason is required for this adjustment.')
            return
        }
        if (
            (documentType === 'WRITE_OFF' || selectedReason?.requiresApproval) &&
            !approvedBy.trim()
        ) {
            setError('Write-offs and approved adjustments require an approver user id.')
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

    return (
        <Dialog isOpen={open} onClose={onClose} width={560}>
            <h4 className="mb-1 text-lg font-semibold">Post customer adjustment</h4>
            <p className="mb-4 text-sm text-gray-500">
                Credit memos, debit memos, advances, and write-offs are FICO AR documents —
                separate from SD sales-return events and physical inventory returns.
            </p>
            {error ? <Alert className="mb-3" type="danger" showIcon title={error} /> : null}
            <div className="max-h-[70vh] space-y-3 overflow-y-auto pr-1">
                <FormItem label="Customer" asterisk>
                    {customerOptions.length ? (
                        <Select
                            size="sm"
                            value={
                                customerOptions.find((opt) => opt.value === customerId) ??
                                null
                            }
                            options={customerOptions}
                            placeholder="Select customer with open items"
                            onChange={(opt) => {
                                if (!opt) return
                                setCustomerId(opt.value)
                                const hit = customers.find(
                                    (row) => row.customerId === opt.value,
                                )
                                if (hit?.currencyCode) setCurrencyCode(hit.currencyCode)
                            }}
                        />
                    ) : null}
                    <Input
                        size="sm"
                        className={customerOptions.length ? 'mt-2' : undefined}
                        value={customerId}
                        onChange={(e) => setCustomerId(e.target.value)}
                        placeholder="Or paste SdCustomer id"
                    />
                </FormItem>
                <FormItem label="Adjustment type" asterisk>
                    <Select
                        size="sm"
                        value={docTypeOptions.find((opt) => opt.value === documentType)}
                        options={docTypeOptions}
                        onChange={(opt) => {
                            if (!opt) return
                            setDocumentType(opt.value as ArAdjustmentDocumentType)
                        }}
                    />
                </FormItem>
                <FormItem label="Adjustment reason" asterisk>
                    <Select
                        size="sm"
                        value={
                            reasons
                                .map((row) => ({ value: row.code, label: row.label }))
                                .find((opt) => opt.value === reasonCode) ?? null
                        }
                        options={reasons.map((row) => ({
                            value: row.code,
                            label: row.label,
                        }))}
                        onChange={(opt) => opt && setReasonCode(opt.value)}
                    />
                </FormItem>
                <FormItem label="Amount" asterisk>
                    <Input size="sm" value={amount} onChange={(e) => setAmount(e.target.value)} />
                </FormItem>
                {documentType === 'CREDIT_MEMO' || documentType === 'DEBIT_MEMO' ? (
                    <FormItem label="Tax amount (optional)">
                        <Input
                            size="sm"
                            value={taxAmount}
                            onChange={(e) => setTaxAmount(e.target.value)}
                        />
                    </FormItem>
                ) : null}
                <FormItem label="Reference">
                    <Input
                        size="sm"
                        value={referenceNumber}
                        onChange={(e) => setReferenceNumber(e.target.value)}
                    />
                </FormItem>
                <FormItem
                    label="Original AR document id"
                    asterisk={Boolean(selectedReason?.requiresReferencedDocument)}
                >
                    <Input
                        size="sm"
                        value={referencedDocumentId}
                        onChange={(e) => setReferencedDocumentId(e.target.value)}
                        placeholder="Referenced FicoArDocument id"
                    />
                </FormItem>
                {documentType === 'ADVANCE' ? (
                    <FormItem label="Cash / bank G/L account id (optional)">
                        <Input
                            size="sm"
                            value={bankAccountId}
                            onChange={(e) => setBankAccountId(e.target.value)}
                            placeholder="Override cash/bank determination"
                        />
                    </FormItem>
                ) : null}
                {(documentType === 'WRITE_OFF' || selectedReason?.requiresApproval) && (
                    <FormItem label="Approved by (user id)" asterisk>
                        <Input
                            size="sm"
                            value={approvedBy}
                            onChange={(e) => setApprovedBy(e.target.value)}
                        />
                    </FormItem>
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
                <FormItem
                    label="Reason / note"
                    asterisk={Boolean(selectedReason?.requiresDetailReason)}
                >
                    <Input size="sm" value={reason} onChange={(e) => setReason(e.target.value)} />
                </FormItem>
                <FormItem label="Supporting attachment">
                    <input
                        type="file"
                        className="block w-full text-sm text-gray-600"
                        onChange={(e) => setAttachmentFile(e.target.files?.[0] ?? null)}
                    />
                </FormItem>
            </div>
            <div className="mt-4 flex justify-end gap-2">
                <Button size="sm" variant="plain" onClick={onClose}>
                    Cancel
                </Button>
                <Button size="sm" variant="solid" loading={loading} onClick={() => void submit()}>
                    Post adjustment
                </Button>
            </div>
        </Dialog>
    )
}

export default ArAdjustmentDialog
