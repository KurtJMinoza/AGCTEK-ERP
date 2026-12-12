'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import PageContainer from '@/components/shared/PageContainer'
import PageHeader from '@/components/shared/PageHeader'
import AdaptiveCard from '@/components/shared/AdaptiveCard'
import DataTable, { type ColumnDef } from '@/components/shared/DataTable'
import ProcurementResponsiveTable, {
    type ColumnDef as PrcColumnDef,
} from '@/modules/mm/procurement/components/ProcurementResponsiveTable'
import {
    PrcAnimatedStatus,
    PrcDocNumberCell,
    PrcPlainCell,
    PRC_INVOICE_STATUS,
    PRC_MATCH_STATUS,
    prcStatusTone,
} from '@/modules/mm/procurement/components/procurementTableUi'
import { procurementParentBreadcrumbs } from '@/modules/mm/procurement/utils/procurementPageUi'
import Button from '@/components/ui/Button'
import Tag from '@/components/ui/Tag'
import Notification from '@/components/ui/Notification'
import toast from '@/components/ui/toast'
import { threeWayMatchService } from '../services/threeWayMatchService'
import SupplierInvoiceAttachmentsPanel from '../components/SupplierInvoiceAttachmentsPanel'
import type { MatchPreviewResult, SupplierInvoice } from '../types'

const ROUTE = '/modules/mm/procurement/three-way-match'

const ThreeWayMatchPage = () => {
    const parentBreadcrumbs = procurementParentBreadcrumbs(ROUTE)
    const [rows, setRows] = useState<SupplierInvoice[]>([])
    const [loading, setLoading] = useState(false)
    const [selectedId, setSelectedId] = useState<string | null>(null)
    const [detail, setDetail] = useState<SupplierInvoice | null>(null)
    const [preview, setPreview] = useState<MatchPreviewResult | null>(null)
    const [detailLoading, setDetailLoading] = useState(false)

    const load = useCallback(async () => {
        setLoading(true)
        try {
            const res = await threeWayMatchService.listInvoices({ limit: 100 })
            setRows(
                res.data.filter((r) =>
                    [
                        'SUBMITTED',
                        'MATCHED',
                        'PARTIALLY_MATCHED',
                        'VARIANCE',
                        'BLOCKED',
                        'APPROVED',
                        'POSTED',
                    ].includes(r.status) ||
                        ['SUBMITTED', 'UNDER_REVIEW', 'APPROVED', 'POSTED'].includes(
                            r.lifecycleStatus ?? '',
                        ),
                ),
            )
        } catch (e: any) {
            toast.push(
                <Notification type="danger" title="Error" closable>
                    {e?.response?.data?.message || 'Load failed'}
                </Notification>,
            )
        } finally {
            setLoading(false)
        }
    }, [])

    const loadDetail = useCallback(async (id: string) => {
        setDetailLoading(true)
        try {
            const [invoice, matchPreview] = await Promise.all([
                threeWayMatchService.getInvoice(id),
                threeWayMatchService.matchPreview(id),
            ])
            setDetail(invoice)
            setPreview(matchPreview)
            setSelectedId(id)
        } catch (e: any) {
            toast.push(
                <Notification type="danger" title="Detail" closable>
                    {e?.response?.data?.message || e.message}
                </Notification>,
            )
        } finally {
            setDetailLoading(false)
        }
    }, [])

    useEffect(() => {
        load()
    }, [load])

    const qtyColumns = useMemo<ColumnDef<any>[]>(
        () => [
            { header: 'Line', accessorKey: 'lineNumber', size: 60 },
            {
                header: 'Item',
                cell: ({ row }) => (
                    <div>
                        <div className="font-medium">
                            {row.original.materialCode || row.original.materialId}
                        </div>
                        <div className="text-xs text-gray-500">
                            {row.original.materialName || '—'}
                        </div>
                    </div>
                ),
            },
            { header: 'PO Qty', accessorKey: 'poQuantity', size: 90 },
            { header: 'Received', accessorKey: 'receivedQuantity', size: 90 },
            { header: 'Prev. Invoiced', accessorKey: 'previouslyInvoiced', size: 110 },
            { header: 'Current Invoice', accessorKey: 'currentInvoiceQuantity', size: 120 },
            { header: 'Remaining', accessorKey: 'remainingInvoiceable', size: 100 },
            {
                header: 'Variance',
                cell: ({ row }) => (
                    <span
                        className={
                            Number(row.original.quantityVariance) !== 0
                                ? 'font-semibold text-amber-700'
                                : undefined
                        }
                    >
                        {row.original.quantityVariance}
                    </span>
                ),
            },
            {
                header: 'Result',
                cell: ({ row }) => (
                    <Tag>{row.original.matchStatus}</Tag>
                ),
            },
        ],
        [],
    )

    const amountColumns = useMemo<ColumnDef<any>[]>(
        () => [
            { header: 'Line', accessorKey: 'lineNumber', size: 60 },
            { header: 'PO Price', accessorKey: 'poUnitPrice', size: 100 },
            { header: 'Invoice Price', accessorKey: 'invoiceUnitPrice', size: 110 },
            { header: 'GR Value', accessorKey: 'grValuation', size: 110 },
            { header: 'Invoice Net', accessorKey: 'invoiceNet', size: 110 },
            {
                header: 'Price Variance',
                cell: ({ row }) => (
                    <span
                        className={
                            Number(row.original.priceVariance) !== 0
                                ? 'font-semibold text-amber-700'
                                : undefined
                        }
                    >
                        {row.original.priceVariance}
                    </span>
                ),
            },
            { header: 'Tax Variance', accessorKey: 'taxVariance', size: 110 },
            { header: 'Line Total', accessorKey: 'lineTotal', size: 110 },
        ],
        [],
    )

    const columns = useMemo<PrcColumnDef<SupplierInvoice>[]>(
        () => [
            {
                header: 'Invoice',
                accessorKey: 'invoiceNumber',
                cell: ({ row }) => (
                    <button
                        type="button"
                        className="text-left"
                        onClick={() => loadDetail(row.original.id)}
                    >
                        <PrcDocNumberCell
                            icon="invoice"
                            primary={row.original.invoiceNumber}
                            secondary={
                                row.original.supplierInvoiceReference ||
                                row.original.purchaseOrder?.poNumber
                            }
                        />
                    </button>
                ),
            },
            {
                header: 'Lifecycle',
                cell: ({ row }) => (
                    <PrcAnimatedStatus
                        status={row.original.lifecycleStatus || row.original.status}
                        tone={prcStatusTone(
                            row.original.lifecycleStatus || row.original.status,
                            PRC_INVOICE_STATUS,
                        )}
                    />
                ),
            },
            {
                header: 'Matching',
                cell: ({ row }) => (
                    <PrcAnimatedStatus
                        status={
                            row.original.matchingStatus ||
                            row.original.matchStatus ||
                            'PENDING'
                        }
                        tone={prcStatusTone(
                            row.original.matchingStatus ||
                                row.original.matchStatus ||
                                'PENDING',
                            PRC_MATCH_STATUS,
                        )}
                    />
                ),
            },
            {
                header: 'Posting',
                cell: ({ row }) => (
                    <PrcPlainCell>{row.original.postingStatus || 'NOT_POSTED'}</PrcPlainCell>
                ),
            },
            {
                header: 'Payment',
                cell: ({ row }) => (
                    <PrcPlainCell>
                        {row.original.paymentControlStatus ||
                            (row.original.paymentEligible ? 'UNBLOCKED' : 'PAYMENT_BLOCKED')}
                    </PrcPlainCell>
                ),
            },
            {
                header: 'Actions',
                cell: ({ row }) => (
                    <div className="flex flex-wrap gap-1">
                        <Button size="xs" onClick={() => loadDetail(row.original.id)}>
                            Verify
                        </Button>
                        {[
                            'SUBMITTED',
                            'VARIANCE',
                            'BLOCKED',
                            'PARTIALLY_MATCHED',
                            'UNDER_REVIEW',
                        ].includes(row.original.status) ||
                        ['SUBMITTED', 'UNDER_REVIEW'].includes(
                            row.original.lifecycleStatus ?? '',
                        ) ? (
                            <Button
                                size="xs"
                                variant="solid"
                                onClick={async () => {
                                    try {
                                        const r = await threeWayMatchService.runMatch(
                                            row.original.id,
                                        )
                                        toast.push(
                                            <Notification type="success" title="Match" closable>
                                                Result: {r.matchingStatus || r.status}
                                            </Notification>,
                                        )
                                        await load()
                                        await loadDetail(row.original.id)
                                    } catch (e: any) {
                                        toast.push(
                                            <Notification type="danger" title="Fail" closable>
                                                {e?.response?.data?.message || e.message}
                                            </Notification>,
                                        )
                                    }
                                }}
                            >
                                Run Match
                            </Button>
                        ) : null}
                        {['MATCHED', 'PARTIALLY_MATCHED'].includes(row.original.status) ||
                        ['MATCHED', 'PARTIALLY_MATCHED', 'EXCEPTION_APPROVED'].includes(
                            row.original.matchingStatus ?? '',
                        ) ? (
                            <Button
                                size="xs"
                                onClick={async () => {
                                    try {
                                        await threeWayMatchService.approveInvoice(
                                            row.original.id,
                                            { approvedBy: 'mm-user' },
                                        )
                                        toast.push(
                                            <Notification type="success" title="Approved" closable>
                                                Invoice approved for AP posting
                                            </Notification>,
                                        )
                                        await load()
                                        await loadDetail(row.original.id)
                                    } catch (e: any) {
                                        toast.push(
                                            <Notification type="danger" title="Fail" closable>
                                                {e?.response?.data?.message || e.message}
                                            </Notification>,
                                        )
                                    }
                                }}
                            >
                                Approve
                            </Button>
                        ) : null}
                    </div>
                ),
            },
        ],
        [load, loadDetail],
    )

    return (
        <PageContainer>
            <PageHeader
                breadcrumbs={parentBreadcrumbs}
                title="Invoice Verification"
                description="Compare supplier invoices to purchase orders and goods receipts with separate lifecycle, matching, posting and payment-control statuses."
                actions={
                    <Button variant="solid" onClick={load}>
                        Refresh
                    </Button>
                }
            />

            <div className="grid gap-4 xl:grid-cols-5">
                <AdaptiveCard className="xl:col-span-2">
                    <ProcurementResponsiveTable
                        columns={columns}
                        data={rows}
                        loading={loading}
                        getRowId={(row) => row.id}
                        tableMinWidthClass="min-w-[760px]"
                    />
                </AdaptiveCard>

                <div className="space-y-4 xl:col-span-3">
                    {!selectedId ? (
                        <AdaptiveCard>
                            <p className="text-sm text-gray-500">
                                Select an invoice and open Verify to review quantity and price
                                comparisons, exceptions, required actions, and supporting
                                documents.
                            </p>
                        </AdaptiveCard>
                    ) : detailLoading ? (
                        <AdaptiveCard>
                            <p className="text-sm text-gray-500">Loading verification detail…</p>
                        </AdaptiveCard>
                    ) : detail ? (
                        <>
                            <AdaptiveCard>
                                <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
                                    <div>
                                        <h3 className="text-base font-semibold">
                                            {detail.invoiceNumber}
                                        </h3>
                                        <p className="text-sm text-gray-500">
                                            Supplier ref:{' '}
                                            {detail.supplierInvoiceReference || '—'} · PO{' '}
                                            {detail.purchaseOrder?.poNumber ||
                                                detail.purchaseOrderId}{' '}
                                            · Mode {detail.matchingMode || 'THREE_WAY'}
                                        </p>
                                    </div>
                                    <div className="flex flex-wrap gap-2">
                                        <Tag>
                                            Lifecycle: {detail.lifecycleStatus || detail.status}
                                        </Tag>
                                        <Tag>
                                            Matching:{' '}
                                            {detail.matchingStatus ||
                                                detail.matchStatus ||
                                                'PENDING'}
                                        </Tag>
                                        <Tag>
                                            Posting: {detail.postingStatus || 'NOT_POSTED'}
                                        </Tag>
                                        <Tag>
                                            Payment:{' '}
                                            {detail.paymentControlStatus ||
                                                (detail.paymentBlocked
                                                    ? 'PAYMENT_BLOCKED'
                                                    : 'UNBLOCKED')}
                                        </Tag>
                                    </div>
                                </div>

                                {preview?.requiredActions?.length ? (
                                    <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm dark:border-amber-800 dark:bg-amber-950/30">
                                        <div className="mb-1 font-semibold">Required actions</div>
                                        <ul className="list-disc space-y-1 pl-5">
                                            {preview.requiredActions.map((action) => (
                                                <li key={action}>{action}</li>
                                            ))}
                                        </ul>
                                    </div>
                                ) : null}

                                {preview?.paymentBlockReason ? (
                                    <p className="mb-3 text-sm text-rose-700">
                                        Payment block: {preview.paymentBlockReason}
                                    </p>
                                ) : null}

                                <div className="mb-2 text-sm font-semibold">
                                    Quantity comparison
                                </div>
                                <DataTable
                                    columns={qtyColumns}
                                    data={preview?.comparison?.quantityRows ?? []}
                                />

                                <div className="mb-2 mt-6 text-sm font-semibold">
                                    Price / amount comparison
                                </div>
                                <DataTable
                                    columns={amountColumns}
                                    data={preview?.comparison?.amountRows ?? []}
                                />
                            </AdaptiveCard>

                            <AdaptiveCard>
                                <div className="mb-2 text-sm font-semibold">
                                    Match exceptions
                                </div>
                                {(detail.exceptions ?? []).length === 0 ? (
                                    <p className="text-sm text-gray-500">
                                        No open exceptions on this invoice.
                                    </p>
                                ) : (
                                    <ul className="space-y-2 text-sm">
                                        {(detail.exceptions ?? []).map((ex) => (
                                            <li
                                                key={ex.id}
                                                className="rounded border border-gray-200 p-2 dark:border-gray-700"
                                            >
                                                <div className="font-medium">
                                                    {ex.varianceType} · {ex.severity} ·{' '}
                                                    {ex.status}
                                                </div>
                                                <div>{ex.message}</div>
                                            </li>
                                        ))}
                                    </ul>
                                )}
                            </AdaptiveCard>

                            <AdaptiveCard>
                                <div className="mb-2 text-sm font-semibold">
                                    Supporting documents
                                </div>
                                <SupplierInvoiceAttachmentsPanel
                                    invoiceId={detail.id}
                                    attachments={detail.attachments ?? []}
                                    readOnly={['POSTED', 'CANCELLED', 'REVERSED'].includes(
                                        detail.lifecycleStatus || detail.status,
                                    )}
                                    onChanged={() => void loadDetail(detail.id)}
                                />
                            </AdaptiveCard>

                            <AdaptiveCard>
                                <div className="mb-2 text-sm font-semibold">
                                    Approval / posting history
                                </div>
                                <dl className="grid gap-2 text-sm sm:grid-cols-2">
                                    <div>
                                        <dt className="text-gray-500">Approved by</dt>
                                        <dd>{detail.approvedBy || '—'} {detail.approvedAt || ''}</dd>
                                    </div>
                                    <div>
                                        <dt className="text-gray-500">Posted by</dt>
                                        <dd>{detail.postedBy || '—'} {detail.postedAt || ''}</dd>
                                    </div>
                                    <div>
                                        <dt className="text-gray-500">Journal</dt>
                                        <dd>
                                            {detail.ficoApDocuments?.[0]?.journalEntry
                                                ?.documentNumber || 'Not posted'}
                                        </dd>
                                    </div>
                                    <div>
                                        <dt className="text-gray-500">Accounting preview</dt>
                                        <dd>
                                            Posts after approval through the centralized AP engine
                                            (GR/IR, tax, PPV by determination, AP recon).
                                        </dd>
                                    </div>
                                </dl>
                            </AdaptiveCard>
                        </>
                    ) : null}
                </div>
            </div>
        </PageContainer>
    )
}

export default ThreeWayMatchPage
