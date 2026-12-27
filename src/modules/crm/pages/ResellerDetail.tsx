'use client'

import Link from 'next/link'
import { useMemo, useState, type ReactNode } from 'react'
import useSWR from 'swr'
import { useParams } from 'next/navigation'
import Alert from '@/components/ui/Alert'
import Button from '@/components/ui/Button'
import Card from '@/components/ui/Card'
import Input from '@/components/ui/Input'
import Tag from '@/components/ui/Tag'
import ConfirmDialog from '@/components/shared/ConfirmDialog'
import DataTable from '@/components/shared/DataTable'
import PageContainer from '@/components/shared/PageContainer'
import PageHeader from '@/components/shared/PageHeader'
import StatusBadge from '@/components/shared/StatusBadge'
import type { ColumnDef } from '@tanstack/react-table'
import usePermissions from '@/utils/hooks/usePermissions'
import AttachmentsPanel from '../components/AttachmentsPanel'
import AuditTrail from '../components/AuditTrail'
import ResellerMembershipCard from '../components/ResellerMembershipCard'
import ResellerUpgradesPanel from '../components/ResellerUpgradesPanel'
import { useReseller } from '../hooks/useResellers'
import {
    apiApproveReseller,
    apiChangeResellerStatus,
    apiCreateResellerPackageOrder,
    apiGetAuditTrail,
    apiListResellerRebates,
    apiRejectReseller,
    apiVerifyResellerPayment,
    type StaffResellerStatus,
} from '../services/crmApi'
import type { ResellerPackageOrderOutcome, ResellerRebate } from '../types'
import { getApiErrorMessage } from '@/modules/scm/utils/apiError'
import { salesOrderHref } from '@/modules/sd/utils/invoiceDisplay'
import { crmResellerDetailBreadcrumbs } from '../utils/breadcrumbs'
import { crmTone, formatDate, formatEnumLabel, formatMoney } from '../utils/format'

export default function ResellerDetailPage() {
    const params = useParams<{ id: string }>()
    const id = params.id
    const { registration, loading, error, reload } = useReseller(id)
    const rebates = useSWR(id ? ['crm-reseller-rebates', id] : null, () => apiListResellerRebates(id))
    const rebateColumns = useMemo<ColumnDef<ResellerRebate>[]>(
        () => [
            {
                header: 'Order',
                cell: ({ row }) => row.original.orderNumber ?? row.original.salesOrderId,
            },
            {
                header: 'Base',
                cell: ({ row }) => formatMoney(Number(row.original.baseAmount), row.original.currency),
            },
            { header: 'Rate', cell: ({ row }) => `${row.original.rebatePct}%` },
            {
                header: 'Rebate',
                cell: ({ row }) => formatMoney(Number(row.original.openAmount), row.original.currency),
            },
            {
                header: 'Status',
                cell: ({ row }) => (
                    <StatusBadge tone={crmTone(row.original.status)}>
                        {row.original.status === 'APPROVED'
                            ? 'Payable'
                            : row.original.awaitingDelivery
                              ? 'Awaiting delivery'
                              : row.original.status === 'PENDING'
                                ? 'On hold'
                                : formatEnumLabel(row.original.status)}
                    </StatusBadge>
                ),
            },
            {
                header: 'Payable',
                cell: ({ row }) =>
                    row.original.awaitingDelivery ? 'After delivery' : formatDate(row.original.payableAt),
            },
        ],
        [],
    )
    const { can } = usePermissions()
    const canVerify = can('crm.reseller-payment-verification', 'update')
    const canApprove = can('crm.reseller-approvals', 'update')
    const canAttach = can('crm.resellers', 'create')
    const canChangeStatus = can('crm.reseller-status', 'update')
    const [reason, setReason] = useState('')
    const [statusReason, setStatusReason] = useState('')
    const [confirmTerminate, setConfirmTerminate] = useState(false)
    const [actionError, setActionError] = useState<string | null>(null)
    const [notice, setNotice] = useState<string | null>(null)
    const [busy, setBusy] = useState(false)
    const [historyToken, setHistoryToken] = useState(0)

    const run = async (work: () => Promise<string | null>) => {
        setBusy(true)
        setActionError(null)
        try {
            setNotice(await work())
            setHistoryToken((value) => value + 1)
            await Promise.all([reload(), rebates.mutate()])
        } catch (err) {
            setActionError(getApiErrorMessage(err, 'The action could not be completed'))
        } finally {
            setBusy(false)
        }
    }

    if (!registration) {
        return (
            <PageContainer>
                <PageHeader title="Reseller registration" breadcrumbs={crmResellerDetailBreadcrumbs()} />
                {error ? (
                    <Alert showIcon type="danger">
                        {getApiErrorMessage(error, 'Unable to load the registration')}
                    </Alert>
                ) : (
                    <p className="text-sm text-gray-500">{loading ? 'Loading…' : null}</p>
                )}
            </PageContainer>
        )
    }

    const pending = registration.status === 'PENDING'
    const profile = registration.profile
    const changeStatus = (to: StaffResellerStatus, done: string) =>
        run(async () => {
            await apiChangeResellerStatus(id, to, statusReason.trim())
            setStatusReason('')
            return done
        })

    return (
        <PageContainer>
            <PageHeader
                title={registration.fullName}
                description={`${registration.businessName} · ${registration.tier?.name ?? 'Package'} ${formatMoney(Number(registration.packageAmount), 'PHP')}`}
                breadcrumbs={crmResellerDetailBreadcrumbs(registration.fullName)}
                actions={
                    <div className="flex items-center gap-2">
                        <StatusBadge tone={crmTone(registration.status)}>
                            {formatEnumLabel(registration.status)}
                        </StatusBadge>
                        {profile && profile.status !== 'ACTIVE' ? (
                            <StatusBadge tone={crmTone(profile.status)}>
                                {formatEnumLabel(profile.status)}
                            </StatusBadge>
                        ) : null}
                        {pending && !registration.paymentVerified ? (
                            <Tag className="bg-amber-100 text-amber-700">Payment unverified</Tag>
                        ) : null}
                    </div>
                }
            />
            {actionError ? (
                <Alert showIcon type="danger" className="mb-4">
                    {actionError}
                </Alert>
            ) : null}
            {notice ? (
                <Alert showIcon type="success" className="mb-4">
                    {notice}
                </Alert>
            ) : null}
            {registration.warnings && registration.warnings.length > 0 ? (
                <Alert showIcon type="warning" className="mb-4">
                    {registration.warnings.join(' ')}
                </Alert>
            ) : null}
            <div className="grid gap-4 lg:grid-cols-3">
                <Card className="lg:col-span-2" bodyClass="p-4">
                    <dl className="grid gap-3 text-sm md:grid-cols-2">
                        <Item label="Nickname" value={registration.nickname} />
                        <Item label="Mobile" value={registration.mobile} />
                        <Item label="Email" value={registration.email || '—'} />
                        <Item label="Facebook" value={registration.fbAccount} />
                        <Item label="Messaging" value={registration.messagingHandle} />
                        <Item label="City / province" value={registration.cityProvince} />
                        <Item label="Address" value={registration.address} />
                        <Item label="Discount (recorded)" value={`${registration.discountPct}%`} />
                        <Item label="Rebate (recorded)" value={`${registration.rebatePct}%`} />
                        <Item
                            label="Heard about us"
                            value={
                                registration.referralSource === 'OTHER'
                                    ? registration.referralSourceOther || 'Other'
                                    : formatEnumLabel(registration.referralSource)
                            }
                        />
                        <Item
                            label="Recruiter"
                            value={
                                registration.recruiterProfile
                                    ? `${registration.recruiterProfile.resellerCode} · ${registration.recruiterProfile.customer.contactName}`
                                    : '—'
                            }
                        />
                        <Item
                            label="Payment"
                            value={`${formatEnumLabel(registration.paymentMethod)}${registration.paymentReference ? ` · ${registration.paymentReference}` : ''}`}
                        />
                        <Item label="Courier" value={registration.preferredCourier} />
                        <Item label="Delivery" value={registration.deliveryAddress} />
                        <Item label="Shipping fee" value={formatMoney(Number(registration.shippingFee), 'PHP')} />
                        <Item
                            label="Reseller ID"
                            value={registration.profile?.resellerCode ?? 'Assigned on approval'}
                        />
                        {registration.customerId ? (
                            <Item
                                label="Customer"
                                value={
                                    <Link className="text-primary hover:underline" href={`/crm/customers/${registration.customerId}`}>
                                        {registration.customer
                                            ? `${registration.customer.companyName} · ${registration.customer.customerNumber}`
                                            : 'Open customer'}
                                    </Link>
                                }
                            />
                        ) : null}
                        {registration.rejectedReason ? (
                            <Item label="Rejection" value={registration.rejectedReason} />
                        ) : null}
                    </dl>
                    <p className="mt-3 text-xs text-gray-500">Signed {formatDate(registration.signedAt)}</p>
                </Card>
                <div className="flex flex-col gap-4">
                <Card bodyClass="p-4">
                    <h6 className="mb-3">Approval</h6>
                    <p className="mb-3 text-sm text-gray-500">
                        Payment is verified by one person. A different person approves.
                    </p>
                    {registration.verifiedAt ? (
                        <p className="mb-3 text-sm">Verified {formatDate(registration.verifiedAt)}</p>
                    ) : (
                        <p className="mb-3 text-sm">Payment is not verified yet.</p>
                    )}
                    {pending && (canVerify || canApprove) ? (
                        <div className="flex flex-col gap-2">
                            {canVerify ? (
                                <Button
                                    size="sm"
                                    loading={busy}
                                    disabled={registration.paymentVerified}
                                    onClick={() => run(async () => {
                                        await apiVerifyResellerPayment(id)
                                        return 'Payment verified.'
                                    })}
                                >
                                    Verify payment
                                </Button>
                            ) : null}
                            {canApprove ? (
                                <>
                                    <Button
                                        size="sm"
                                        variant="solid"
                                        loading={busy}
                                        disabled={!registration.paymentVerified}
                                        onClick={() =>
                                            run(async () => {
                                                const result = await apiApproveReseller(id)
                                                const code = result.profile?.resellerCode
                                                const email = result.welcomeEmail.sent
                                                    ? 'Welcome email sent.'
                                                    : 'Welcome email was not sent.'
                                                const order = result.packageOrder ? packageOrderNotice(result.packageOrder) : ''
                                                return `Approved. Reseller ID ${code}. ${email} ${order}`.trim()
                                            })
                                        }
                                    >
                                        Approve
                                    </Button>
                                    <Input
                                        textArea
                                        placeholder="Reason for rejection"
                                        value={reason}
                                        onChange={(event) => setReason(event.target.value)}
                                    />
                                    <Button
                                        size="sm"
                                        loading={busy}
                                        disabled={!reason.trim()}
                                        onClick={() =>
                                            run(async () => {
                                                await apiRejectReseller(id, reason.trim())
                                                return 'Registration rejected.'
                                            })
                                        }
                                    >
                                        Reject
                                    </Button>
                                </>
                            ) : null}
                        </div>
                    ) : (
                        <p className="text-sm text-gray-500">
                            {pending ? 'You can view this registration.' : `Decided ${formatDate(registration.approvedAt)}`}
                        </p>
                    )}
                </Card>
                {profile ? (
                    <Card bodyClass="p-4">
                        <div className="mb-3 flex items-center justify-between gap-2">
                            <h6>Reseller status</h6>
                            <StatusBadge tone={crmTone(profile.status)}>{formatEnumLabel(profile.status)}</StatusBadge>
                        </div>
                        <p className="mb-3 text-sm text-gray-500">
                            {profile.status === 'ACTIVE'
                                ? `${profile.tier.name} tier. Gets the reseller discount and earns rebates.`
                                : profile.status === 'SUSPENDED'
                                  ? 'No discount and no new rebates. Rebates on hold stay on hold until reactivated.'
                                  : profile.status === 'EXPIRED'
                                    ? 'Membership expired. No discount and no new rebates until reactivated, which starts a new term.'
                                    : 'Terminated. Unpaid rebates were cancelled. This cannot be undone.'}
                        </p>
                        {profile.statusReason ? (
                            <p className="mb-3 text-sm">
                                {profile.statusReason}
                                <span className="block text-xs text-gray-500">
                                    Changed {formatDate(profile.statusChangedAt)}
                                </span>
                            </p>
                        ) : null}
                        {canChangeStatus && profile.status !== 'TERMINATED' ? (
                            <div className="flex flex-col gap-2">
                                <Input
                                    textArea
                                    placeholder="Reason (required)"
                                    value={statusReason}
                                    onChange={(event) => setStatusReason(event.target.value)}
                                />
                                <div className="flex flex-wrap gap-2">
                                    {profile.status === 'ACTIVE' ? (
                                        <Button
                                            size="sm"
                                            loading={busy}
                                            disabled={!statusReason.trim()}
                                            onClick={() => changeStatus('SUSPENDED', 'Reseller suspended.')}
                                        >
                                            Suspend
                                        </Button>
                                    ) : (
                                        <Button
                                            size="sm"
                                            variant="solid"
                                            loading={busy}
                                            disabled={!statusReason.trim()}
                                            onClick={() => changeStatus('ACTIVE', 'Reseller reactivated.')}
                                        >
                                            Reactivate
                                        </Button>
                                    )}
                                    <Button
                                        size="sm"
                                        loading={busy}
                                        disabled={!statusReason.trim()}
                                        onClick={() => setConfirmTerminate(true)}
                                    >
                                        Terminate
                                    </Button>
                                </div>
                            </div>
                        ) : null}
                    </Card>
                ) : null}
                {registration.status === 'APPROVED' ? (
                    <Card bodyClass="p-4">
                        <h6 className="mb-3">Package order</h6>
                        {registration.packageSalesOrder ? (
                            <p className="text-sm">
                                <Link
                                    className="text-primary hover:underline"
                                    href={salesOrderHref(registration.packageSalesOrder.orderNumber)}
                                >
                                    {registration.packageSalesOrder.orderNumber}
                                </Link>
                                {' · '}
                                {formatEnumLabel(registration.packageSalesOrder.status)}
                                {registration.packageSalesOrder.paymentStatus
                                    ? ` · ${registration.packageSalesOrder.paymentStatus}`
                                    : ''}
                            </p>
                        ) : (
                            <>
                                <p className="mb-3 text-sm text-gray-500">
                                    No sales order yet. Set a package product on the tier in Reseller Settings, then create it.
                                </p>
                                {canApprove ? (
                                    <Button
                                        size="sm"
                                        loading={busy}
                                        onClick={() =>
                                            run(async () =>
                                                packageOrderNotice((await apiCreateResellerPackageOrder(id)).packageOrder),
                                            )
                                        }
                                    >
                                        Create package order
                                    </Button>
                                ) : null}
                            </>
                        )}
                    </Card>
                ) : null}
                {registration.membership && profile && profile.status !== 'TERMINATED' ? (
                    <ResellerMembershipCard membership={registration.membership} />
                ) : null}
                </div>
            </div>
            {profile && profile.status !== 'TERMINATED' ? (
                <div className="mt-4">
                    <ResellerUpgradesPanel
                        registrationId={id}
                        companyId={registration.companyId}
                        profileStatus={profile.status}
                        currentTierCode={profile.tier.code}
                        canRequest={can('crm.resellers', 'create')}
                        canVerify={canVerify}
                        canApprove={canApprove}
                        canCancel={can('crm.resellers', 'update')}
                        onChanged={() => {
                            setHistoryToken((value) => value + 1)
                            void reload()
                        }}
                    />
                </div>
            ) : null}
            <ConfirmDialog
                isOpen={confirmTerminate}
                type="danger"
                title="Terminate this reseller?"
                confirmText="Terminate"
                confirmButtonProps={{ loading: busy }}
                onClose={() => setConfirmTerminate(false)}
                onRequestClose={() => setConfirmTerminate(false)}
                onCancel={() => setConfirmTerminate(false)}
                onConfirm={() => {
                    setConfirmTerminate(false)
                    void changeStatus('TERMINATED', 'Reseller terminated. Unpaid rebates were cancelled.')
                }}
            >
                <p>
                    {profile?.resellerCode} loses the discount for good, and every rebate not yet paid is cancelled.
                    This cannot be undone.
                </p>
            </ConfirmDialog>
            {registration.profile ? (
                <div className="mt-4">
                    <h6 className="mb-2">Rebates earned</h6>
                    <p className="mb-2 text-sm text-gray-500">
                        Earned when someone this reseller recruited pays for an order. On hold until the return window passes, then payable. For shipped orders the window starts at delivery. Finance pays it out later.
                    </p>
                    <DataTable
                        columns={rebateColumns}
                        data={rebates.data ?? []}
                        loading={rebates.isLoading}
                        hidePagination
                    />
                </div>
            ) : null}
            <div className="mt-4">
                <h6 className="mb-2">Signed form</h6>
                <AttachmentsPanel
                    parent={{ kind: 'registration', id }}
                    canUpload={canAttach && registration.status !== 'REJECTED'}
                    canRemove={can('crm.resellers', 'update') && pending}
                    onChanged={() => setHistoryToken((value) => value + 1)}
                />
            </div>
            <div className="mt-4">
                <h6 className="mb-2">History</h6>
                <AuditTrail
                    sourceKey={`registration:${id}`}
                    refreshToken={historyToken}
                    load={() => apiGetAuditTrail({ kind: 'registration', id })}
                />
            </div>
        </PageContainer>
    )
}

function packageOrderNotice(order: ResellerPackageOrderOutcome) {
    if (order.problem) return `No package order yet: ${order.problem}`
    if (order.fulfillmentWarning) {
        return `Package order ${order.orderNumber} created, stock not reserved yet: ${order.fulfillmentWarning}`
    }
    return order.orderNumber ? `Package order ${order.orderNumber} created.` : ''
}

function Item({ label, value }: { label: string; value: ReactNode }) {
    return (
        <div>
            <dt className="text-xs text-gray-500">{label}</dt>
            <dd>{value}</dd>
        </div>
    )
}
