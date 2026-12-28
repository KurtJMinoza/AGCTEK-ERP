'use client'

import { useEffect, useState, type ReactNode } from 'react'
import Link from 'next/link'
import dayjs from 'dayjs'
import {
    HiOutlineBan,
    HiOutlineCheck,
    HiOutlineClipboardCheck,
    HiOutlineClock,
    HiOutlineCreditCard,
    HiOutlineCube,
    HiOutlineDocumentText,
    HiOutlinePencil,
    HiOutlineReceiptTax,
    HiOutlineRefresh,
    HiOutlineTrash,
    HiOutlineTruck,
    HiOutlineX,
} from 'react-icons/hi'
import FormDialog from '@/components/shared/FormDialog'
import StatusBadge, { AccountingStatusBadge, type StatusTone } from '@/components/shared/StatusBadge'
import Button from '@/components/ui/Button'
import Checkbox from '@/components/ui/Checkbox'
import Input from '@/components/ui/Input'
import Notification from '@/components/ui/Notification'
import Select from '@/components/ui/Select'
import toast from '@/components/ui/toast'
import classNames from '@/utils/classNames'
import type {
    ExtPlatformStatusHistoryEntry,
    ExtPlatformTransaction,
} from '../types/extPlatform'
import {
    completeExtPlatformOrder,
    confirmExtPlatformOrder,
    deliverExtPlatformOrder,
    fetchExtPlatformTransaction,
    fetchExtPlatformCouriers,
    fetchExtPlatformStatusHistory,
    readyForDispatchExtPlatformOrder,
    reconcileExtPlatformMm,
    recordExtPlatformPick,
    shipExtPlatformOrder,
    startExtPlatformPacking,
    startExtPlatformPicking,
    verifyExtPlatformPacking,
} from '../services/extPlatformService'
import { formatSdMoney } from './SdDataTableCells'
import {
    SourceBadge,
    SourceIcon,
    TaxClassTag,
    paymentMethodLabel,
} from './extPlatformUi'
import ExtPlatformAccountingPanel, {
    EXT_PLATFORM_ACCOUNTING_CHANGED_EVENT,
} from './ExtPlatformAccountingPanel'
import { apiUpdateConsignmentStatus } from '@/modules/scm/services/scmApi'

const STATUS_META: Record<string, { label: string; tone: StatusTone }> = {
    DRAFT: { label: 'Draft', tone: 'default' },
    CONFIRMED: { label: 'Confirmed', tone: 'info' },
    PICKING: { label: 'Picking', tone: 'warning' },
    PICKED: { label: 'Picked', tone: 'info' },
    PACKING: { label: 'Packing', tone: 'warning' },
    PACKED: { label: 'Packed', tone: 'info' },
    SHIPPED: { label: 'Shipped', tone: 'success' },
    DELIVERED: { label: 'Delivered', tone: 'success' },
    COMPLETED: { label: 'Completed', tone: 'success' },
    APPROVED: { label: 'Approved', tone: 'success' },
    CANCELLED: { label: 'Cancelled', tone: 'danger' },
}

const STEPS = [
    'DRAFT',
    'CONFIRMED',
    'PICKING',
    'PICKED',
    'PACKING',
    'PACKED',
    'SHIPPED',
    'DELIVERED',
    'COMPLETED',
] as const

/** Same labels Warehouse Management uses for its picking tasks. */
const MM_PICKING_STATUS_LABEL: Record<string, string> = {
    PENDING: 'Pending',
    ASSIGNED: 'Assigned',
    IN_PROGRESS: 'In progress',
    PARTIALLY_PICKED: 'Partially picked',
    COMPLETED: 'Completed',
    CANCELLED: 'Cancelled',
}

/** Same labels Warehouse Management uses on its packages. */
const MM_PACKAGE_STATUS_LABEL: Record<string, string> = {
    OPEN: 'Open',
    PACKING: 'Packing in progress',
    VERIFIED: 'Packing verified',
    SEALED: 'Sealed',
    READY_FOR_DISPATCH: 'Ready for dispatch',
    DISPATCHED: 'Dispatched',
    CANCELLED: 'Cancelled',
}

const MM_PICKING_ROUTE = '/modules/mm/warehouse-management/picking'
const MM_PACKING_ROUTE = '/modules/mm/warehouse-management/packing'
/** SD stages that require the MM package to be released to SCM. */
const PACKAGE_RELEASE_STAGES = ['PACKED', 'SHIPPED', 'DELIVERED', 'COMPLETED']

/** How the order reaches the customer; decides which shipping fields are required. */
const FULFILLMENT_METHOD_OPTIONS = [
    { value: 'PLATFORM_MANAGED', label: 'Platform-managed shipping' },
    { value: 'THIRD_PARTY_COURIER', label: 'Third-party courier' },
    { value: 'COMPANY_DELIVERY', label: 'Company delivery' },
    { value: 'CUSTOMER_PICKUP', label: 'Customer pickup' },
    { value: 'OTHER', label: 'Other' },
] as const
type FulfillmentMethodOption = (typeof FULFILLMENT_METHOD_OPTIONS)[number]
const FULFILLMENT_METHOD_LABEL: Record<string, string> = Object.fromEntries(
    FULFILLMENT_METHOD_OPTIONS.map((o) => [o.value, o.label]),
)
const methodNeedsCourier = (method: string) => method === 'THIRD_PARTY_COURIER'

const TRANSPORT_STEPS = [
    'BOOKED',
    'PICKED_UP',
    'IN_TRANSIT',
    'DELIVERED',
] as const
const TRANSPORT_LABEL: Record<string, string> = {
    BOOKED: 'Booked',
    PICKED_UP: 'Picked Up',
    IN_TRANSIT: 'In Transit',
    OUT_FOR_DELIVERY: 'Out for Delivery',
    DELIVERED: 'Delivered',
    EXCEPTION: 'Exception',
    RETURNED: 'Returned',
    CANCELLED: 'Cancelled',
}
const TRANSPORT_NEXT: Record<string, string[]> = {
    BOOKED: ['PICKED_UP', 'EXCEPTION', 'CANCELLED'],
    PICKED_UP: [
        'IN_TRANSIT',
        'OUT_FOR_DELIVERY',
        'DELIVERED',
        'EXCEPTION',
        'RETURNED',
    ],
    IN_TRANSIT: ['OUT_FOR_DELIVERY', 'DELIVERED', 'EXCEPTION', 'RETURNED'],
    OUT_FOR_DELIVERY: ['DELIVERED', 'EXCEPTION', 'RETURNED'],
    EXCEPTION: [
        'PICKED_UP',
        'IN_TRANSIT',
        'OUT_FOR_DELIVERY',
        'DELIVERED',
        'RETURNED',
        'CANCELLED',
    ],
}

const money = (value: number | string | null | undefined) =>
    formatSdMoney(Number(value ?? 0))
const dateTime = (value?: string | null) =>
    value
        ? new Intl.DateTimeFormat('en-PH', {
              dateStyle: 'medium',
              timeStyle: 'short',
              timeZone: 'Asia/Manila',
          }).format(new Date(value))
        : '—'
const dateOnly = (value?: string | null) =>
    value
        ? new Intl.DateTimeFormat('en-PH', { dateStyle: 'medium', timeZone: 'Asia/Manila' }).format(new Date(value))
        : '—'

/** 9-step fulfillment tracker; a voided transaction shows a single red state with its reason. */
function StatusTracker({ tx }: { tx: ExtPlatformTransaction }) {
    const { status } = tx
    if (status === 'CANCELLED') {
        return (
            <div className="flex items-start gap-2 rounded-lg bg-red-50 px-3 py-2 text-xs font-medium text-red-700 dark:bg-red-500/10 dark:text-red-300">
                <HiOutlineX className="mt-0.5 h-4 w-4 shrink-0" />
                <div className="min-w-0">
                    <p>
                        {tx.voidedAt
                            ? 'This sale was voided'
                            : 'This transaction was cancelled'}{' '}
                        and is excluded from sales totals.
                    </p>
                    {tx.voidReason ? (
                        <p className="mt-0.5 whitespace-pre-line font-normal">
                            Reason: {tx.voidReason}
                            {tx.voidedBy || tx.voidedAt
                                ? ` — ${[tx.voidedBy, tx.voidedAt ? dateTime(tx.voidedAt) : null].filter(Boolean).join(' · ')}`
                                : ''}
                        </p>
                    ) : null}
                </div>
            </div>
        )
    }
    const normalized = status === 'APPROVED' ? 'COMPLETED' : status
    const current = STEPS.indexOf(normalized as (typeof STEPS)[number])
    return (
        <ol className="flex flex-wrap items-center gap-1.5">
            {STEPS.map((step, index) => {
                const done = index < current
                const active = index === current
                return (
                    <li key={step} className="flex items-center gap-1.5">
                        <span
                            className={classNames(
                                'flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] font-bold',
                                done && 'bg-emerald-500 text-white',
                                active &&
                                    'bg-primary text-white ring-4 ring-primary/15',
                                !done &&
                                    !active &&
                                    'bg-gray-200 text-gray-500 dark:bg-gray-700 dark:text-gray-400',
                            )}
                        >
                            {done ? (
                                <HiOutlineCheck className="h-3 w-3" />
                            ) : (
                                index + 1
                            )}
                        </span>
                        <span
                            className={classNames(
                                'text-[11px] font-medium whitespace-nowrap',
                                active
                                    ? 'heading-text font-semibold'
                                    : 'text-gray-500',
                            )}
                        >
                            {STATUS_META[step]?.label ?? step}
                        </span>
                        {index < STEPS.length - 1 ? (
                            <span
                                className={classNames(
                                    'h-px w-3 sm:w-5',
                                    done
                                        ? 'bg-emerald-400'
                                        : 'bg-gray-200 dark:bg-gray-700',
                                )}
                            />
                        ) : null}
                    </li>
                )
            })}
        </ol>
    )
}

/** Whether the sale moved MM stock, and through which goods issue. */
function StockMovement({ tx }: { tx: ExtPlatformTransaction }) {
    if (!tx.isCompanyInventory) {
        return <span className="text-gray-500">None — third-party stock</span>
    }
    const issues = tx.goodsIssues ?? []
    const posted = issues.filter((gi) => gi.status === 'POSTED')
    const reversed = issues.filter((gi) => gi.status === 'REVERSED')
    if (posted.length) {
        return (
            <span className="whitespace-normal text-emerald-600 dark:text-emerald-400">
                Issued from MM ·{' '}
                <span className="font-mono">
                    {posted.map((gi) => gi.documentNumber).join(', ')}
                </span>
            </span>
        )
    }
    if (reversed.length) {
        return (
            <span className="whitespace-normal text-amber-600">
                Returned to stock ·{' '}
                <span className="font-mono">
                    {reversed.map((gi) => gi.documentNumber).join(', ')}
                </span>{' '}
                reversed
            </span>
        )
    }
    if (tx.fulfillmentStatus === 'RESERVED') {
        return (
            <span className="whitespace-normal text-sky-600 dark:text-sky-400">
                Stock reserved in MM (not yet issued)
            </span>
        )
    }
    return (
        <span className="whitespace-normal text-gray-500">
            Reserved on confirm; issued from MM on shipment
        </span>
    )
}

function Panel({
    icon,
    title,
    children,
    className,
}: {
    icon: ReactNode
    title: string
    children: ReactNode
    className?: string
}) {
    return (
        <section
            className={classNames(
                'rounded-xl border border-gray-200 bg-white dark:border-gray-700 dark:bg-gray-800',
                className,
            )}
        >
            <header className="flex items-center gap-2 border-b border-gray-100 px-4 py-3 dark:border-gray-700">
                <span className="flex h-7 w-7 items-center justify-center rounded-full bg-primary-subtle text-sm text-primary">
                    {icon}
                </span>
                <h5 className="text-sm font-semibold heading-text">{title}</h5>
            </header>
            <div className="p-4">{children}</div>
        </section>
    )
}

function Field({ label, children }: { label: string; children: ReactNode }) {
    return (
        <div className="min-w-0">
            <dt className="text-[11px] font-medium uppercase tracking-wide text-gray-400">
                {label}
            </dt>
            <dd className="mt-0.5 truncate text-sm heading-text">
                {children || <span className="text-gray-400">—</span>}
            </dd>
        </div>
    )
}

function SummaryRow({
    label,
    value,
    muted,
    negative,
}: {
    label: string
    value: number
    muted?: boolean
    negative?: boolean
}) {
    return (
        <div
            className={classNames(
                'flex items-center justify-between py-1 text-sm',
                muted && 'text-gray-500',
            )}
        >
            <span>{label}</span>
            <span className="tabular-nums">
                {negative && value > 0 ? '− ' : ''}
                {money(value)}
            </span>
        </div>
    )
}

/**
 * The MM records that own this order's physical fulfillment, shown in the same
 * terms as Warehouse Management so both modules read as one flow.
 */
function MmWarehousePanel({
    tx,
    busy,
    onSync,
}: {
    tx: ExtPlatformTransaction
    busy: boolean
    onSync: () => void
}) {
    const tasks = tx.mmFulfillment?.pickingTasks ?? []
    const pkg = tx.mmFulfillment?.package ?? null
    const released = pkg
        ? ['READY_FOR_DISPATCH', 'DISPATCHED'].includes(pkg.status)
        : false
    const completedTasks = tasks.filter(
        (task) => task.status === 'COMPLETED',
    ).length
    const needsRelease =
        pkg && !released && PACKAGE_RELEASE_STAGES.includes(tx.status)
    return (
        <Panel
            icon={<HiOutlineCube />}
            title="Materials Management · warehouse fulfillment"
        >
            <p className="text-xs text-gray-600 dark:text-gray-300">
                Picking, packing and the SCM shipment are the same MM records
                executed from this page; the entries below are for traceability.
            </p>
            <dl className="mt-3 grid gap-3 sm:grid-cols-3">
                <Field label="MM reservation">
                    {tx.reservationHeaderId ? 'Linked' : 'Not reserved'}
                </Field>
                <Field label="MM picking">
                    {tasks.length
                        ? `${completedTasks}/${tasks.length} tasks completed`
                        : 'No picking task yet'}
                </Field>
                <Field label="MM package">
                    {pkg
                        ? `${pkg.packageNumber} · ${MM_PACKAGE_STATUS_LABEL[pkg.status] ?? pkg.status}`
                        : 'Not packed yet'}
                </Field>
            </dl>
            {tasks.length ? (
                <ul className="mt-3 space-y-1.5">
                    {tasks.map((task) => (
                        <li
                            key={task.id}
                            className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-lg border border-gray-100 px-2.5 py-1.5 text-xs dark:border-gray-700"
                        >
                            <span className="font-mono font-medium heading-text">
                                {task.taskNumber}
                            </span>
                            <span className="text-gray-600 dark:text-gray-300">
                                {MM_PICKING_STATUS_LABEL[task.status] ??
                                    task.status}
                            </span>
                            <span className="tabular-nums text-gray-500">
                                {Number(task.pickedQty)} /{' '}
                                {Number(task.requiredQty)} picked
                            </span>
                            <span className="text-gray-400">
                                {[
                                    task.warehouse?.code,
                                    task.sourceBin
                                        ? `Bin ${task.sourceBin.code}`
                                        : null,
                                ]
                                    .filter(Boolean)
                                    .join(' · ') || '—'}
                            </span>
                        </li>
                    ))}
                </ul>
            ) : null}
            <dl className="mt-3 grid gap-3 sm:grid-cols-3">
                <Field label="Fulfillment method">
                    {FULFILLMENT_METHOD_LABEL[
                        tx.fulfillmentMethod ?? pkg?.fulfillmentMethod ?? ''
                    ] ??
                        tx.fulfillmentMethod ??
                        pkg?.fulfillmentMethod}
                </Field>
                <Field label="Courier / tracking">
                    {[
                        tx.courierName ?? pkg?.carrier,
                        tx.trackingNumber ?? pkg?.trackingNumber,
                    ]
                        .filter(Boolean)
                        .join(' · ') || null}
                </Field>
                <Field label="Shipping label">
                    {tx.shippingLabelRef ?? pkg?.shippingLabelRef}
                </Field>
                <Field label="SCM shipment">
                    {pkg?.shipment
                        ? [
                              pkg.shipment.reference,
                              pkg.shipment.status,
                              pkg.shipment.courierConsignment
                                  ? `${pkg.shipment.courierConsignment.carrier.name} · ${pkg.shipment.courierConsignment.status}`
                                  : null,
                          ]
                              .filter(Boolean)
                              .join(' · ')
                        : tx.shipmentId
                          ? 'Linked'
                          : null}
                </Field>
                <Field label="Goods Issue">
                    {tx.goodsIssues?.[0]
                        ? `${tx.goodsIssues[0].documentNumber} · ${tx.goodsIssues[0].status}`
                        : null}
                </Field>
                <Field label="Weight / dimensions">
                    {pkg &&
                    [pkg.weight, pkg.length, pkg.width, pkg.height].some(
                        (v) => v != null && Number(v) > 0,
                    )
                        ? `${Number(pkg.weight ?? 0)} kg · ${Number(pkg.length ?? 0)}×${Number(pkg.width ?? 0)}×${Number(pkg.height ?? 0)} cm`
                        : null}
                </Field>
            </dl>
            {needsRelease ? (
                <p className="mt-2 rounded-md bg-amber-50 px-2 py-1.5 text-xs text-amber-800 dark:bg-amber-900/20 dark:text-amber-200">
                    The package is packed but not released to SCM yet — use Mark
                    as Ready for Dispatch in the workflow panel above.
                </p>
            ) : null}
            <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs font-medium">
                <Link
                    href={MM_PICKING_ROUTE}
                    className="text-primary hover:underline"
                >
                    Open MM Picking
                </Link>
                <Link
                    href={MM_PACKING_ROUTE}
                    className="text-primary hover:underline"
                >
                    Open MM Packing
                </Link>
                <Button
                    size="sm"
                    variant="plain"
                    loading={busy}
                    icon={<HiOutlineRefresh />}
                    onClick={onSync}
                >
                    Sync with Warehouse
                </Button>
            </div>
        </Panel>
    )
}

function TransportationPanel({
    tx,
    canUpdate,
    busy,
    onUpdated,
    onBook,
    trackingNumber,
    shippingLabelRef,
    onTrackingNumberChange,
    onShippingLabelChange,
}: {
    tx: ExtPlatformTransaction
    canUpdate: boolean
    busy: boolean
    onUpdated?: (tx: ExtPlatformTransaction) => void
    onBook: () => void
    trackingNumber: string
    shippingLabelRef: string
    onTrackingNumberChange: (value: string) => void
    onShippingLabelChange: (value: string) => void
}) {
    const [nextStatus, setNextStatus] = useState('')
    const [note, setNote] = useState('')
    const [podUrl, setPodUrl] = useState('')
    const [saving, setSaving] = useState(false)
    const [statusError, setStatusError] = useState<string | null>(null)
    const pkg = tx.mmFulfillment?.package ?? null
    const shipment = pkg?.shipment ?? null
    const consignment = shipment?.courierConsignment ?? null
    const events = consignment?.events ?? []
    const regressiveEventIds = new Set<string>()
    let outForDeliveryRecorded = false
    let exceptionSinceOutForDelivery = false
    for (const event of events) {
        if (event.status === 'EXCEPTION') {
            exceptionSinceOutForDelivery = true
            outForDeliveryRecorded = false
        } else if (event.status === 'OUT_FOR_DELIVERY') {
            outForDeliveryRecorded = true
            exceptionSinceOutForDelivery = false
        } else if (event.status === 'IN_TRANSIT') {
            if (outForDeliveryRecorded && !exceptionSinceOutForDelivery) {
                regressiveEventIds.add(event.id)
            }
        }
    }
    const currentStatus =
        consignment?.status ??
        (shipment?.status === 'DELIVERED' ? 'DELIVERED' : null)
    const nextStatuses = currentStatus
        ? (consignment?.nextStatuses ?? TRANSPORT_NEXT[currentStatus] ?? [])
        : []
    const courierStepHint =
        currentStatus === 'BOOKED'
            ? 'Next: record Picked Up when the courier physically collects the parcel. SCM posts the MM Goods Issue first; the order moves to Shipped only after that succeeds.'
            : currentStatus === 'PICKED_UP'
              ? 'The courier has the parcel. Record In Transit or Out for Delivery as updates arrive, then record Delivered after the customer receives it.'
              : currentStatus === 'IN_TRANSIT' || currentStatus === 'OUT_FOR_DELIVERY'
                ? 'Keep the courier status current. When delivery is confirmed, select Delivered here; then complete the order in the fulfillment workflow.'
                : currentStatus === 'EXCEPTION'
                  ? 'Review the exception note, then choose the next status SCM allows. Add a handover note so the next operator knows what happened.'
                  : null
    const statusIndex = currentStatus
        ? TRANSPORT_STEPS.indexOf(
              currentStatus as (typeof TRANSPORT_STEPS)[number],
          )
        : -1
    useEffect(() => {
        setNextStatus('')
        setStatusError(null)
    }, [consignment?.id, currentStatus])
    const actionableStatusError = statusError?.toLowerCase().includes('batch')
        ? `${statusError}. MM blocked pickup because the package has an inactive or mismatched batch. Correct the batch assignment in Materials Management, then retry Picked Up. No pickup status was recorded.`
        : statusError
    const updateStatus = async () => {
        if (!consignment || !nextStatus) return
        setSaving(true)
        setStatusError(null)
        try {
            await apiUpdateConsignmentStatus(consignment.id, {
                status: nextStatus as never,
                note: note.trim() || undefined,
                podUrl:
                    nextStatus === 'DELIVERED'
                        ? podUrl.trim() || undefined
                        : undefined,
            })
            const refreshed = await fetchExtPlatformTransaction(tx.id)
            onUpdated?.(refreshed)
            window.dispatchEvent(new Event('erp:fulfillment-changed'))
            window.dispatchEvent(
                new CustomEvent(EXT_PLATFORM_ACCOUNTING_CHANGED_EVENT, {
                    detail: { transactionId: tx.id },
                }),
            )
            setNote('')
            setPodUrl('')
            setNextStatus('')
            toast.push(
                <Notification type="success" title="Transportation updated">
                    {TRANSPORT_LABEL[nextStatus] ?? nextStatus} is now recorded
                    in SCM.
                </Notification>,
            )
        } catch (err) {
            const message = err instanceof Error
                ? err.message
                : 'Unable to update SCM transportation status.'
            setStatusError(message)
            toast.push(
                <Notification
                    type="danger"
                    title="Transportation update failed"
                >
                    {message}
                </Notification>,
            )
        } finally {
            setSaving(false)
        }
    }

    return (
        <Panel icon={<HiOutlineTruck />} title="Transportation & Shipping">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                    <p className="text-xs font-semibold uppercase tracking-wide text-gray-400">
                        SCM Transportation Management
                    </p>
                    <p className="mt-1 text-sm heading-text">
                        {consignment?.carrier.name ??
                            tx.courierName ??
                            'Courier not assigned'}
                        {tx.fulfillmentMethod ? (
                            <span className="ml-2 text-xs text-gray-500">
                                {FULFILLMENT_METHOD_LABEL[
                                    tx.fulfillmentMethod
                                ] ?? tx.fulfillmentMethod}
                            </span>
                        ) : null}
                    </p>
                </div>
                <StatusBadge
                    tone={
                        currentStatus === 'EXCEPTION'
                            ? 'danger'
                            : currentStatus === 'DELIVERED'
                              ? 'success'
                              : 'info'
                    }
                >
                    {currentStatus
                        ? (TRANSPORT_LABEL[currentStatus] ?? currentStatus)
                        : 'Shipment pending'}
                </StatusBadge>
            </div>

            <div className="mt-4 grid gap-2 sm:grid-cols-4">
                {TRANSPORT_STEPS.map((step, index) => (
                    <div key={step} className="flex items-center gap-2 text-xs">
                        <span
                            className={classNames(
                                'flex h-6 w-6 items-center justify-center rounded-full text-[10px] font-bold',
                                index <= statusIndex
                                    ? 'bg-emerald-500 text-white'
                                    : 'bg-gray-200 text-gray-500 dark:bg-gray-700 dark:text-gray-400',
                            )}
                        >
                            {index <= statusIndex ? (
                                <HiOutlineCheck className="h-3 w-3" />
                            ) : (
                                index + 1
                            )}
                        </span>
                        <span
                            className={
                                index <= statusIndex
                                    ? 'font-medium text-emerald-600 dark:text-emerald-400'
                                    : 'text-gray-500'
                            }
                        >
                            {TRANSPORT_LABEL[step]}
                        </span>
                    </div>
                ))}
            </div>

            <dl className="mt-4 grid gap-3 sm:grid-cols-3">
                <Field label="Shipment reference">{shipment?.reference}</Field>
                <Field label="External transaction">
                    <span className="font-mono">{tx.transactionNumber}</span>
                </Field>
                <Field label="Tracking number">
                    {consignment?.trackingNumber ??
                        tx.trackingNumber ??
                        'Not provided'}
                </Field>
                <Field label="Package reference">{pkg?.packageNumber}</Field>
                <Field label="Packing list">
                    {pkg?.packingListNumber ?? 'Not recorded'}
                </Field>
                <Field label="Delivery address">
                    {pkg?.shipToAddress ?? shipment?.destAddress}
                </Field>
                <Field label="Weight">
                    {pkg?.weight != null ? `${Number(pkg.weight)} kg` : null}
                </Field>
                <Field label="Dimensions">
                    {pkg &&
                    [pkg.length, pkg.width, pkg.height].every(
                        (value) => value != null,
                    )
                        ? `${Number(pkg.length)} × ${Number(pkg.width)} × ${Number(pkg.height)} cm`
                        : null}
                </Field>
                <Field label="Goods Issue">
                    {tx.goodsIssues?.find((issue) => issue.status === 'POSTED')
                        ?.documentNumber ??
                        (shipment?.goodsIssueId
                            ? 'Posted · document number unavailable'
                            : 'Not posted')}
                </Field>
                <Field label="Accounting">
                    {tx.accountingPostingStatus ?? tx.accountingStatus ?? 'Not posted'}
                </Field>
                <Field label="Shipping label">
                    {consignment?.labelUrl ? (
                        <a
                            className="text-primary underline"
                            href={consignment.labelUrl}
                            target="_blank"
                            rel="noreferrer"
                        >
                            Open label
                        </a>
                    ) : (
                        (pkg?.shippingLabelRef ??
                        tx.shippingLabelRef ??
                        'Not provided')
                    )}
                </Field>
                <Field label="Proof of delivery">
                    {consignment?.podUrl ? (
                        <a
                            className="text-primary underline"
                            href={consignment.podUrl}
                            target="_blank"
                            rel="noreferrer"
                        >
                            Open POD
                        </a>
                    ) : (
                        (tx.proofOfDeliveryRef ?? 'Not recorded')
                    )}
                </Field>
            </dl>

            {currentStatus === 'EXCEPTION' || currentStatus === 'RETURNED' ? (
                <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-900/40 dark:bg-amber-900/20 dark:text-amber-100">
                    Transportation exception:{' '}
                    {events
                        .filter((event) => event.status === currentStatus)
                        .at(-1)?.note ?? 'Review the SCM consignment history.'}
                </div>
            ) : null}

            <div className="mt-4 flex flex-wrap items-center gap-2 text-xs font-medium">
                {shipment ? (
                    <Link
                        className="text-primary hover:underline"
                        href={`/scm/shipments?search=${encodeURIComponent(shipment.reference)}`}
                    >
                        View SCM Shipment
                    </Link>
                ) : null}
                {consignment ? (
                    <Link
                        className="text-primary hover:underline"
                        href={`/scm/consignments?search=${encodeURIComponent(consignment.trackingNumber ?? shipment?.reference ?? '')}`}
                    >
                        View Consignment
                    </Link>
                ) : null}
                {pkg ? (
                    <Link
                        className="text-primary hover:underline"
                        href={MM_PACKING_ROUTE}
                    >
                        View MM Package
                    </Link>
                ) : null}
            </div>

            {canUpdate &&
            tx.status === 'PACKED' &&
            shipment &&
            !consignment &&
            tx.fulfillmentMethod === 'THIRD_PARTY_COURIER' ? (
                <div className="mt-4 space-y-3 rounded-lg border border-sky-200 bg-sky-50 px-3 py-3 dark:border-sky-900/50 dark:bg-sky-900/20">
                    <p className="text-xs text-sky-800 dark:text-sky-200">
                        Courier assignment is ready. Enter the tracking or
                        waybill from the courier booking, then create the SCM
                        consignment.
                    </p>
                    <div className="grid gap-2 sm:grid-cols-2">
                        <Input
                            size="sm"
                            placeholder="Tracking number (optional)"
                            value={trackingNumber}
                            onChange={(e) =>
                                onTrackingNumberChange(e.target.value)
                            }
                        />
                        <Input
                            size="sm"
                            placeholder="Shipping label / waybill (optional)"
                            value={shippingLabelRef}
                            onChange={(e) =>
                                onShippingLabelChange(e.target.value)
                            }
                        />
                    </div>
                    <div className="flex justify-end">
                        <Button
                            size="sm"
                            loading={busy}
                            variant="solid"
                            disabled={
                                !trackingNumber.trim() &&
                                !shippingLabelRef.trim()
                            }
                            onClick={onBook}
                        >
                            Book Consignment
                        </Button>
                    </div>
                </div>
            ) : null}

            {canUpdate && consignment && nextStatuses.length ? (
                <div className="mt-4 rounded-lg border border-gray-200 p-3 dark:border-gray-700">
                    <p className="mb-2 text-xs font-semibold heading-text">
                        Next courier update
                    </p>
                    {courierStepHint ? (
                        <p className="mb-3 rounded-md bg-sky-50 px-3 py-2 text-xs leading-5 text-sky-900 dark:bg-sky-900/20 dark:text-sky-100">
                            {courierStepHint}
                        </p>
                    ) : null}
                    {actionableStatusError ? (
                        <p role="alert" className="mb-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs leading-5 text-red-800 dark:border-red-900/50 dark:bg-red-900/20 dark:text-red-100">
                            {actionableStatusError}
                        </p>
                    ) : null}
                    <div className="grid gap-2 sm:grid-cols-3">
                        <Select
                            size="sm"
                            placeholder="Select next courier status"
                            options={nextStatuses.map((value) => ({
                                value,
                                label: TRANSPORT_LABEL[value] ?? value,
                            }))}
                            value={
                                nextStatuses
                                    .map((value) => ({
                                        value,
                                        label: TRANSPORT_LABEL[value] ?? value,
                                    }))
                                    .find(
                                        (option) => option.value === nextStatus,
                                    ) ?? null
                            }
                            onChange={(option) =>
                                setNextStatus(option?.value ?? '')
                            }
                        />
                        <Input
                            size="sm"
                            placeholder="Courier note or handover details (optional)"
                            aria-label="Courier note or handover details"
                            value={note}
                            onChange={(event) => setNote(event.target.value)}
                        />
                        {nextStatus === 'DELIVERED' ? (
                            <Input
                                size="sm"
                                placeholder="Proof of delivery URL (optional)"
                                value={podUrl}
                                onChange={(event) =>
                                    setPodUrl(event.target.value)
                                }
                            />
                        ) : null}
                    </div>
                    <div className="mt-2 flex justify-end">
                        <Button
                            size="sm"
                            variant="solid"
                            loading={saving}
                            disabled={!nextStatus}
                            onClick={() => void updateStatus()}
                        >
                            {nextStatus === 'PICKED_UP'
                                ? 'Record Pickup & Issue Goods'
                                : nextStatus === 'DELIVERED'
                                  ? 'Record Delivery'
                                  : nextStatus
                                    ? `Save ${TRANSPORT_LABEL[nextStatus] ?? nextStatus}`
                                    : 'Save SCM Status'}
                        </Button>
                    </div>
                </div>
            ) : null}

            <div className="mt-4">
                <p className="mb-2 text-xs font-semibold heading-text">
                    Transportation timeline
                </p>
                {events.length ? (
                    <ol className="space-y-1.5 text-xs">
                        {events.map((event) => (
                            <li
                                key={event.id}
                                className="flex flex-wrap items-center justify-between gap-2 rounded border border-gray-100 px-2 py-1.5 dark:border-gray-700"
                            >
                                <span className="font-medium">
                                    {TRANSPORT_LABEL[event.status] ??
                                        event.status}
                                    {regressiveEventIds.has(event.id) ? ' · recorded after Out for Delivery' : ''}
                                </span>
                                <span className="text-gray-500">
                                    {event.source} ·{' '}
                                    {dateTime(event.occurredAt)}
                                </span>
                                {event.note ? (
                                    <span className="w-full text-gray-500">
                                        {event.note}
                                    </span>
                                ) : null}
                                {regressiveEventIds.has(event.id) ? (
                                    <span className="w-full text-amber-700 dark:text-amber-300">
                                        Historical carrier status regression retained for audit. New SCM updates now reject this transition.
                                    </span>
                                ) : null}
                            </li>
                        ))}
                    </ol>
                ) : (
                    <p className="text-xs text-gray-500">
                        No SCM consignment events recorded yet.
                    </p>
                )}
            </div>
        </Panel>
    )
}

export type ExtPlatformTransactionDetailDialogProps = {
    transaction: ExtPlatformTransaction | null
    canUpdate?: boolean
    onClose: () => void
    onUpdated?: (tx: ExtPlatformTransaction) => void
    /** Status actions; omitted actions are hidden. */
    onEdit?: (tx: ExtPlatformTransaction) => void
    onConfirm?: (tx: ExtPlatformTransaction) => void
    onDelete?: (tx: ExtPlatformTransaction) => void
    /** Void a confirmed / fulfilled sale (asks for a reason); hidden when omitted. */
    onVoid?: (tx: ExtPlatformTransaction) => void
}

export default function ExtPlatformTransactionDetailDialog({
    transaction: tx,
    canUpdate = true,
    onClose,
    onUpdated,
    onEdit,
    onConfirm,
    onDelete,
    onVoid,
}: ExtPlatformTransactionDetailDialogProps) {
    const [busy, setBusy] = useState(false)
    const [history, setHistory] = useState<ExtPlatformStatusHistoryEntry[]>([])
    const [pickQtyByLine, setPickQtyByLine] = useState<Record<string, string>>(
        {},
    )
    const [batchByLine, setBatchByLine] = useState<Record<string, string>>({})
    const [lotByLine, setLotByLine] = useState<Record<string, string>>({})
    const [packVerified, setPackVerified] = useState(false)
    const [packageRef, setPackageRef] = useState('')
    const [packingNotes, setPackingNotes] = useState('')
    const [courierName, setCourierName] = useState('')
    const [trackingNumber, setTrackingNumber] = useState('')
    const [podRef, setPodRef] = useState('')
    const [fulfillmentMethod, setFulfillmentMethod] =
        useState<string>('PLATFORM_MANAGED')
    const [shippingLabelRef, setShippingLabelRef] = useState('')
    const [shipToAddress, setShipToAddress] = useState('')
    const [measurements, setMeasurements] = useState({
        weight: '',
        length: '',
        width: '',
        height: '',
    })
    const [couriers, setCouriers] = useState<
        Array<{ id: string; code: string; name: string }>
    >([])

    // Configured SCM courier providers (SPX, J&T, LBC, …).
    useEffect(() => {
        let active = true
        fetchExtPlatformCouriers()
            .then((rows) => {
                if (active) setCouriers(rows)
            })
            .catch(() => setCouriers([]))
        return () => {
            active = false
        }
    }, [])

    useEffect(() => {
        if (!tx) return
        setPickQtyByLine(
            Object.fromEntries(
                tx.lines.map((l) => [
                    l.id,
                    String(
                        Number(l.pickedQuantity ?? 0) > 0
                            ? Number(l.pickedQuantity)
                            : Number(l.quantity),
                    ),
                ]),
            ),
        )
        setBatchByLine(Object.fromEntries(tx.lines.map((l) => [l.id, ''])))
        setLotByLine(Object.fromEntries(tx.lines.map((l) => [l.id, ''])))
        setPackVerified(Boolean(tx.packingVerifiedAt))
        setPackageRef(tx.packageReference ?? '')
        setPackingNotes(tx.packingNotes ?? '')
        setCourierName(tx.courierName ?? '')
        setTrackingNumber(tx.trackingNumber ?? '')
        setPodRef(tx.proofOfDeliveryRef ?? '')
        const pkg = tx.mmFulfillment?.package ?? null
        setFulfillmentMethod(
            tx.fulfillmentMethod ??
                pkg?.fulfillmentMethod ??
                'PLATFORM_MANAGED',
        )
        setShippingLabelRef(tx.shippingLabelRef ?? pkg?.shippingLabelRef ?? '')
        setShipToAddress(pkg?.shipToAddress ?? '')
        setMeasurements({
            weight: pkg?.weight != null ? String(pkg.weight) : '',
            length: pkg?.length != null ? String(pkg.length) : '',
            width: pkg?.width != null ? String(pkg.width) : '',
            height: pkg?.height != null ? String(pkg.height) : '',
        })

        if (tx.statusHistory) {
            setHistory(tx.statusHistory)
        } else {
            fetchExtPlatformStatusHistory(tx.id)
                .then(setHistory)
                .catch(() => setHistory([]))
        }
    }, [tx])

    if (!tx) return null

    const lines = tx.lines
    const sum = (
        pick: (line: (typeof lines)[number]) => number | string | null,
    ) => lines.reduce((total, line) => total + Number(pick(line) ?? 0), 0)
    const grossSales = sum((l) => Number(l.quantity) * Number(l.unitPrice))
    const vatableSales = sum((l) => l.taxableAmount)
    const exemptSales = sum((l) => l.exemptAmount)
    const zeroRatedSales = sum((l) => l.zeroRatedAmount)
    const unconfiguredTaxSales = sum((l) =>
        !l.taxClassification ||
        (l.taxClassification !== 'NON_VAT' && !l.taxCode)
            ? l.netAmount
            : 0,
    )
    const nonVatSales = sum((l) =>
        l.taxClassification === 'NON_VAT' ? l.netAmount : 0,
    )
    const vatRates = [
        ...new Set(
            lines
                .filter((l) => l.taxClassification === 'VATABLE' && l.taxRate)
                .map((l) => Number(l.taxRate)),
        ),
    ]
    const total = Number(tx.grandTotal)
    const fees = Number(tx.platformFees)
    const status = STATUS_META[tx.status] ?? {
        label: tx.status,
        tone: 'default' as StatusTone,
    }
    const isDraft = tx.status === 'DRAFT'
    const canVoid =
        tx.status !== 'DRAFT' &&
        tx.status !== 'CANCELLED' &&
        tx.settlementStatus !== 'SETTLED'

    const runAction = async (
        label: string,
        fn: () => Promise<ExtPlatformTransaction>,
    ) => {
        setBusy(true)
        try {
            const updated = await fn()
            toast.push(
                <Notification type="success" title={label}>
                    {updated.transactionNumber} is now {updated.status}.
                </Notification>,
            )
            onUpdated?.(updated)
            window.dispatchEvent(new Event('erp:fulfillment-changed'))
            window.dispatchEvent(
                new CustomEvent(EXT_PLATFORM_ACCOUNTING_CHANGED_EVENT, {
                    detail: { transactionId: updated.id },
                }),
            )
            if (
                ['SHIPPED', 'DELIVERED', 'COMPLETED', 'APPROVED'].includes(
                    updated.status,
                )
            ) {
                void fetchExtPlatformTransaction(updated.id)
                    .then((refreshed) => onUpdated?.(refreshed))
                    .catch(() => undefined)
            }
        } catch (err) {
            toast.push(
                <Notification type="danger" title="Error">
                    {err instanceof Error
                        ? err.message
                        : `Unable to ${label.toLowerCase()}.`}
                </Notification>,
            )
        } finally {
            setBusy(false)
        }
    }

    const num = (value: string) =>
        value.trim() === '' ? undefined : Number(value)

    /** One payload for both Ready for Dispatch and shipment confirmation. */
    const dispatchPayload = () => ({
        fulfillmentMethod,
        carrierId:
            fulfillmentMethod === 'THIRD_PARTY_COURIER' ||
            fulfillmentMethod === 'PLATFORM_MANAGED'
                ? couriers.find(
                      (courier) =>
                          courier.name === courierName.trim() ||
                          courier.code === courierName.trim(),
                  )?.id
                : undefined,
        courierName: courierName.trim() || undefined,
        trackingNumber: trackingNumber.trim() || undefined,
        shippingLabelRef: shippingLabelRef.trim() || undefined,
        shipToName: tx.customer?.companyName ?? tx.customerName ?? undefined,
        shipToAddress: shipToAddress.trim() || undefined,
        weight: num(measurements.weight),
        length: num(measurements.length),
        width: num(measurements.width),
        height: num(measurements.height),
    })

    const detailPackage = tx.mmFulfillment?.package ?? null
    const detailShipment = detailPackage?.shipment ?? null
    const detailConsignment = detailShipment?.courierConsignment ?? null
    const courierFulfillment =
        ['PLATFORM_MANAGED', 'THIRD_PARTY_COURIER'].includes(
            (
                tx.fulfillmentMethod ??
                detailPackage?.fulfillmentMethod ??
                ''
            ).toUpperCase(),
        ) || Boolean(detailConsignment)
    const courierDeliveryPending =
        tx.status === 'SHIPPED' &&
        courierFulfillment &&
        detailConsignment?.status !== 'DELIVERED'
    const fulfillmentGuide = (() => {
        if (tx.status === 'CONFIRMED') return {
            step: 1,
            title: 'Start warehouse picking',
            description: 'Select Start Picking, then record the actual picked quantity for each item.',
        }
        if (tx.status === 'PICKING') return {
            step: 1,
            title: 'Confirm picked quantities',
            description: 'Enter the picked quantity and required batch or lot details, then confirm the pick.',
        }
        if (tx.status === 'PICKED' || tx.status === 'PACKING') return {
            step: 2,
            title: tx.status === 'PICKED' ? 'Start packing' : 'Verify the package',
            description: tx.status === 'PICKED'
                ? 'Start packing, scan or verify the items, then complete packing.'
                : 'Finish package checks and verify packing before dispatch.',
        }
        if (tx.status === 'PACKED' && !detailShipment) return {
            step: 3,
            title: 'Prepare dispatch details',
            description: 'Choose the fulfillment method and courier when needed, then select Mark as Ready for Dispatch. Tracking number or waybill is optional on this step.',
        }
        if (tx.status === 'PACKED' && detailConsignment?.status === 'BOOKED') return {
            step: 4,
            title: 'Hand the parcel to the courier',
            description: 'In Transportation & Shipping, record Picked Up when the courier collects the parcel. MM Goods Issue must succeed before the order moves to Shipped.',
        }
        if (tx.status === 'PACKED' && detailShipment && methodNeedsCourier(fulfillmentMethod) && !detailConsignment) return {
            step: 4,
            title: 'Book the courier consignment',
            description: 'Select Book Consignment in Transportation & Shipping, then record each courier status as it happens.',
        }
        if (tx.status === 'PACKED') return {
            step: 4,
            title: 'Confirm shipment and issue goods',
            description: 'Select Confirm Shipment & Issue Goods after the package is ready for dispatch.',
        }
        if (tx.status === 'SHIPPED' && courierDeliveryPending) return {
            step: 5,
            title: 'Update courier delivery status',
            description: 'Record courier progress in Transportation & Shipping. After the customer receives the parcel, save Delivered here.',
        }
        if (tx.status === 'SHIPPED') return {
            step: 5,
            title: 'Confirm delivery',
            description: 'Record proof of delivery if available, then select Mark Delivered.',
        }
        if (tx.status === 'DELIVERED') return {
            step: 6,
            title: 'Complete the order',
            description: 'Select Complete Order to finalize fulfillment and release any remaining partial reservations.',
        }
        return null
    })()

    return (
        <FormDialog
            isOpen
            onClose={onClose}
            width={1180}
            icon={<SourceIcon code={tx.salesSource.code} className="h-5 w-5" />}
            iconClassName="bg-white text-gray-900 ring-1 ring-gray-200 dark:bg-gray-900 dark:text-white dark:ring-gray-700"
            title={
                <span className="flex flex-wrap items-center gap-2">
                    <span className="font-mono">{tx.transactionNumber}</span>
                    <StatusBadge tone={status.tone}>{status.label}</StatusBadge>
                    {tx.fulfillmentStatus ? (
                        <StatusBadge tone="info">
                            Fulfillment: {tx.fulfillmentStatus}
                        </StatusBadge>
                    ) : null}
                    {tx.accountingPostingStatus || tx.accountingStatus ? (
                        <span className="inline-flex items-center gap-1 text-xs text-gray-500">Accounting Posting: <AccountingStatusBadge status={tx.accountingPostingStatus ?? tx.accountingStatus} /></span>
                    ) : null}
                    <span className="inline-flex items-center gap-1 text-xs text-gray-500">Financial Settlement: <StatusBadge tone={tx.financialSettlementStatus === 'SETTLED' ? 'success' : tx.financialSettlementStatus === 'PARTIALLY_SETTLED' || tx.settlementStatus === 'PARTIAL' ? 'warning' : 'info'}>{(tx.financialSettlementStatus ?? (tx.settlementStatus === 'PARTIAL' ? 'PARTIALLY_SETTLED' : tx.settlementStatus ?? 'PENDING')).replaceAll('_', ' ')}</StatusBadge></span>
                </span>
            }
            description={`${tx.salesSource.name} sale · ${dayjs(tx.transactionDate).format('MMMM D, YYYY')} · ${tx.company?.name ?? ''} · Revenue Policy: ${tx.salesSource?.revenueRecognitionPolicy ?? 'ON_DELIVERY'}`}
            headerExtra={<StatusTracker tx={tx} />}
            bodyClassName="bg-gray-50 dark:bg-gray-900/40"
            footer={
                <div className="flex w-full flex-wrap items-center justify-between gap-3">
                    <span className="text-xs text-gray-500">
                        Recorded {dateTime(tx.createdAt)}
                        {tx.confirmedAt
                            ? ` · Confirmed ${dateTime(tx.confirmedAt)}`
                            : ''}
                        {tx.shippedAt
                            ? ` · Shipped ${dateTime(tx.shippedAt)}`
                            : ''}
                        {tx.deliveredAt
                            ? ` · Delivered ${dateTime(tx.deliveredAt)}`
                            : ''}
                        {tx.completedAt
                            ? ` · Completed ${dateTime(tx.completedAt)}`
                            : ''}
                    </span>
                    <div className="flex flex-wrap gap-2">
                        {isDraft && onDelete ? (
                            <Button
                                size="sm"
                                variant="plain"
                                icon={<HiOutlineTrash />}
                                className="!text-red-500"
                                onClick={() => onDelete(tx)}
                            >
                                Delete
                            </Button>
                        ) : null}
                        {canVoid && onVoid ? (
                            <Button
                                size="sm"
                                variant="plain"
                                icon={<HiOutlineBan />}
                                className="!text-red-500"
                                onClick={() => onVoid(tx)}
                            >
                                Void
                            </Button>
                        ) : null}
                        <Button size="sm" onClick={onClose}>
                            Close
                        </Button>
                        {isDraft && onEdit ? (
                            <Button
                                size="sm"
                                icon={<HiOutlinePencil />}
                                onClick={() => onEdit(tx)}
                            >
                                Edit
                            </Button>
                        ) : null}
                        {isDraft && canUpdate ? (
                            <Button
                                size="sm"
                                variant="solid"
                                loading={busy}
                                icon={<HiOutlineClipboardCheck />}
                                onClick={() =>
                                    onConfirm
                                        ? onConfirm(tx)
                                        : void runAction('Confirmed', () =>
                                              confirmExtPlatformOrder(tx.id),
                                          )
                                }
                            >
                                Confirm & Reserve
                            </Button>
                        ) : null}
                    </div>
                </div>
            }
        >
            <div className="grid gap-4 lg:grid-cols-12">
                <div className="space-y-4 lg:col-span-8">
                    {tx.isCompanyInventory &&
                    tx.status === 'COMPLETED' &&
                    !tx.shipmentId ? (
                        <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900">
                            MM/SCM shipment is missing for this completed order.
                            Complete the package release in Warehouse
                            Management.
                        </div>
                    ) : null}
                    {tx.status === 'COMPLETED' &&
                    ['FAILED', 'POSTING_FAILED', 'PARTIALLY_POSTED'].includes(tx.accountingPostingStatus ?? tx.accountingStatus ?? '') ? (
                        <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900">
                            FICO journals are incomplete. Review the accounting
                            events below for the posting error.
                        </div>
                    ) : null}
                    {/* ── Fulfillment Action Panel ── */}
                    {canUpdate &&
                    tx.status !== 'DRAFT' &&
                    tx.status !== 'CANCELLED' &&
                    tx.status !== 'COMPLETED' &&
                    tx.status !== 'APPROVED' ? (
                        <Panel
                            icon={<HiOutlineTruck />}
                            title="Warehouse & Fulfillment Workflow"
                        >
                            {fulfillmentGuide ? (
                                <div className="mb-4 rounded-lg border border-primary/20 bg-primary/[0.04] px-3 py-3 dark:bg-primary/[0.08]">
                                    <div className="flex items-center justify-between gap-3">
                                        <p className="text-[11px] font-semibold uppercase tracking-wide text-primary">
                                            Next step
                                        </p>
                                        <p className="text-[11px] font-medium text-gray-500">
                                            Step {fulfillmentGuide.step} of 6
                                        </p>
                                    </div>
                                    <div className="mt-2 grid grid-cols-6 gap-1" aria-hidden="true">
                                        {Array.from({ length: 6 }, (_, index) => (
                                            <span key={index} className={`h-1 rounded-full ${index < fulfillmentGuide.step ? 'bg-primary' : 'bg-gray-200 dark:bg-gray-700'}`} />
                                        ))}
                                    </div>
                                    <p className="mt-2 text-sm font-semibold heading-text">
                                        {fulfillmentGuide.title}
                                    </p>
                                    <p className="mt-1 text-xs leading-5 text-gray-600 dark:text-gray-300">
                                        {fulfillmentGuide.description}
                                    </p>
                                </div>
                            ) : null}
                            {tx.status === 'CONFIRMED' ? (
                                <div className="flex flex-wrap items-center justify-between gap-3">
                                    <p className="text-xs text-gray-600 dark:text-gray-300">
                                        Inventory is reserved. Start warehouse
                                        picking to enter actual picked
                                        quantities per item.
                                    </p>
                                    <Button
                                        size="sm"
                                        variant="solid"
                                        loading={busy}
                                        onClick={() =>
                                            void runAction(
                                                'Picking started',
                                                () =>
                                                    startExtPlatformPicking(
                                                        tx.id,
                                                    ),
                                            )
                                        }
                                    >
                                        Start Picking
                                    </Button>
                                </div>
                            ) : null}

                            {tx.status === 'PICKING' ? (
                                <div className="space-y-3">
                                    <p className="text-xs text-gray-600 dark:text-gray-300">
                                        Enter actual picked quantities (0 to
                                        ordered qty; partial fulfillment
                                        supported).
                                    </p>
                                    <div className="space-y-2">
                                        {lines.map((line) => (
                                            <div
                                                key={line.id}
                                                className="grid grid-cols-12 items-center gap-2 rounded-lg border border-gray-200 p-2 text-xs dark:border-gray-700"
                                            >
                                                <div className="col-span-5">
                                                    <p className="font-medium heading-text">
                                                        {line.productName ??
                                                            line.materialName ??
                                                            line.materialCode}
                                                    </p>
                                                    <p className="text-gray-400">
                                                        Ordered:{' '}
                                                        {Number(line.quantity)}{' '}
                                                        · Reserved:{' '}
                                                        {Number(
                                                            line.reservedQuantity ??
                                                                line.quantity,
                                                        )}
                                                    </p>
                                                </div>
                                                <div className="col-span-2">
                                                    <Input
                                                        size="sm"
                                                        type="number"
                                                        min={0}
                                                        max={Number(
                                                            line.quantity,
                                                        )}
                                                        value={
                                                            pickQtyByLine[
                                                                line.id
                                                            ] ?? ''
                                                        }
                                                        onChange={(e) =>
                                                            setPickQtyByLine(
                                                                (prev) => ({
                                                                    ...prev,
                                                                    [line.id]:
                                                                        e.target
                                                                            .value,
                                                                }),
                                                            )
                                                        }
                                                    />
                                                </div>
                                                <div className="col-span-2">
                                                    <Input
                                                        size="sm"
                                                        placeholder={
                                                            line.batchNumber?.trim()
                                                                ? `Batch (order: ${line.batchNumber})`
                                                                : 'Batch # (optional)'
                                                        }
                                                        value={
                                                            batchByLine[
                                                                line.id
                                                            ] ?? ''
                                                        }
                                                        onChange={(e) =>
                                                            setBatchByLine(
                                                                (prev) => ({
                                                                    ...prev,
                                                                    [line.id]:
                                                                        e.target
                                                                            .value,
                                                                }),
                                                            )
                                                        }
                                                    />
                                                </div>
                                                <div className="col-span-3">
                                                    <Input
                                                        size="sm"
                                                        placeholder={
                                                            line.lotNumber?.trim()
                                                                ? `Lot (order: ${line.lotNumber})`
                                                                : 'Lot # (optional)'
                                                        }
                                                        value={
                                                            lotByLine[
                                                                line.id
                                                            ] ?? ''
                                                        }
                                                        onChange={(e) =>
                                                            setLotByLine(
                                                                (prev) => ({
                                                                    ...prev,
                                                                    [line.id]:
                                                                        e.target
                                                                            .value,
                                                                }),
                                                            )
                                                        }
                                                    />
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                    <div className="flex justify-end">
                                        <Button
                                            size="sm"
                                            variant="solid"
                                            loading={busy}
                                            onClick={() =>
                                                void runAction('Picked', () =>
                                                    recordExtPlatformPick(
                                                        tx.id,
                                                        {
                                                            completePicking:
                                                                true,
                                                            lines: lines.map(
                                                                (l) => ({
                                                                    lineId: l.id,
                                                                    pickedQuantity:
                                                                        Number(
                                                                            pickQtyByLine[
                                                                                l
                                                                                    .id
                                                                            ] ??
                                                                                0,
                                                                        ),
                                                                    batchNumber:
                                                                        batchByLine[
                                                                            l.id
                                                                        ]?.trim() ||
                                                                        undefined,
                                                                    lotNumber:
                                                                        lotByLine[
                                                                            l.id
                                                                        ]?.trim() ||
                                                                        undefined,
                                                                }),
                                                            ),
                                                        },
                                                    ),
                                                )
                                            }
                                        >
                                            Confirm Picked Quantities
                                        </Button>
                                    </div>
                                </div>
                            ) : null}

                            {tx.status === 'PICKED' ? (
                                <div className="flex flex-wrap items-center justify-between gap-3">
                                    <p className="text-xs text-gray-600 dark:text-gray-300">
                                        Items are picked. Start packing to
                                        verify package contents before shipment.
                                    </p>
                                    <Button
                                        size="sm"
                                        variant="solid"
                                        loading={busy}
                                        onClick={() =>
                                            void runAction(
                                                'Packing started',
                                                () =>
                                                    startExtPlatformPacking(
                                                        tx.id,
                                                    ),
                                            )
                                        }
                                    >
                                        Start Packing
                                    </Button>
                                </div>
                            ) : null}

                            {tx.status === 'PACKING' ? (
                                <div className="space-y-3">
                                    <div className="grid gap-3 sm:grid-cols-2">
                                        <Input
                                            size="sm"
                                            placeholder="Package / Waybill Ref (optional)"
                                            value={packageRef}
                                            onChange={(e) =>
                                                setPackageRef(e.target.value)
                                            }
                                        />
                                        <Input
                                            size="sm"
                                            placeholder="Packing notes (optional)"
                                            value={packingNotes}
                                            onChange={(e) =>
                                                setPackingNotes(e.target.value)
                                            }
                                        />
                                    </div>
                                    <div className="flex flex-wrap items-center justify-between gap-3">
                                        <Checkbox
                                            checked={packVerified}
                                            onChange={(checked) =>
                                                setPackVerified(checked)
                                            }
                                        >
                                            <span className="text-xs font-medium">
                                                I verify all picked items and
                                                quantities are packed accurately
                                            </span>
                                        </Checkbox>
                                        <Button
                                            size="sm"
                                            variant="solid"
                                            loading={busy}
                                            disabled={!packVerified}
                                            onClick={() =>
                                                void runAction(
                                                    'Packing verified',
                                                    () =>
                                                        verifyExtPlatformPacking(
                                                            tx.id,
                                                            {
                                                                verified:
                                                                    packVerified,
                                                                packageReference:
                                                                    packageRef.trim() ||
                                                                    undefined,
                                                                packingNotes:
                                                                    packingNotes.trim() ||
                                                                    undefined,
                                                            },
                                                        ),
                                                )
                                            }
                                        >
                                            Verify & Mark Packed
                                        </Button>
                                    </div>
                                </div>
                            ) : null}

                            {tx.status === 'PACKED' ? (
                                <div className="space-y-3">
                                    <p className="text-xs leading-5 text-gray-600 dark:text-gray-300">
                                        Release the MM package to SCM from this
                                        step. Enter a tracking number or a
                                        waybill if you have one. Either value
                                        is enough, and both can be left blank
                                        until the courier is booked.
                                    </p>
                                    <div className="grid gap-3 sm:grid-cols-2">
                                        <label className="block text-xs">
                                            <span className="mb-1 block font-medium text-gray-500">
                                                Fulfillment method
                                            </span>
                                            <Select<FulfillmentMethodOption>
                                                size="sm"
                                                options={[
                                                    ...FULFILLMENT_METHOD_OPTIONS,
                                                ]}
                                                value={
                                                    FULFILLMENT_METHOD_OPTIONS.find(
                                                        (o) =>
                                                            o.value ===
                                                            fulfillmentMethod,
                                                    ) ?? null
                                                }
                                                onChange={(o) =>
                                                    setFulfillmentMethod(
                                                        o?.value ??
                                                            'PLATFORM_MANAGED',
                                                    )
                                                }
                                            />
                                        </label>
                                        <label className="block text-xs">
                                            <span className="mb-1 block font-medium text-gray-500">
                                                {methodNeedsCourier(
                                                    fulfillmentMethod,
                                                )
                                                    ? 'Courier *'
                                                    : 'Courier (optional)'}
                                            </span>
                                            <Select
                                                size="sm"
                                                options={couriers.map(
                                                    (courier) => ({
                                                        value: courier.name,
                                                        label: `${courier.name} (${courier.code})`,
                                                    }),
                                                )}
                                                value={
                                                    couriers
                                                        .map((courier) => ({
                                                            value: courier.name,
                                                            label: `${courier.name} (${courier.code})`,
                                                        }))
                                                        .find(
                                                            (option) =>
                                                                option.value ===
                                                                courierName,
                                                        ) ?? null
                                                }
                                                placeholder={
                                                    methodNeedsCourier(
                                                        fulfillmentMethod,
                                                    )
                                                        ? 'Select courier *'
                                                        : 'Select courier (optional)'
                                                }
                                                onChange={(option) =>
                                                    setCourierName(
                                                        option?.value ?? '',
                                                    )
                                                }
                                            />
                                        </label>
                                    </div>
                                    {methodNeedsCourier(fulfillmentMethod) ? (
                                        <div className="grid gap-3 sm:grid-cols-2">
                                            <Input
                                                size="sm"
                                                placeholder="Tracking number (optional)"
                                                value={trackingNumber}
                                                onChange={(e) =>
                                                    setTrackingNumber(
                                                        e.target.value,
                                                    )
                                                }
                                            />
                                            <Input
                                                size="sm"
                                                placeholder="Shipping label / waybill (optional)"
                                                value={shippingLabelRef}
                                                onChange={(e) =>
                                                    setShippingLabelRef(
                                                        e.target.value,
                                                    )
                                                }
                                            />
                                        </div>
                                    ) : null}
                                    {fulfillmentMethod ===
                                    'THIRD_PARTY_COURIER' ? (
                                        <p className="text-[11px] text-gray-500">
                                            One of tracking number or waybill
                                            books the consignment. Leave both
                                            blank to release now and record
                                            them in Transportation & Shipping
                                            later. Courier pickup posts Goods
                                            Issue and advances the order to
                                            Shipped.
                                        </p>
                                    ) : null}
                                    <div className="flex flex-wrap justify-end gap-2">
                                        <Button
                                            size="sm"
                                            loading={busy}
                                            onClick={() =>
                                                void runAction(
                                                    'Ready for dispatch',
                                                    () =>
                                                        readyForDispatchExtPlatformOrder(
                                                            tx.id,
                                                            dispatchPayload(),
                                                        ),
                                                )
                                            }
                                        >
                                            Mark as Ready for Dispatch
                                        </Button>
                                        {fulfillmentMethod !==
                                        'THIRD_PARTY_COURIER' ? (
                                            <Button
                                                size="sm"
                                                variant="solid"
                                                loading={busy}
                                                onClick={() =>
                                                    void runAction(
                                                        'Shipped / Goods Issued',
                                                        () =>
                                                            shipExtPlatformOrder(
                                                                tx.id,
                                                                dispatchPayload(),
                                                            ),
                                                    )
                                                }
                                            >
                                                Confirm Shipment & Issue Goods
                                            </Button>
                                        ) : null}
                                    </div>
                                </div>
                            ) : null}

                            {tx.status === 'SHIPPED' ? (
                                <div className="space-y-3">
                                    {courierDeliveryPending ? (
                                        <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-900/20 dark:text-amber-200">
                                            Confirm delivery in SCM first. The
                                            linked courier consignment is
                                            currently{' '}
                                            {detailConsignment?.status ??
                                                'not booked'}
                                            ; save SCM status as Delivered
                                            before marking this transaction
                                            delivered.
                                        </p>
                                    ) : null}
                                    <div className="grid gap-3 sm:grid-cols-2">
                                        <Input
                                            size="sm"
                                            placeholder="Proof of Delivery Ref (optional)"
                                            value={podRef}
                                            onChange={(e) =>
                                                setPodRef(e.target.value)
                                            }
                                        />
                                        <div className="flex items-center justify-end">
                                            <Button
                                                size="sm"
                                                variant="solid"
                                                loading={busy}
                                                disabled={
                                                    courierDeliveryPending
                                                }
                                                onClick={() =>
                                                    void runAction(
                                                        'Delivered',
                                                        () =>
                                                            deliverExtPlatformOrder(
                                                                tx.id,
                                                                {
                                                                    proofOfDeliveryRef:
                                                                        podRef.trim() ||
                                                                        undefined,
                                                                },
                                                            ),
                                                    )
                                                }
                                            >
                                                Mark Delivered
                                            </Button>
                                        </div>
                                    </div>
                                </div>
                            ) : null}

                            {tx.status === 'DELIVERED' ? (
                                <div className="flex flex-wrap items-center justify-between gap-3">
                                    <p className="text-xs text-gray-600 dark:text-gray-300">
                                        Order is delivered. Complete the order
                                        to finalize fulfillment and release any
                                        remaining partial reservations.
                                    </p>
                                    <Button
                                        size="sm"
                                        variant="solid"
                                        loading={busy}
                                        onClick={() =>
                                            void runAction('Completed', () =>
                                                completeExtPlatformOrder(tx.id),
                                            )
                                        }
                                    >
                                        Complete Order
                                    </Button>
                                </div>
                            ) : null}
                        </Panel>
                    ) : null}

                    {tx.status !== 'DRAFT' && tx.status !== 'CANCELLED' ? (
                        <TransportationPanel
                            tx={tx}
                            canUpdate={canUpdate}
                            busy={busy}
                            onUpdated={onUpdated}
                            trackingNumber={trackingNumber}
                            shippingLabelRef={shippingLabelRef}
                            onTrackingNumberChange={setTrackingNumber}
                            onShippingLabelChange={setShippingLabelRef}
                            onBook={() =>
                                void runAction('Consignment booked', () =>
                                    readyForDispatchExtPlatformOrder(
                                        tx.id,
                                        dispatchPayload(),
                                    ),
                                )
                            }
                        />
                    ) : null}

                    {tx.isCompanyInventory &&
                    tx.status !== 'DRAFT' &&
                    tx.status !== 'CANCELLED' ? (
                        <MmWarehousePanel
                            tx={tx}
                            busy={busy}
                            onSync={() =>
                                void runAction('Warehouse synced', () =>
                                    reconcileExtPlatformMm(tx.id),
                                )
                            }
                        />
                    ) : null}

                    <Panel
                        icon={<HiOutlineDocumentText />}
                        title="Order details"
                    >
                        <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
                            <Field label="Sales channel">
                                <SourceBadge source={tx.salesSource} />
                            </Field>
                            <Field label="External order ref.">
                                {tx.externalOrderRef ? (
                                    <span className="font-mono">
                                        {tx.externalOrderRef}
                                    </span>
                                ) : null}
                            </Field>
                            <Field label="Store / platform">
                                {tx.externalPlatformName}
                            </Field>
                            <Field label="Transaction date">
                                {dayjs(tx.transactionDate).format(
                                    'MMM D, YYYY',
                                )}
                            </Field>
                            <Field label="Company">{tx.company?.name}</Field>
                            <Field label="Branch">{tx.branch?.name}</Field>
                            <Field label="Customer">
                                {tx.customer?.companyName ?? tx.customerName}
                                {tx.customer?.customerNumber ? (
                                    <span className="ml-1 text-xs text-gray-400">
                                        {tx.customer.customerNumber}
                                    </span>
                                ) : null}
                            </Field>
                        </dl>
                    </Panel>

                    <Panel
                        icon={<HiOutlineCube />}
                        title={`Products (${lines.length})`}
                    >
                        <div className="-mx-4 -my-4 overflow-x-auto">
                            <table className="min-w-full text-sm">
                                <thead>
                                    <tr className="border-b border-gray-100 text-left text-[11px] font-semibold uppercase tracking-wide text-gray-400 dark:border-gray-700">
                                        <th className="px-4 py-2.5">Product</th>
                                        <th className="px-3 py-2.5 text-right">
                                            Ord
                                        </th>
                                        <th className="px-3 py-2.5 text-right">
                                            Res / Pick / Pack / Ship
                                        </th>
                                        <th className="px-3 py-2.5 text-right">
                                            Unit price
                                        </th>
                                        <th className="px-3 py-2.5">
                                            Batch / Lot
                                        </th>
                                        <th className="px-3 py-2.5">Tax</th>
                                        <th className="px-3 py-2.5 text-right">
                                            VAT
                                        </th>
                                        <th className="px-4 py-2.5 text-right">
                                            Amount
                                        </th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-gray-100 dark:divide-gray-700">
                                    {lines.map((line) => (
                                        <tr key={line.id} className="align-top">
                                            <td className="max-w-[18rem] px-4 py-3">
                                                <div className="font-medium leading-snug heading-text">
                                                    {line.productName ??
                                                        line.materialName ??
                                                        line.materialCode}
                                                </div>
                                                {line.variantName ? (
                                                    <div className="text-xs text-gray-500">
                                                        {line.variantName}
                                                    </div>
                                                ) : null}
                                                <div className="mt-0.5 font-mono text-[11px] text-gray-400">
                                                    {[
                                                        line.sku,
                                                        line.materialCode &&
                                                            `MM ${line.materialCode}`,
                                                        line.barcode,
                                                    ]
                                                        .filter(Boolean)
                                                        .join(' · ')}
                                                </div>
                                            </td>
                                            <td className="px-3 py-3 text-right tabular-nums">
                                                {Number(line.quantity)}
                                            </td>
                                            <td className="px-3 py-3 text-right font-mono text-xs tabular-nums text-gray-600 dark:text-gray-300">
                                                {Number(
                                                    line.reservedQuantity ?? 0,
                                                )}{' '}
                                                /{' '}
                                                {Number(
                                                    line.pickedQuantity ?? 0,
                                                )}{' '}
                                                /{' '}
                                                {Number(
                                                    line.packedQuantity ?? 0,
                                                )}{' '}
                                                /{' '}
                                                {Number(
                                                    line.shippedQuantity ?? 0,
                                                )}
                                            </td>
                                            <td className="px-3 py-3 text-right tabular-nums">
                                                {money(line.unitPrice)}
                                                <div className="mt-1 text-[11px] font-normal leading-tight text-gray-400">
                                                    SRP{' '}
                                                    {line.originalSrp != null
                                                        ? money(
                                                              line.originalSrp,
                                                          )
                                                        : '—'}
                                                    {' · '}
                                                    Actual{' '}
                                                    {money(line.unitPrice)}
                                                    {' · Source: '}
                                                    {line.pricingSource ===
                                                    'MANUAL_OVERRIDE'
                                                        ? 'Manual override'
                                                        : line.pricingSource ===
                                                            'SHOP_PRICE'
                                                          ? 'Connected shop product price'
                                                          : line.pricingSource ===
                                                              'SHOP_DEFAULT'
                                                            ? 'Connected shop default'
                                                            : line.pricingSource ===
                                                                'COMPANY_PRICE'
                                                              ? 'Company platform price'
                                                            : line.pricingSource ===
                                                                'PLATFORM_PRICE'
                                                              ? 'Legacy platform price'
                                                            : line.pricingSource ===
                                                                'PRICING_TEMPLATE'
                                                              ? 'Inherited pricing template'
                                                              : 'Catalog SRP'}
                                                    {line.pricingTemplateName
                                                        ? ` · ${line.pricingTemplateName} v${line.pricingTemplateVersion ?? ''}`
                                                        : ''}
                                                    {line.pricingRuleId
                                                        ? ` · Rule ${line.pricingRuleId}`
                                                        : ''}
                                                </div>
                                                {line.manualOverrideReason ? (
                                                    <div className="mt-1 max-w-36 text-[10px] font-normal leading-tight text-amber-600">
                                                        {
                                                            line.manualOverrideReason
                                                        }
                                                    </div>
                                                ) : null}
                                            </td>
                                            <td className="px-3 py-3 font-mono text-[11px] text-gray-600 dark:text-gray-300">
                                                {[
                                                    line.batchNumber,
                                                    line.lotNumber,
                                                ]
                                                    .filter(Boolean)
                                                    .join(' / ') || '—'}
                                            </td>
                                            <td className="px-3 py-3">
                                                <TaxClassTag
                                                    classification={
                                                        line.taxClassification
                                                    }
                                                    taxCode={line.taxCode}
                                                    taxRate={
                                                        line.taxRate != null
                                                            ? Number(
                                                                  line.taxRate,
                                                              )
                                                            : null
                                                    }
                                                />
                                            </td>
                                            <td className="px-3 py-3 text-right tabular-nums">
                                                {money(line.taxAmount)}
                                            </td>
                                            <td className="px-4 py-3 text-right font-semibold tabular-nums heading-text">
                                                {money(line.grossAmount)}
                                                <div className="text-[11px] font-normal text-gray-400">
                                                    Net {money(line.netAmount)}
                                                </div>
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </Panel>

                    {/* ── Status Audit Trail ── */}
                    <Panel
                        icon={<HiOutlineClock />}
                        title={`Status Audit Trail (${history.length})`}
                    >
                        {history.length === 0 ? (
                            <p className="text-xs text-gray-500">
                                No status transitions recorded yet.
                            </p>
                        ) : (
                            <ol className="space-y-2 text-xs">
                                {history.map((h) => (
                                    <li
                                        key={h.id}
                                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-gray-100 px-3 py-2 dark:border-gray-700"
                                    >
                                        <div>
                                            <span className="font-semibold heading-text">
                                                {h.action}
                                            </span>
                                            <span className="mx-1.5 text-gray-400">
                                                ·
                                            </span>
                                            <span className="font-mono">
                                                {h.fromStatus ?? '—'} →{' '}
                                                {h.toStatus}
                                            </span>
                                            {h.notes ? (
                                                <p className="mt-0.5 text-gray-500">
                                                    {h.notes}
                                                </p>
                                            ) : null}
                                        </div>
                                        <div className="text-right text-gray-400">
                                            <div>
                                                {h.actorName ??
                                                    h.actorId ??
                                                    'System'}
                                            </div>
                                            <div>{dateTime(h.createdAt)}</div>
                                        </div>
                                    </li>
                                ))}
                            </ol>
                        )}
                    </Panel>

                    {tx.remarks ? (
                        <Panel icon={<HiOutlineDocumentText />} title="Remarks">
                            <p className="whitespace-pre-line text-sm text-gray-600 dark:text-gray-300">
                                {tx.remarks}
                            </p>
                        </Panel>
                    ) : null}
                </div>

                <aside className="lg:col-span-4">
                    <div className="space-y-4 lg:sticky lg:top-0">
                        <Panel icon={<HiOutlineReceiptTax />} title="Summary">
                            <SummaryRow
                                label="Gross sales"
                                value={grossSales}
                            />
                            <SummaryRow
                                label="Discounts"
                                value={Number(tx.discountTotal)}
                                negative
                                muted
                            />
                            <div className="my-2 border-t border-dashed border-gray-200 dark:border-gray-700" />
                            <SummaryRow
                                label="VATable sales"
                                value={vatableSales}
                                muted
                            />
                            <SummaryRow
                                label={`VAT${vatRates.length === 1 ? ` (${vatRates[0]}%)` : ''}`}
                                value={Number(tx.taxTotal)}
                                muted
                            />
                            <SummaryRow
                                label="VAT-exempt sales"
                                value={exemptSales}
                                muted
                            />
                            <SummaryRow
                                label="Zero-rated sales"
                                value={zeroRatedSales}
                                muted
                            />
                            {unconfiguredTaxSales > 0 ? (
                                <div className="rounded-md bg-amber-50 px-2 py-1.5 text-xs text-amber-800 dark:bg-amber-900/20 dark:text-amber-200">
                                    Tax not configured:{' '}
                                    {money(unconfiguredTaxSales)} — fix MM
                                    material tax before confirmation.
                                </div>
                            ) : null}
                            {nonVatSales > 0 ? (
                                <SummaryRow
                                    label="Non-VAT sales"
                                    value={nonVatSales}
                                    muted
                                />
                            ) : null}
                            <div className="mt-2 flex items-end justify-between border-t border-gray-200 pt-3 dark:border-gray-700">
                                <span className="text-sm font-semibold heading-text">
                                    Total amount
                                </span>
                                <span className="text-2xl font-bold tabular-nums heading-text">
                                    {money(total)}
                                </span>
                            </div>
                            <div className="mt-3 rounded-lg bg-gray-50 p-3 dark:bg-gray-900/40">
                                {tx.feeSnapshots?.length ? (
                                    <div className="mb-2 space-y-1 border-b border-gray-200 pb-2 dark:border-gray-700">
                                        {tx.feeSnapshots.map((fee) => (
                                            <div
                                                key={fee.id}
                                                className="flex items-start justify-between gap-3 text-xs"
                                            >
                                                <span className="text-gray-600 dark:text-gray-300">
                                                    {fee.name}{' '}
                                                    <span className="text-gray-400">
                                                        (
                                                        {fee.classification.replaceAll(
                                                            '_',
                                                            ' ',
                                                        )}
                                                        )
                                                    </span>
                                                    {fee.lineNumber != null
                                                        ? ` · line ${fee.lineNumber}`
                                                        : ''}
                                                    <span className="mt-0.5 block text-[10px] text-gray-400">
                                                        {fee.recognitionPolicy === 'AT_SETTLEMENT' && ['SETTLED', 'PARTIALLY_SETTLED'].includes(tx.settlementStatus ?? '')
                                                            ? 'Actual'
                                                            : fee.actualAmount != null
                                                              ? 'Confirmed'
                                                              : 'Estimated'}
                                                        {' · '}
                                                        {fee.recognitionPolicy === 'AT_SETTLEMENT' ? 'Recognize at payout' : 'Recognize when incurred'}
                                                        {' · '}
                                                        {fee.postingStatus === 'POSTED'
                                                            ? 'Posted'
                                                            : fee.postingStatus === 'FAILED'
                                                              ? 'Posting Failed'
                                                              : fee.recognitionPolicy === 'AT_SETTLEMENT' && tx.settlementStatus === 'PENDING'
                                                                ? 'Awaiting Settlement'
                                                                : fee.actualAmount != null
                                                                  ? 'Confirmed'
                                                                  : 'Estimated'}
                                                        {fee.journalEntryId ? ' · Journal posted' : ''}
                                                    </span>
                                                </span>
                                                <span className="shrink-0 tabular-nums">
                                                    {money(
                                                        fee.actualAmount ??
                                                            fee.estimatedAmount,
                                                    )}
                                                </span>
                                            </div>
                                        ))}
                                    </div>
                                ) : null}
                                <SummaryRow
                                    label="Platform fees"
                                    value={fees}
                                    negative
                                    muted
                                />
                                <div className="flex items-center justify-between pt-1 text-sm font-semibold heading-text">
                                    <span>Expected settlement</span>
                                    <span className="tabular-nums text-emerald-600 dark:text-emerald-400">
                                        {money(total - fees)}
                                    </span>
                                </div>
                            </div>
                        </Panel>

                        <Panel
                            icon={<HiOutlineCreditCard />}
                            title="Statuses & stock"
                        >
                            <dl className="space-y-3">
                                <Field label="Order status">{tx.status}</Field>
                                <Field label="Fulfillment status">
                                    {tx.fulfillmentStatus ?? 'UNFULFILLED'}
                                </Field>
                                <Field label="Payment status">
                                    {tx.paymentStatus === 'UNPAID' || !tx.paymentStatus ? 'UNKNOWN' : tx.paymentStatus}
                                </Field>
                                <Field label={tx.paymentMethod === 'PLATFORM_PAYOUT' ? 'Settlement method' : 'Payment method'}>
                                    {tx.paymentMethod
                                        ? paymentMethodLabel(tx.paymentMethod)
                                        : null}
                                </Field>
                                <Field label="Financial settlement">
                                    {tx.financialSettlementStatus ?? (tx.settlementStatus === 'PARTIAL' ? 'PARTIALLY_SETTLED' : tx.settlementStatus ?? 'PENDING')}
                                    {tx.settledAt ? ` · Settlement date ${dateOnly(tx.settledAt)}` : null}
                                </Field>
                                <Field label="Accounting posting">
                                    {tx.accountingPostingStatus ?? tx.accountingStatus ?? 'NOT_POSTED'}
                                </Field>
                                <Field label="Settlement / payout ref.">
                                    {tx.settlementReference ? (
                                        <span className="font-mono">
                                            {tx.settlementReference}
                                        </span>
                                    ) : null}
                                </Field>
                                {tx.actualPayout != null ? (
                                    <Field label="Actual payout">
                                        {money(tx.actualPayout)}
                                    </Field>
                                ) : null}
                                <Field label="Inventory">
                                    {tx.isCompanyInventory
                                        ? 'Company-owned stock'
                                        : 'Third-party stock'}
                                </Field>
                                <Field label="MM stock movement">
                                    <StockMovement tx={tx} />
                                </Field>
                            </dl>
                        </Panel>
                    </div>
                </aside>
            </div>

            <div className="border-t border-gray-200 bg-gray-50/50 px-4 py-4 dark:border-gray-700 dark:bg-gray-900/30 sm:px-5">
                <ExtPlatformAccountingPanel
                    transactionId={tx.id}
                    companyId={tx.companyId}
                    status={tx.status}
                    accountingPostingStatus={
                        tx.accountingPostingStatus ?? tx.accountingStatus
                    }
                    financialSettlementStatus={
                        tx.financialSettlementStatus ??
                        (tx.settlementStatus === 'PARTIAL'
                            ? 'PARTIALLY_SETTLED'
                            : tx.settlementStatus)
                    }
                    syncRevision={tx.updatedAt}
                    feeSnapshots={tx.feeSnapshots ?? []}
                    grossAmount={String(tx.grandTotal)}
                    shopId={tx.shopId}
                />
            </div>
        </FormDialog>
    )
}
