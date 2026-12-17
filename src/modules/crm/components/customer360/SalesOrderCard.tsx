'use client'

import { useState } from 'react'
import Link from 'next/link'
import Card from '@/components/ui/Card'
import Dialog from '@/components/ui/Dialog'
import Tag from '@/components/ui/Tag'
import StatusBadge from '@/components/shared/StatusBadge'
import { SD_SALES_ORDERS_PATH } from '../OpportunitySalesOrderDialog'
import { opportunityHref } from '../../utils/deepLinks'
import { formatDate, formatEnumLabel, formatMoney } from '../../utils/format'
import { ORDER_STATUS_TONE } from './statusTones'
import type { Customer360Order } from '../../types'

const total = (order: Customer360Order) =>
    formatMoney(order.totalAmount === null ? null : Number(order.totalAmount), order.currency)

/** Logo saved on the company record. Null keeps the company code on the filter. */
export function companyLogoSrc(company?: {
    logoUrl?: string | null
} | null): string | null {
    return company?.logoUrl?.trim() || null
}

/** The same company logo shown on Organization → Companies, fitted inside the round filter. */
export function CompanyLogo({
    logoUrl,
    label,
}: {
    logoUrl?: string | null
    label: string
}) {
    const src = logoUrl?.trim()
    if (!src) return <>{label}</>
    return (
        <img
            src={src}
            alt={label}
            className="block h-full w-full bg-white object-contain"
        />
    )
}

/** POS register branch. Ecommerce orders have none, so the chip stays off. */
function branchLabel(order: Customer360Order): string | null {
    if (order.branch?.code) return order.branch.code
    if (order.branch?.name) return order.branch.name
    if (order.branchName) return order.branchName
    return null
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
    return (
        <div>
            <dt className="text-xs uppercase tracking-wide text-gray-400">{label}</dt>
            <dd className="mt-0.5">{children}</dd>
        </div>
    )
}

/** Read-only sales order card; SD owns the order (click for a summary, Open in SD for the record). */
export default function SalesOrderCard({ order }: { order: Customer360Order }) {
    const [open, setOpen] = useState(false)
    const branch = branchLabel(order)
    const companyLine = order.company
        ? order.company.code
            ? `${order.company.code} · ${order.company.name}`
            : order.company.name
        : order.companyName || 'Unassigned'
    const branchLine = order.branch
        ? order.branch.code
            ? `${order.branch.code} · ${order.branch.name}`
            : order.branch.name
        : branch || '—'
    return (
        <>
            <Card clickable bodyClass="p-4" onClick={() => setOpen(true)}>
                <div className="flex items-start justify-between gap-2">
                    <span className="font-semibold">{order.orderNumber}</span>
                    <StatusBadge tone={ORDER_STATUS_TONE[order.status] ?? 'default'}>{formatEnumLabel(order.status)}</StatusBadge>
                </div>
                {branch ? (
                    <div className="mt-2">
                        <Tag className="text-gray-600">{branch}</Tag>
                    </div>
                ) : null}
                <p className="mt-2 text-lg font-semibold tabular-nums">{total(order)}</p>
                <p className="mt-1 text-xs text-gray-500">
                    {formatEnumLabel(order.channel)} · {formatDate(order.createdAt)}
                </p>
                {order.opportunity ? (
                    <p className="mt-1 truncate text-xs text-gray-500">From {order.opportunity.name}</p>
                ) : null}
            </Card>

            <Dialog isOpen={open} width={480} onClose={() => setOpen(false)} onRequestClose={() => setOpen(false)}>
                <div className="flex items-center gap-2">
                    <h5>Sales order {order.orderNumber}</h5>
                    <StatusBadge tone={ORDER_STATUS_TONE[order.status] ?? 'default'}>{formatEnumLabel(order.status)}</StatusBadge>
                </div>
                <dl className="mt-4 grid grid-cols-2 gap-3 text-sm">
                    <Field label="Total">{total(order)}</Field>
                    <Field label="Lines">{order.lineCount}</Field>
                    <Field label="Channel">{formatEnumLabel(order.channel)}</Field>
                    <Field label="Source">{formatEnumLabel(order.source)}</Field>
                    <Field label="Company">{companyLine}</Field>
                    <Field label="Branch">{branchLine}</Field>
                    <Field label="Created">{formatDate(order.createdAt)}</Field>
                    <Field label="From opportunity">
                        {order.opportunity ? (
                            <Link href={opportunityHref(order.opportunity.id)} className="text-primary hover:underline">
                                {order.opportunity.name}
                            </Link>
                        ) : (
                            '—'
                        )}
                    </Field>
                </dl>
                <p className="mt-4 text-xs text-gray-500">
                    Sales owns this order (pricing, fulfillment, billing); CRM shows it read-only.{' '}
                    <Link href={SD_SALES_ORDERS_PATH} className="text-primary hover:underline">
                        Open in SD
                    </Link>
                </p>
            </Dialog>
        </>
    )
}
