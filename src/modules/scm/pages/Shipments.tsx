'use client'

import { useMemo, useState } from 'react'
import type { ColumnDef } from '@tanstack/react-table'
import Input from '@/components/ui/Input'
import Select from '@/components/ui/Select'
import Alert from '@/components/ui/Alert'
import Button from '@/components/ui/Button'
import AdaptiveCard from '@/components/shared/AdaptiveCard'
import DataTable from '@/components/shared/DataTable'
import PageContainer from '@/components/shared/PageContainer'
import PageHeader from '@/components/shared/PageHeader'
import StatusBadge from '@/components/shared/StatusBadge'
import useResourceAccess from '@/utils/hooks/useResourceAccess'
import { useShipments } from '../hooks/useShipments'
import DamageReportDialog from '../components/shipments/DamageReportDialog'
import ShipWithCourierDialog from '../components/couriers/ShipWithCourierDialog'
import { scmPageBreadcrumbs } from '../utils/breadcrumbs'
import {
    formatMovementLabel,
    formatStatusLabel,
    statusTone,
} from '../utils/status'
import type { Shipment } from '../types'

type Option = { value: string; label: string }

const statusOptions: Option[] = [
    { value: '', label: 'All statuses' },
    { value: 'DRAFT', label: 'Draft' },
    { value: 'READY', label: 'Ready' },
    { value: 'ASSIGNED', label: 'Assigned' },
    { value: 'DISPATCHED', label: 'Dispatched' },
    { value: 'IN_TRANSIT', label: 'In Transit' },
    { value: 'DELIVERED', label: 'Delivered' },
    { value: 'EXCEPTION_HOLD', label: 'Exception Hold' },
    { value: 'RETURNED', label: 'Returned' },
    { value: 'CANCELLED', label: 'Cancelled' },
]

const movementFilterOptions: Option[] = [
    { value: '', label: 'All movements' },
    { value: 'DELIVERY', label: 'Shipping' },
    { value: 'PICKUP', label: 'Pickup' },
]

const sourceFilterOptions: Option[] = [
    { value: '', label: 'All sources' },
    { value: 'SD:EXT_PLATFORM_SALE', label: 'External Platform' },
    { value: 'SD:SALES_ORDER', label: 'SD Sales Order' },
    { value: 'MM:WAREHOUSE_TRANSFER', label: 'Warehouse Transfer' },
]

export default function ShipmentsPage() {
    const { data, total, page, pageSize, loading, error, params, setParams, reload } =
        useShipments()
    const { canCreate } = useResourceAccess('scm.shipments')
    const { canCreate: canBookCourier } = useResourceAccess('scm.consignments')
    const [reportFor, setReportFor] = useState<Shipment | null>(null)
    const [courierFor, setCourierFor] = useState<Shipment | null>(null)

    const columns = useMemo<ColumnDef<Shipment>[]>(
        () => [
            {
                header: 'Reference',
                accessorKey: 'reference',
            },
            {
                header: 'Customer',
                cell: ({ row }) => row.original.customerName || '—',
            },
            {
                header: 'Type',
                cell: ({ row }) => (
                    <StatusBadge
                        tone={
                            row.original.movementType === 'PICKUP'
                                ? 'warning'
                                : 'info'
                        }
                    >
                        {formatMovementLabel(row.original.movementType)}
                    </StatusBadge>
                ),
            },
            {
                header: 'Carried by',
                cell: ({ row }) => {
                    const consignment = row.original.courierConsignment
                    if (row.original.executionMode !== 'THIRD_PARTY' || !consignment) {
                        return <span className="text-sm text-gray-500">Own fleet</span>
                    }
                    return (
                        <div>
                            <p className="text-sm font-medium">{consignment.carrier.name}</p>
                            <p className="text-xs text-gray-500">
                                {consignment.trackingNumber ?? '—'} ·{' '}
                                {formatStatusLabel(consignment.status)}
                            </p>
                        </div>
                    )
                },
            },
            {
                header: 'Ship-to / return',
                accessorKey: 'destAddress',
            },
            {
                header: 'Material',
                cell: ({ row }) => row.original.materialCode || '—',
            },
            {
                header: 'Ext. order / pkg',
                cell: ({ row }) =>
                    row.original.externalOrderId ||
                    (row.original.packageId
                        ? row.original.packageId.slice(0, 8)
                        : '—'),
            },
            {
                header: 'Source',
                cell: ({ row }) =>
                    row.original.externalPlatformName ||
                    row.original.externalOrderRef ||
                    (row.original.sourceModule
                        ? `${row.original.sourceModule}${row.original.sourceDocumentType ? ` · ${row.original.sourceDocumentType}` : ''}`
                        : '—'),
            },
            {
                header: 'Quantity',
                cell: ({ row }) =>
                    (row.original.quantity ?? 0).toLocaleString(),
            },
            {
                header: 'Status',
                cell: ({ row }) => (
                    <StatusBadge tone={statusTone(row.original.status)}>
                        {formatStatusLabel(row.original.status)}
                    </StatusBadge>
                ),
            },
            {
                header: 'Transportation',
                cell: ({ row }) => {
                    const consignment = row.original.courierConsignment
                    return (
                        <StatusBadge
                            tone={statusTone(
                                consignment?.status ?? row.original.status,
                            )}
                        >
                            {formatStatusLabel(
                                consignment?.status ?? row.original.status,
                            )}
                        </StatusBadge>
                    )
                },
            },
            {
                header: 'Updated',
                cell: ({ row }) =>
                    new Date(row.original.updatedAt).toLocaleString(),
            },
            {
                id: 'actions',
                header: '',
                cell: ({ row }) => {
                    const s = row.original
                    const canShipWithCourier =
                        canBookCourier &&
                        s.status === 'READY' &&
                        s.movementType === 'DELIVERY' &&
                        s.executionMode !== 'THIRD_PARTY'
                    const canReportDamage =
                        canCreate &&
                        (s.status === 'DELIVERED' || s.status === 'EXCEPTION_HOLD')
                    if (!canShipWithCourier && !canReportDamage) return null
                    return (
                        <div className="flex justify-end gap-1">
                            {canShipWithCourier ? (
                                <Button size="xs" onClick={() => setCourierFor(s)}>
                                    Ship with courier
                                </Button>
                            ) : null}
                            {canReportDamage ? (
                                <Button size="xs" onClick={() => setReportFor(s)}>
                                    Report damage
                                </Button>
                            ) : null}
                        </div>
                    )
                },
            },
        ],
        [canCreate, canBookCourier],
    )

    return (
        <PageContainer>
            <PageHeader
                title="Shipments"
                description="Shipments released from MM packing. READY shipments go on our trucks in Load Building, or out with a third-party courier."
                breadcrumbs={scmPageBreadcrumbs('Shipments')}
            />

            {error ? (
                <Alert
                    showIcon
                    type="danger"
                    className="mb-4"
                    title="API error"
                >
                    {error}
                </Alert>
            ) : null}

            <AdaptiveCard className="mb-4">
                <div className="flex flex-col gap-3 md:flex-row md:items-center">
                    <Input
                        className="md:max-w-xs"
                        placeholder="Search reference, customer, address…"
                        value={params.search ?? ''}
                        onChange={(e) =>
                            setParams((current) => ({
                                ...current,
                                page: 1,
                                search: e.target.value,
                            }))
                        }
                    />
                    <Select
                        className="md:w-56"
                        options={statusOptions}
                        value={
                            statusOptions.find(
                                (option) =>
                                    option.value === (params.status ?? ''),
                            ) ?? statusOptions[0]
                        }
                        onChange={(option) =>
                            setParams((current) => ({
                                ...current,
                                page: 1,
                                status:
                                    (option as Option | null)?.value ||
                                    undefined,
                            }))
                        }
                    />
                    <Select
                        className="md:w-48"
                        options={movementFilterOptions}
                        value={
                            movementFilterOptions.find(
                                (option) =>
                                    option.value ===
                                    (params.movementType ?? ''),
                            ) ?? movementFilterOptions[0]
                        }
                        onChange={(option) =>
                            setParams((current) => ({
                                ...current,
                                page: 1,
                                movementType:
                                    (option as Option | null)?.value ||
                                    undefined,
                            }))
                        }
                    />
                    <Select
                        className="md:w-56"
                        options={sourceFilterOptions}
                        value={
                            sourceFilterOptions.find((option) =>
                                option.value ===
                                    `${params.sourceModule ?? ''}:${params.sourceDocumentType ?? ''}`,
                            ) ?? sourceFilterOptions[0]
                        }
                        onChange={(option) => {
                            const value = (option as Option | null)?.value || ''
                            const [sourceModule, sourceDocumentType] = value.split(':')
                            setParams((current) => ({
                                ...current,
                                page: 1,
                                sourceModule: sourceModule || undefined,
                                sourceDocumentType: sourceDocumentType || undefined,
                            }))
                        }}
                    />
                </div>
            </AdaptiveCard>

            <AdaptiveCard>
                <DataTable
                    columns={columns}
                    data={data}
                    loading={loading}
                    pagingData={{
                        total,
                        pageIndex: page,
                        pageSize,
                    }}
                    onPaginationChange={(nextPage) =>
                        setParams((current) => ({ ...current, page: nextPage }))
                    }
                    onSelectChange={(nextSize) =>
                        setParams((current) => ({
                            ...current,
                            page: 1,
                            pageSize: nextSize,
                        }))
                    }
                />
            </AdaptiveCard>

            <DamageReportDialog
                shipment={reportFor}
                canCreate={canCreate}
                onClose={() => setReportFor(null)}
            />
            <ShipWithCourierDialog
                shipment={courierFor}
                onClose={() => setCourierFor(null)}
                onBooked={() => void reload()}
            />
        </PageContainer>
    )
}
