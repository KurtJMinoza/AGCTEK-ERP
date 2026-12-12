'use client'

import { useState } from 'react'
import Button from '@/components/ui/Button'
import Select from '@/components/ui/Select'
import Upload from '@/components/ui/Upload'
import Notification from '@/components/ui/Notification'
import toast from '@/components/ui/toast'
import { threeWayMatchService } from '../services/threeWayMatchService'
import type { SupplierInvoiceAttachment } from '../types'

const MAX_BYTES = 10 * 1024 * 1024
const ACCEPTED = '.pdf,.png,.jpg,.jpeg,.gif,.webp,.doc,.docx,.xls,.xlsx,.csv,.txt'

const DOC_TYPES = [
    { value: 'SUPPLIER_INVOICE', label: 'Supplier invoice' },
    { value: 'DELIVERY_RECEIPT', label: 'Delivery receipt' },
    { value: 'PURCHASE_ORDER', label: 'Purchase order' },
    { value: 'GOODS_RECEIPT', label: 'Goods receipt' },
    { value: 'SERVICE_ACCEPTANCE', label: 'Service acceptance' },
    { value: 'BILLING_STATEMENT', label: 'Billing statement' },
    { value: 'OTHER', label: 'Other' },
]

function toBase64(file: File) {
    return new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '')
        reader.onerror = () => reject(reader.error ?? new Error('Could not read the file'))
        reader.readAsDataURL(file)
    })
}

type Props = {
    invoiceId: string
    attachments: SupplierInvoiceAttachment[]
    readOnly?: boolean
    onChanged?: () => void
}

const SupplierInvoiceAttachmentsPanel = ({
    invoiceId,
    attachments,
    readOnly,
    onChanged,
}: Props) => {
    const [documentType, setDocumentType] = useState('SUPPLIER_INVOICE')
    const [busy, setBusy] = useState(false)

    const upload = async (files: File[]) => {
        const file = files[0]
        if (!file) return
        if (file.size > MAX_BYTES) {
            toast.push(
                <Notification type="danger" title="Upload" closable>
                    {file.name} exceeds the 10 MB limit
                </Notification>,
            )
            return
        }
        setBusy(true)
        try {
            await threeWayMatchService.uploadAttachment(invoiceId, {
                fileName: file.name,
                mimeType: file.type || undefined,
                documentType,
                contentBase64: await toBase64(file),
            })
            toast.push(
                <Notification type="success" title="Uploaded" closable>
                    {file.name} attached as {documentType}
                </Notification>,
            )
            onChanged?.()
        } catch (e: any) {
            toast.push(
                <Notification type="danger" title="Upload failed" closable>
                    {e?.response?.data?.message || e.message}
                </Notification>,
            )
        } finally {
            setBusy(false)
        }
    }

    const remove = async (attachmentId: string) => {
        setBusy(true)
        try {
            await threeWayMatchService.removeAttachment(invoiceId, attachmentId)
            onChanged?.()
        } catch (e: any) {
            toast.push(
                <Notification type="danger" title="Remove failed" closable>
                    {e?.response?.data?.message || e.message}
                </Notification>,
            )
        } finally {
            setBusy(false)
        }
    }

    return (
        <div className="space-y-3">
            {(attachments ?? []).length === 0 ? (
                <p className="text-sm text-gray-500">
                    No supporting documents yet. A supplier invoice scan is required before
                    approval.
                </p>
            ) : (
                <ul className="space-y-2 text-sm">
                    {(attachments ?? []).map((file) => (
                        <li
                            key={file.id}
                            className="flex items-center justify-between gap-2 rounded border border-gray-200 px-2 py-1.5 dark:border-gray-700"
                        >
                            <div>
                                <div className="font-medium">
                                    {file.documentType}: {file.fileName}
                                </div>
                                <div className="text-xs text-gray-500">
                                    v{file.version}
                                    {file.fileSize
                                        ? ` · ${(file.fileSize / 1024).toFixed(0)} KB`
                                        : ''}
                                </div>
                            </div>
                            {!readOnly ? (
                                <Button
                                    size="xs"
                                    variant="plain"
                                    disabled={busy}
                                    onClick={() => void remove(file.id)}
                                >
                                    Remove
                                </Button>
                            ) : null}
                        </li>
                    ))}
                </ul>
            )}

            {!readOnly ? (
                <div className="flex flex-wrap items-end gap-3">
                    <div className="min-w-[200px]">
                        <div className="mb-1 text-xs text-gray-500">Document type</div>
                        <Select
                            size="sm"
                            options={DOC_TYPES}
                            value={DOC_TYPES.find((o) => o.value === documentType)}
                            onChange={(opt: { value: string } | null) =>
                                setDocumentType(opt?.value || 'SUPPLIER_INVOICE')
                            }
                        />
                    </div>
                    <Upload
                        accept={ACCEPTED}
                        showList={false}
                        uploadLimit={1}
                        disabled={busy}
                        onChange={(files) => void upload(files)}
                    >
                        <Button size="sm" loading={busy} disabled={busy}>
                            Upload document
                        </Button>
                    </Upload>
                </div>
            ) : null}
        </div>
    )
}

export default SupplierInvoiceAttachmentsPanel
