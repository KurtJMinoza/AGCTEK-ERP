'use client'

import Link from 'next/link'
import { useMemo, useState } from 'react'
import useSWR from 'swr'
import type { ColumnDef } from '@tanstack/react-table'
import Alert from '@/components/ui/Alert'
import Button from '@/components/ui/Button'
import Card from '@/components/ui/Card'
import { FormItem } from '@/components/ui/Form'
import Input from '@/components/ui/Input'
import DataTable from '@/components/shared/DataTable'
import StatusBadge from '@/components/shared/StatusBadge'
import { getApiErrorMessage } from '@/modules/scm/utils/apiError'
import { salesOrderHref } from '@/modules/sd/utils/invoiceDisplay'
import CrmSelect from './CrmSelect'
import {
    apiApproveResellerUpgrade,
    apiCloseResellerUpgrade,
    apiCreateResellerUpgradeOrder,
    apiListRegistrationTiers,
    apiListResellerUpgrades,
    apiRequestResellerUpgrade,
    apiVerifyResellerUpgradePayment,
} from '../services/crmApi'
import {
    RESELLER_PAYMENT_METHODS,
    type ResellerPackageOrderOutcome,
    type ResellerPaymentMethod,
    type ResellerUpgrade,
} from '../types'
import {
    crmTone,
    enumOptions,
    formatDate,
    formatEnumLabel,
    formatMoney,
} from '../utils/format'

type Props = {
    registrationId: string
    companyId: string
    profileStatus: string
    currentTierCode: string
    canRequest: boolean
    canVerify: boolean
    canApprove: boolean
    canCancel: boolean
    onChanged: () => void
}

const MONEY = /^\d{1,16}(\.\d{1,2})?$/

function orderNotice(order: ResellerPackageOrderOutcome) {
    if (order.problem) return `No upgrade order yet: ${order.problem}`
    if (order.fulfillmentWarning)
        return `Order ${order.orderNumber} created, not reserved yet: ${order.fulfillmentWarning}`
    return order.orderNumber ? `Order ${order.orderNumber} created.` : null
}

/** Paid tier upgrades: one person verifies the payment, a different person approves. */
export default function ResellerUpgradesPanel(props: Props) {
    const { registrationId, companyId, profileStatus, currentTierCode } = props
    const upgrades = useSWR(['crm-reseller-upgrades', registrationId], () =>
        apiListResellerUpgrades(registrationId),
    )
    const tiers = useSWR(
        companyId ? ['crm-reseller-registration-tiers', companyId] : null,
        () => apiListRegistrationTiers(companyId),
    )
    const [toTierId, setToTierId] = useState<string | null>(null)
    const [paymentMethod, setPaymentMethod] =
        useState<ResellerPaymentMethod>('GCASH')
    const [paymentReference, setPaymentReference] = useState('')
    const [shippingFee, setShippingFee] = useState('0.00')
    const [reason, setReason] = useState('')
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const [notice, setNotice] = useState<string | null>(null)

    const rows = useMemo(() => upgrades.data ?? [], [upgrades.data])
    const open = rows.find((row) => row.status === 'PENDING') ?? null
    const tierOptions = useMemo(
        () =>
            (tiers.data ?? [])
                .filter(
                    (tier) => tier.isActive && tier.code !== currentTierCode,
                )
                .map((tier) => ({
                    value: tier.id,
                    label: `${tier.name} · ${formatMoney(Number(tier.packageAmount))}`,
                })),
        [tiers.data, currentTierCode],
    )

    const run = async (work: () => Promise<string | null>) => {
        setBusy(true)
        setError(null)
        try {
            setNotice(await work())
            await upgrades.mutate()
            props.onChanged()
        } catch (err) {
            setError(
                getApiErrorMessage(
                    err,
                    'The upgrade action could not be completed',
                ),
            )
        } finally {
            setBusy(false)
        }
    }

    const columns: ColumnDef<ResellerUpgrade>[] = [
        {
            header: 'Requested',
            cell: ({ row }) => formatDate(row.original.createdAt),
        },
        {
            header: 'Upgrade',
            cell: ({ row }) =>
                `${row.original.fromTier.name} → ${row.original.toTier.name}`,
        },
        {
            header: 'Difference',
            cell: ({ row }) => formatMoney(Number(row.original.amount)),
        },
        {
            header: 'Status',
            cell: ({ row }) => (
                <StatusBadge tone={crmTone(row.original.status)}>
                    {row.original.status === 'PENDING' &&
                    !row.original.paymentVerified
                        ? 'Payment unverified'
                        : formatEnumLabel(row.original.status)}
                </StatusBadge>
            ),
        },
        {
            header: 'Order',
            cell: ({ row }) => {
                const order = row.original.salesOrder
                if (order) {
                    return (
                        <Link
                            className="text-primary hover:underline"
                            href={salesOrderHref(order.orderNumber)}
                        >
                            {order.orderNumber}
                        </Link>
                    )
                }
                if (row.original.status !== 'APPROVED')
                    return row.original.rejectedReason ?? '—'
                return props.canApprove ? (
                    <Button
                        size="xs"
                        loading={busy}
                        onClick={() =>
                            run(async () =>
                                orderNotice(
                                    (
                                        await apiCreateResellerUpgradeOrder(
                                            registrationId,
                                            row.original.id,
                                        )
                                    ).order,
                                ),
                            )
                        }
                    >
                        Create order
                    </Button>
                ) : (
                    'Not created yet'
                )
            },
        },
    ]

    const referenceRequired = paymentMethod !== 'CASH'
    const canSubmit =
        Boolean(toTierId) &&
        MONEY.test(shippingFee.trim()) &&
        (!referenceRequired || paymentReference.trim().length > 0)

    return (
        <Card bodyClass="p-4">
            <h6 className="mb-1">Tier upgrades</h6>
            <p className="mb-3 text-sm text-gray-500">
                The reseller pays the difference between the new package and the
                package already paid. One person verifies the payment and a
                different person approves. Approval moves the reseller to the
                new tier and creates the upgrade order in Sales.
            </p>
            {error ? (
                <Alert showIcon type="danger" className="mb-3">
                    {error}
                </Alert>
            ) : null}
            {notice ? (
                <Alert showIcon type="info" className="mb-3">
                    {notice}
                </Alert>
            ) : null}

            {open ? (
                <div className="mb-4 rounded-lg border border-gray-200 p-3 text-sm dark:border-gray-700">
                    <p className="mb-2 font-semibold">
                        Pending: {open.fromTier.name} → {open.toTier.name}
                    </p>
                    <p className="mb-2">
                        {formatMoney(Number(open.toPackageAmount))} package less{' '}
                        {formatMoney(Number(open.paidPackageAmount))} already
                        paid ={' '}
                        <strong>{formatMoney(Number(open.amount))}</strong>
                        {Number(open.shippingFee) > 0
                            ? `, plus ${formatMoney(Number(open.shippingFee))} shipping`
                            : ''}
                        . {formatEnumLabel(open.paymentMethod)}
                        {open.paymentReference
                            ? ` · ${open.paymentReference}`
                            : ''}
                    </p>
                    <p className="mb-3 text-gray-500">
                        {open.paymentVerified
                            ? `Payment verified ${formatDate(open.verifiedAt)}.`
                            : 'Payment is not verified yet.'}
                    </p>
                    <div className="flex flex-col gap-2">
                        <div className="flex flex-wrap gap-2">
                            {props.canVerify ? (
                                <Button
                                    size="sm"
                                    loading={busy}
                                    disabled={open.paymentVerified}
                                    onClick={() =>
                                        run(async () => {
                                            await apiVerifyResellerUpgradePayment(
                                                registrationId,
                                                open.id,
                                            )
                                            return 'Upgrade payment verified.'
                                        })
                                    }
                                >
                                    Verify payment
                                </Button>
                            ) : null}
                            {props.canApprove ? (
                                <Button
                                    size="sm"
                                    variant="solid"
                                    loading={busy}
                                    disabled={!open.paymentVerified}
                                    onClick={() =>
                                        run(async () => {
                                            const result =
                                                await apiApproveResellerUpgrade(
                                                    registrationId,
                                                    open.id,
                                                )
                                            return `Upgraded to ${result.upgrade.toTier.name}. ${orderNotice(result.order) ?? ''}`.trim()
                                        })
                                    }
                                >
                                    Approve upgrade
                                </Button>
                            ) : null}
                        </div>
                        {props.canApprove || props.canCancel ? (
                            <>
                                <Input
                                    textArea
                                    placeholder="Reason to reject or cancel"
                                    value={reason}
                                    onChange={(event) =>
                                        setReason(event.target.value)
                                    }
                                />
                                <div className="flex flex-wrap gap-2">
                                    {props.canApprove ? (
                                        <Button
                                            size="sm"
                                            loading={busy}
                                            disabled={!reason.trim()}
                                            onClick={() =>
                                                run(async () => {
                                                    await apiCloseResellerUpgrade(
                                                        registrationId,
                                                        open.id,
                                                        'reject',
                                                        reason.trim(),
                                                    )
                                                    setReason('')
                                                    return 'Upgrade rejected.'
                                                })
                                            }
                                        >
                                            Reject
                                        </Button>
                                    ) : null}
                                    {props.canCancel ? (
                                        <Button
                                            size="sm"
                                            loading={busy}
                                            disabled={!reason.trim()}
                                            onClick={() =>
                                                run(async () => {
                                                    await apiCloseResellerUpgrade(
                                                        registrationId,
                                                        open.id,
                                                        'cancel',
                                                        reason.trim(),
                                                    )
                                                    setReason('')
                                                    return 'Upgrade cancelled.'
                                                })
                                            }
                                        >
                                            Cancel request
                                        </Button>
                                    ) : null}
                                </div>
                            </>
                        ) : null}
                    </div>
                </div>
            ) : props.canRequest && profileStatus === 'ACTIVE' ? (
                <div className="mb-4 grid gap-x-3 md:grid-cols-2">
                    <FormItem label="Upgrade to">
                        <CrmSelect
                            options={tierOptions}
                            value={toTierId}
                            placeholder="Select a tier"
                            isLoading={tiers.isLoading}
                            onChange={setToTierId}
                        />
                    </FormItem>
                    <FormItem label="Payment method">
                        <CrmSelect
                            options={enumOptions(RESELLER_PAYMENT_METHODS)}
                            value={paymentMethod}
                            onChange={(value) =>
                                setPaymentMethod(
                                    (value as ResellerPaymentMethod) ?? 'GCASH',
                                )
                            }
                        />
                    </FormItem>
                    <FormItem
                        label={
                            referenceRequired
                                ? 'Payment reference'
                                : 'Payment reference (optional)'
                        }
                    >
                        <Input
                            value={paymentReference}
                            onChange={(event) =>
                                setPaymentReference(event.target.value)
                            }
                        />
                    </FormItem>
                    <FormItem
                        label="Shipping fee"
                        invalid={!MONEY.test(shippingFee.trim())}
                        errorMessage="Enter an amount such as 150.00"
                    >
                        <Input
                            value={shippingFee}
                            onChange={(event) =>
                                setShippingFee(event.target.value)
                            }
                        />
                    </FormItem>
                    <div className="md:col-span-2">
                        <Button
                            size="sm"
                            variant="solid"
                            loading={busy}
                            disabled={!canSubmit}
                            onClick={() =>
                                run(async () => {
                                    const created =
                                        await apiRequestResellerUpgrade(
                                            registrationId,
                                            {
                                                toTierId: toTierId!,
                                                paymentMethod,
                                                paymentReference:
                                                    paymentReference.trim() ||
                                                    null,
                                                shippingFee: shippingFee.trim(),
                                            },
                                        )
                                    setToTierId(null)
                                    setPaymentReference('')
                                    return `Upgrade requested. The reseller owes ${formatMoney(Number(created.amount))}. Verify the payment next.`
                                })
                            }
                        >
                            Request upgrade
                        </Button>
                    </div>
                </div>
            ) : null}

            <DataTable
                columns={columns}
                data={rows}
                loading={upgrades.isLoading}
                hidePagination
            />
        </Card>
    )
}
