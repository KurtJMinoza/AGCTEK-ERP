'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import PageContainer from '@/components/shared/PageContainer'
import PageHeader from '@/components/shared/PageHeader'
import { AccountingStatusBadge } from '@/components/shared/StatusBadge'
import AdaptiveCard from '@/components/shared/AdaptiveCard'
import DataTable, { type ColumnDef } from '@/components/shared/DataTable'
import Button from '@/components/ui/Button'
import Dialog from '@/components/ui/Dialog'
import Input from '@/components/ui/Input'
import Select from '@/components/ui/Select'
import Notification from '@/components/ui/Notification'
import toast from '@/components/ui/toast'
import {
    HiOutlineClipboardList,
    HiOutlineSearch,
    HiOutlineCheckCircle,
    HiOutlineCube,
    HiOutlineTruck,
} from 'react-icons/hi'
import type {
    ExtPlatformTransaction,
    ExtPlatformStatusHistoryEntry,
} from '@/modules/sd/types/extPlatform'
import {
    extPlatformFulfillmentService,
    type ExtPickLineInput,
} from '../services/extPlatformFulfillmentService'
import { warehouseParentBreadcrumbs } from '../utils/warehousePageUi'

const ROUTE = '/modules/mm/warehouse-management/ext-platform-fulfillment'

const FULFILLMENT_STATUSES = [
    'CONFIRMED',
    'PICKING',
    'PICKED',
    'PACKING',
    'PACKED',
    'SHIPPED',
    'DELIVERED',
    'COMPLETED',
]

function pushToast(
    type: 'success' | 'danger' | 'warning',
    title: string,
    message: string,
) {
    toast.push(
        <Notification type={type} title={title} closable duration={4000}>
            {message}
        </Notification>,
        { placement: 'top-end' },
    )
}

function errorMessage(error: unknown): string {
    const e = error as {
        response?: { data?: { message?: string } }
        message?: string
    }
    return e.response?.data?.message ?? e.message ?? 'Request failed'
}

const ExtPlatformFulfillmentPage = () => {
    const parentBreadcrumbs = useMemo(
        () => warehouseParentBreadcrumbs(ROUTE),
        [],
    )
    const [rows, setRows] = useState<ExtPlatformTransaction[]>([])
    const [loading, setLoading] = useState(false)
    const [status, setStatus] = useState('')
    const [search, setSearch] = useState('')
    const [selected, setSelected] = useState<ExtPlatformTransaction | null>(
        null,
    )
    const [history, setHistory] = useState<ExtPlatformStatusHistoryEntry[]>([])
    const [picked, setPicked] = useState<Record<string, number>>({})
    const [packageReference, setPackageReference] = useState('')
    const [trackingNumber, setTrackingNumber] = useState('')
    const [courierName, setCourierName] = useState('')
    const [busy, setBusy] = useState(false)

    const load = useCallback(async () => {
        setLoading(true)
        try {
            const result = await extPlatformFulfillmentService.list({
                status: status || undefined,
                search: search || undefined,
                limit: 200,
            })
            setRows(result.data ?? [])
        } catch (error) {
            pushToast(
                'danger',
                'Unable to load fulfillment orders',
                errorMessage(error),
            )
        } finally {
            setLoading(false)
        }
    }, [status, search])

    useEffect(() => {
        void load()
    }, [load])

    const openOrder = useCallback(async (tx: ExtPlatformTransaction) => {
        try {
            const detail = await extPlatformFulfillmentService.get(tx.id)
            setSelected(detail)
            setPicked(
                Object.fromEntries(
                    detail.lines.map((line) => [
                        line.id,
                        line.pickedQuantity ?? 0,
                    ]),
                ),
            )
            setPackageReference(detail.packageReference ?? '')
            setTrackingNumber(detail.trackingNumber ?? '')
            setCourierName(detail.courierName ?? '')
            setHistory(await extPlatformFulfillmentService.history(tx.id))
        } catch (error) {
            pushToast(
                'danger',
                'Unable to open fulfillment order',
                errorMessage(error),
            )
        }
    }, [])

    const run = useCallback(
        async (action: () => Promise<ExtPlatformTransaction>, ok: string) => {
            if (!selected) return
            setBusy(true)
            try {
                const updated = await action()
                setSelected(updated)
                pushToast('success', 'Fulfillment updated', ok)
                await load()
                try {
                    setHistory(
                        await extPlatformFulfillmentService.history(updated.id),
                    )
                } catch {
                    // Status history is audit-only; keep the workflow usable.
                }
            } catch (error) {
                pushToast(
                    'danger',
                    'Fulfillment action failed',
                    errorMessage(error),
                )
            } finally {
                setBusy(false)
            }
        },
        [selected, load],
    )

    const recordPick = useCallback(
        (completePicking: boolean) => {
            if (!selected) return
            const lines: ExtPickLineInput[] = selected.lines.map((line) => ({
                lineId: line.id,
                pickedQuantity: Number(picked[line.id] ?? 0),
                warehouseId:
                    line.warehouseId ?? selected.warehouseId ?? undefined,
                storageBinId: line.storageBinId ?? undefined,
                batchId: line.batchId ?? undefined,
                batchNumber: line.batchNumber ?? undefined,
                lotNumber: line.lotNumber ?? undefined,
            }))
            return run(
                () =>
                    extPlatformFulfillmentService.recordPick(
                        selected.id,
                        lines,
                        completePicking,
                    ),
                completePicking
                    ? 'Picking completed.'
                    : 'Pick quantities saved.',
            )
        },
        [selected, picked, run],
    )

    const columns = useMemo<ColumnDef<ExtPlatformTransaction>[]>(
        () => [
            {
                header: 'Order',
                accessorKey: 'transactionNumber',
                size: 150,
                cell: ({ row }) => (
                    <div>
                        <div className="font-mono text-xs font-semibold text-primary">
                            {row.original.transactionNumber}
                        </div>
                        <div className="text-xs text-gray-500">
                            {row.original.salesSource?.name ?? '—'}
                        </div>
                    </div>
                ),
            },
            {
                header: 'Customer',
                accessorKey: 'customerName',
                size: 170,
                cell: ({ row }) => row.original.customerName ?? '—',
            },
            {
                header: 'Warehouse',
                accessorKey: 'warehouseId',
                size: 150,
                cell: ({ row }) =>
                    row.original.warehouseId ? 'Assigned' : 'Not assigned',
            },
            {
                header: 'Fulfillment',
                accessorKey: 'fulfillmentStatus',
                size: 140,
                cell: ({ row }) => row.original.fulfillmentStatus ?? '—',
            },
            {
                header: 'Accounting posting',
                accessorKey: 'accountingStatus',
                size: 130,
                cell: ({ row }) =>
                    <AccountingStatusBadge status={row.original.accountingStatus} />,
            },
            {
                header: 'Financial settlement',
                accessorKey: 'financialSettlementStatus',
                size: 160,
                cell: ({ row }) => (row.original.financialSettlementStatus ?? row.original.settlementStatus ?? 'PENDING').replaceAll('_', ' '),
            },
            {
                header: 'Total',
                accessorKey: 'grandTotal',
                size: 120,
                cell: ({ row }) =>
                    Number(row.original.grandTotal).toLocaleString(),
            },
            {
                header: 'Status',
                accessorKey: 'status',
                size: 110,
                cell: ({ row }) => (
                    <span className="rounded bg-gray-100 px-2 py-1 text-xs font-semibold dark:bg-gray-700">
                        {row.original.status}
                    </span>
                ),
            },
        ],
        [],
    )

    const currentStatus = selected?.status

    return (
        <PageContainer>
            <PageHeader
                breadcrumbs={parentBreadcrumbs}
                title="External Sales Fulfillment"
                description="Pick, pack and issue Shopee, Lazada and other external channel orders. SD and MM share one transaction and status."
            />
            <AdaptiveCard className="mt-4">
                <div className="mb-4 flex flex-wrap gap-3">
                    <div className="flex items-center gap-2">
                        <HiOutlineSearch className="text-gray-400" />
                        <Input
                            placeholder="Search order / reference"
                            value={search}
                            onChange={(e) => setSearch(e.target.value)}
                        />
                    </div>
                    <Select
                        value={status}
                        onChange={(value) => setStatus(String(value ?? ''))}
                    >
                        <option value="">All fulfillment stages</option>
                        {FULFILLMENT_STATUSES.map((s) => (
                            <option key={s} value={s}>
                                {s}
                            </option>
                        ))}
                    </Select>
                    <Button
                        size="sm"
                        onClick={() => void load()}
                        disabled={loading}
                    >
                        Refresh
                    </Button>
                </div>
                <DataTable<ExtPlatformTransaction>
                    columns={columns}
                    data={rows}
                    loading={loading}
                    compact
                    noData={!loading && rows.length === 0}
                    onRowClick={(row) => void openOrder(row)}
                />
            </AdaptiveCard>

            <Dialog
                isOpen={Boolean(selected)}
                onClose={() => setSelected(null)}
                onRequestClose={() => setSelected(null)}
                width={900}
            >
                {selected && (
                    <div className="max-h-[75vh] overflow-y-auto p-5">
                        <h5 className="mb-3 text-lg font-semibold">
                            {selected.transactionNumber}
                        </h5>
                        <div className="mb-4 flex flex-wrap gap-x-6 gap-y-1 text-sm">
                            <span>
                                <b>Channel:</b>{' '}
                                {selected.salesSource?.name ?? '—'}
                            </span>
                            <span>
                                <b>Status:</b> {selected.status}
                            </span>
                            <span>
                                <b>Fulfillment:</b>{' '}
                                {selected.fulfillmentStatus ?? '—'}
                            </span>
                            <span>
                                <b>Accounting posting:</b>{' '}
                                <AccountingStatusBadge status={selected.accountingPostingStatus ?? selected.accountingStatus} />
                            </span>
                            <span><b>Financial settlement:</b> {selected.financialSettlementStatus ?? selected.settlementStatus ?? 'PENDING'}</span>
                            <span>
                                <b>Revenue policy:</b>{' '}
                                {selected.salesSource
                                    ?.revenueRecognitionPolicy ?? '—'}
                            </span>
                        </div>
                        {selected.isCompanyInventory && (
                            <div className="mb-4 rounded border p-3 text-sm">
                                <div className="font-semibold">
                                    MM warehouse records
                                </div>
                                <div>
                                    Reservation:{' '}
                                    {selected.reservationHeaderId ?? 'Missing'}
                                </div>
                                {selected.mmFulfillment?.pickingTasks.map(
                                    (task) => (
                                        <div key={task.id}>
                                            Pick {task.taskNumber}:{' '}
                                            {task.status} ·{' '}
                                            {Number(task.pickedQty)} /{' '}
                                            {Number(task.requiredQty)} ·{' '}
                                            {task.warehouse?.name ??
                                                'Warehouse'}{' '}
                                            · Bin {task.sourceBin?.code ?? '—'}
                                        </div>
                                    ),
                                )}
                                <div>
                                    Package:{' '}
                                    {selected.mmFulfillment?.package
                                        ? `${selected.mmFulfillment.package.packageNumber} · ${selected.mmFulfillment.package.status}`
                                        : 'Not created'}
                                </div>
                                <div>
                                    Shipment:{' '}
                                    {selected.mmFulfillment?.package?.shipment
                                        ?.reference ?? 'Pending MM/SCM release'}
                                </div>
                                <div className="mt-2 flex gap-4 text-primary">
                                    <Link href="/modules/mm/warehouse-management/picking">
                                        Open MM Picking
                                    </Link>
                                    <Link href="/modules/mm/warehouse-management/packing">
                                        Open MM Packing
                                    </Link>
                                </div>
                                {[
                                    'PACKED',
                                    'SHIPPED',
                                    'DELIVERED',
                                    'COMPLETED',
                                ].includes(selected.status) &&
                                    !selected.shipmentId && (
                                        <p className="mt-2 text-amber-700">
                                            SCM shipment is missing. Record
                                            package dimensions, tracking and
                                            delivery address in MM Packing, then
                                            release it to SCM.
                                        </p>
                                    )}
                            </div>
                        )}

                        <table className="mb-5 w-full border-collapse text-sm">
                            <thead>
                                <tr className="border-b text-left text-xs uppercase text-gray-500">
                                    <th className="p-2">Item</th>
                                    <th className="p-2">Ordered</th>
                                    <th className="p-2">Reserved</th>
                                    <th className="p-2">Picked</th>
                                    <th className="p-2">Packed</th>
                                    <th className="p-2">Remaining</th>
                                    <th className="p-2">
                                        Bin / Batch / Lot / Expiry
                                    </th>
                                </tr>
                            </thead>
                            <tbody>
                                {selected.lines.map((line) => {
                                    const ordered = Number(line.quantity)
                                    const pickedQty = Number(
                                        picked[line.id] ??
                                            line.pickedQuantity ??
                                            0,
                                    )
                                    const packedQty = Number(
                                        line.packedQuantity ?? 0,
                                    )
                                    return (
                                        <tr key={line.id} className="border-b">
                                            <td className="p-2">
                                                <div>
                                                    {line.productName ??
                                                        line.materialName ??
                                                        line.sku}
                                                </div>
                                                <div className="text-xs text-gray-500">
                                                    {line.materialCode ?? '—'}
                                                </div>
                                            </td>
                                            <td className="p-2">{ordered}</td>
                                            <td className="p-2">
                                                {Number(
                                                    line.reservedQuantity ?? 0,
                                                )}
                                            </td>
                                            <td className="p-2">
                                                {currentStatus === 'PICKING' ? (
                                                    <Input
                                                        type="number"
                                                        min={0}
                                                        max={ordered}
                                                        value={pickedQty}
                                                        onChange={(e) =>
                                                            setPicked((p) => ({
                                                                ...p,
                                                                [line.id]:
                                                                    Number(
                                                                        e.target
                                                                            .value,
                                                                    ),
                                                            }))
                                                        }
                                                        className="w-20"
                                                    />
                                                ) : (
                                                    pickedQty
                                                )}
                                            </td>
                                            <td className="p-2">{packedQty}</td>
                                            <td className="p-2">
                                                {ordered - pickedQty}
                                            </td>
                                            <td className="p-2 text-xs">
                                                {[
                                                    line.storageBinId ?? '—',
                                                    line.batchNumber ?? '—',
                                                    line.lotNumber ?? '—',
                                                    line.expiryDate ?? '—',
                                                ].join(' / ')}
                                            </td>
                                        </tr>
                                    )
                                })}
                            </tbody>
                        </table>

                        <div className="mb-5 flex flex-wrap gap-2">
                            {(currentStatus === 'CONFIRMED' ||
                                (currentStatus === 'PICKING' &&
                                    selected.lines.some(
                                        (line) =>
                                            Number(line.quantity) > 0 &&
                                            Number(
                                                line.reservedQuantity ?? 0,
                                            ) <= 0,
                                    ))) && (
                                <Button
                                    size="sm"
                                    variant="solid"
                                    disabled={busy}
                                    icon={<HiOutlineClipboardList />}
                                    onClick={() =>
                                        void run(
                                            () =>
                                                extPlatformFulfillmentService.startPicking(
                                                    selected.id,
                                                ),
                                            currentStatus === 'PICKING'
                                                ? 'Stock re-reserved.'
                                                : 'Picking started.',
                                        )
                                    }
                                >
                                    {currentStatus === 'PICKING'
                                        ? 'Re-reserve Stock'
                                        : 'Start Picking'}
                                </Button>
                            )}
                            {currentStatus === 'PICKING' && (
                                <>
                                    <Button
                                        size="sm"
                                        disabled={busy}
                                        onClick={() => void recordPick(false)}
                                    >
                                        Save Pick Quantities
                                    </Button>
                                    <Button
                                        size="sm"
                                        variant="solid"
                                        disabled={busy}
                                        icon={<HiOutlineCheckCircle />}
                                        onClick={() => void recordPick(true)}
                                    >
                                        Confirm Picked Quantities
                                    </Button>
                                </>
                            )}
                            {currentStatus === 'PICKED' && (
                                <Button
                                    size="sm"
                                    variant="solid"
                                    disabled={busy}
                                    icon={<HiOutlineCube />}
                                    onClick={() =>
                                        void run(
                                            () =>
                                                extPlatformFulfillmentService.startPacking(
                                                    selected.id,
                                                ),
                                            'Packing started.',
                                        )
                                    }
                                >
                                    Start Packing
                                </Button>
                            )}
                            {currentStatus === 'PACKING' && (
                                <div className="flex flex-wrap items-center gap-2">
                                    <Input
                                        placeholder="Package reference"
                                        value={packageReference}
                                        onChange={(e) =>
                                            setPackageReference(e.target.value)
                                        }
                                    />
                                    <Button
                                        size="sm"
                                        variant="solid"
                                        disabled={busy}
                                        icon={<HiOutlineCheckCircle />}
                                        onClick={() =>
                                            void run(
                                                () =>
                                                    extPlatformFulfillmentService.verifyPacking(
                                                        selected.id,
                                                        {
                                                            verified: true,
                                                            packageReference,
                                                        },
                                                    ),
                                                'Packing verified.',
                                            )
                                        }
                                    >
                                        Verify Packing
                                    </Button>
                                </div>
                            )}
                            {currentStatus === 'PACKED' && (
                                <div className="flex flex-wrap items-center gap-2">
                                    <Input
                                        placeholder="Tracking number"
                                        value={trackingNumber}
                                        onChange={(e) =>
                                            setTrackingNumber(e.target.value)
                                        }
                                    />
                                    <Input
                                        placeholder="Courier"
                                        value={courierName}
                                        onChange={(e) =>
                                            setCourierName(e.target.value)
                                        }
                                    />
                                    <Button
                                        size="sm"
                                        variant="solid"
                                        disabled={busy}
                                        icon={<HiOutlineTruck />}
                                        onClick={() =>
                                            void run(
                                                () =>
                                                    extPlatformFulfillmentService.ship(
                                                        selected.id,
                                                        {
                                                            trackingNumber,
                                                            courierName,
                                                        },
                                                    ),
                                                'Goods Issue posted; order shipped.',
                                            )
                                        }
                                    >
                                        Ship / Goods Issue
                                    </Button>
                                </div>
                            )}
                        </div>

                        <h6 className="mb-2 text-sm font-semibold">
                            Audit trail
                        </h6>
                        <div className="space-y-1 text-xs">
                            {history.length === 0 && (
                                <div className="text-gray-500">
                                    No transitions recorded.
                                </div>
                            )}
                            {history.map((entry) => (
                                <div
                                    key={entry.id}
                                    className="flex gap-3 border-b py-1"
                                >
                                    <span className="font-mono">
                                        {entry.toStatus}
                                    </span>
                                    <span>{entry.action}</span>
                                    <span>
                                        {entry.actorName ??
                                            entry.actorId ??
                                            '—'}
                                    </span>
                                    <span>
                                        {new Date(
                                            entry.createdAt,
                                        ).toLocaleString()}
                                    </span>
                                </div>
                            ))}
                        </div>
                    </div>
                )}
            </Dialog>
        </PageContainer>
    )
}

export default ExtPlatformFulfillmentPage
