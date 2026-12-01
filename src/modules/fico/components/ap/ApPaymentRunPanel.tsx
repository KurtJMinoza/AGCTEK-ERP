'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import dayjs from 'dayjs'
import type { ColumnDef } from '@tanstack/react-table'
import AdaptiveCard from '@/components/shared/AdaptiveCard'
import Button from '@/components/ui/Button'
import Input from '@/components/ui/Input'
import Checkbox from '@/components/ui/Checkbox'
import DatePicker from '@/components/ui/DatePicker'
import Dialog from '@/components/ui/Dialog'
import { FormItem } from '@/components/ui/Form'
import StatusBadge from '@/components/shared/StatusBadge'
import { FicoCodeCell, formatFicoDate } from '../ficoTableUi'
import { formatMoney } from '../journal/journalUi'
import FicoLedgerTable from '../workbench/FicoLedgerTable'
import { FicoWorkbenchAlert } from '../workbench/FicoWorkbenchChrome'
import { accountsPayableService } from '../../services/accountsPayableService'
import type { ApPaymentRun, ApPaymentRunLine } from '../../types/accountsPayable'

type Props = {
    companyId: string
    canCreate?: boolean
    canUpdate?: boolean
}

const num = (value: string | number | undefined | null) => Number(value ?? 0)

const statusTone = (status: string) => {
    switch (status) {
        case 'APPROVED':
        case 'CONVERTED':
            return 'success' as const
        case 'UNDER_REVIEW':
        case 'GENERATED':
            return 'info' as const
        case 'REJECTED':
        case 'CANCELLED':
        case 'EXPIRED':
            return 'danger' as const
        default:
            return 'default' as const
    }
}

const ApPaymentRunPanel = ({ companyId, canCreate = false, canUpdate = false }: Props) => {
    const [loading, setLoading] = useState(false)
    const [error, setError] = useState('')
    const [runs, setRuns] = useState<ApPaymentRun[]>([])
    const [detail, setDetail] = useState<ApPaymentRun | null>(null)
    const [createOpen, setCreateOpen] = useState(false)

    const [paymentDate, setPaymentDate] = useState<Date | null>(new Date())
    const [currencyCode, setCurrencyCode] = useState('PHP')
    const [supplierId, setSupplierId] = useState('')
    const [dueFrom, setDueFrom] = useState<Date | null>(null)
    const [dueTo, setDueTo] = useState<Date | null>(null)
    const [minAmount, setMinAmount] = useState('')
    const [maxAmount, setMaxAmount] = useState('')
    const [paymentMethodCode, setPaymentMethodCode] = useState('')
    const [bankAccountId, setBankAccountId] = useState('')
    const [includeCredits, setIncludeCredits] = useState(true)
    const [includeAdvances, setIncludeAdvances] = useState(true)
    const [applyCashDiscount, setApplyCashDiscount] = useState(false)

    const loadRuns = useCallback(() => {
        setLoading(true)
        setError('')
        return accountsPayableService
            .fetchPaymentRuns({ companyId })
            .then(setRuns)
            .catch((e) => setError(e instanceof Error ? e.message : 'Load failed'))
            .finally(() => setLoading(false))
    }, [companyId])

    const loadDetail = useCallback(
        (id: string) => {
            setLoading(true)
            setError('')
            return accountsPayableService
                .fetchPaymentRun(id, companyId)
                .then((data) => {
                    setDetail(data)
                })
                .catch((e) => setError(e instanceof Error ? e.message : 'Load failed'))
                .finally(() => setLoading(false))
        },
        [companyId],
    )

    useEffect(() => {
        void loadRuns()
    }, [loadRuns])

    const runAction = async (action: () => Promise<ApPaymentRun>) => {
        setLoading(true)
        setError('')
        try {
            const updated = await action()
            setDetail(updated)
            await loadRuns()
        } catch (e) {
            setError(e instanceof Error ? e.message : 'Action failed')
        } finally {
            setLoading(false)
        }
    }

    const createRun = async () => {
        if (!paymentDate || !currencyCode.trim()) {
            setError('Payment date and currency are required.')
            return
        }
        await runAction(() =>
            accountsPayableService.createPaymentRun({
                companyId,
                paymentDate: dayjs(paymentDate).format('YYYY-MM-DD'),
                currencyCode: currencyCode.trim().toUpperCase(),
                supplierId: supplierId.trim() || undefined,
                dueDateFrom: dueFrom ? dayjs(dueFrom).format('YYYY-MM-DD') : undefined,
                dueDateTo: dueTo ? dayjs(dueTo).format('YYYY-MM-DD') : undefined,
                minAmount: minAmount ? Number(minAmount) : undefined,
                maxAmount: maxAmount ? Number(maxAmount) : undefined,
                paymentMethodCode: paymentMethodCode.trim() || undefined,
                bankAccountId: bankAccountId.trim() || undefined,
                includeCredits,
                includeAdvances,
                applyCashDiscount,
                generateImmediately: true,
            }),
        )
        setCreateOpen(false)
    }

    const toggleLine = async (line: ApPaymentRunLine) => {
        if (!detail) return
        await runAction(() =>
            accountsPayableService.updatePaymentRunLines(detail.id, {
                companyId,
                lines: [{ lineId: line.id, included: !line.included }],
            }),
        )
    }

    const listColumns = useMemo<ColumnDef<ApPaymentRun>[]>(
        () => [
            {
                header: 'Proposal',
                cell: ({ row }) => (
                    <button
                        type="button"
                        className="font-medium text-primary hover:underline"
                        onClick={() => void loadDetail(row.original.id)}
                    >
                        {row.original.proposalNumber}
                    </button>
                ),
            },
            {
                header: 'Payment date',
                cell: ({ row }) => formatFicoDate(row.original.paymentDate),
            },
            {
                header: 'Status',
                cell: ({ row }) => (
                    <StatusBadge
                        status={row.original.status}
                        tone={statusTone(row.original.status)}
                    />
                ),
            },
            {
                header: 'Suppliers',
                cell: ({ row }) => row.original.supplierCount ?? '—',
            },
            {
                header: 'Invoices',
                accessorKey: 'lineCount',
            },
            {
                header: 'Net disbursement',
                cell: ({ row }) =>
                    formatMoney(
                        row.original.currencyCode,
                        String(num(row.original.netDisbursement)),
                    ),
            },
        ],
        [loadDetail],
    )

    const lineColumns = useMemo<ColumnDef<ApPaymentRunLine>[]>(
        () => [
            {
                header: 'Include',
                cell: ({ row }) => (
                    <Checkbox
                        checked={row.original.included}
                        disabled={
                            !canUpdate ||
                            !detail ||
                            !['DRAFT', 'GENERATED', 'UNDER_REVIEW'].includes(detail.status)
                        }
                        onChange={() => void toggleLine(row.original)}
                    />
                ),
            },
            {
                header: 'Role',
                accessorKey: 'lineRole',
            },
            {
                header: 'Document',
                cell: ({ row }) =>
                    row.original.openItem?.document?.referenceNumber ??
                    row.original.openItemId.slice(0, 8),
            },
            {
                header: 'Due',
                cell: ({ row }) => formatFicoDate(row.original.openItem?.dueDate ?? null),
            },
            {
                header: 'Proposed',
                cell: ({ row }) =>
                    formatMoney(
                        detail?.currencyCode ?? '',
                        String(num(row.original.proposedAmount)),
                    ),
            },
            {
                header: 'Discount',
                cell: ({ row }) =>
                    formatMoney(
                        detail?.currencyCode ?? '',
                        String(num(row.original.discountAmount)),
                    ),
            },
            {
                header: 'Net pay',
                cell: ({ row }) =>
                    formatMoney(
                        detail?.currencyCode ?? '',
                        String(num(row.original.netPayAmount)),
                    ),
            },
            {
                header: 'Reservation',
                cell: ({ row }) => row.original.reservationStatus,
            },
        ],
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [canUpdate, detail],
    )

    return (
        <div className="space-y-4">
            {error ? <FicoWorkbenchAlert tone="danger">{error}</FicoWorkbenchAlert> : null}

            <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                    <h3 className="text-base font-semibold text-gray-900 dark:text-gray-100">
                        Payment runs
                    </h3>
                    <p className="text-sm text-gray-500">
                        Controlled selection and reservation of supplier liabilities. Approval does
                        not post a journal; convert creates payments via the existing AP engine.
                    </p>
                </div>
                <div className="flex gap-2">
                    <Button size="sm" onClick={() => void loadRuns()} loading={loading}>
                        Refresh
                    </Button>
                    {canCreate ? (
                        <Button size="sm" variant="solid" onClick={() => setCreateOpen(true)}>
                            New payment proposal
                        </Button>
                    ) : null}
                </div>
            </div>

            <FicoLedgerTable
                title="Proposals"
                description="Durable payment proposals with reservation status."
                columns={listColumns}
                data={runs}
                loading={loading && !detail}
                noData={!loading && !runs.length}
                tableMinWidthClass="min-w-[960px]"
            />

            {detail ? (
                <div className="space-y-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                        <div>
                            <div className="flex flex-wrap items-center gap-2">
                                <h4 className="text-lg font-semibold">{detail.proposalNumber}</h4>
                                <StatusBadge
                                    status={detail.status}
                                    tone={statusTone(detail.status)}
                                />
                            </div>
                            <p className="mt-1 text-sm text-gray-500">
                                Payment date {formatFicoDate(detail.paymentDate)} ·{' '}
                                {detail.currencyCode}
                                {detail.bankAccountId
                                    ? ` · bank ${detail.bankAccountId.slice(0, 8)}…`
                                    : ''}
                            </p>
                        </div>
                        <div className="flex flex-wrap gap-2">
                            {detail.status === 'DRAFT' && canCreate ? (
                                <Button
                                    size="sm"
                                    onClick={() =>
                                        void runAction(() =>
                                            accountsPayableService.generatePaymentRun(
                                                detail.id,
                                                companyId,
                                            ),
                                        )
                                    }
                                >
                                    Generate
                                </Button>
                            ) : null}
                            {detail.status === 'GENERATED' && canUpdate ? (
                                <Button
                                    size="sm"
                                    onClick={() =>
                                        void runAction(() =>
                                            accountsPayableService.submitPaymentRun(
                                                detail.id,
                                                companyId,
                                            ),
                                        )
                                    }
                                >
                                    Submit for review
                                </Button>
                            ) : null}
                            {['GENERATED', 'UNDER_REVIEW'].includes(detail.status) &&
                            canUpdate ? (
                                <Button
                                    size="sm"
                                    variant="solid"
                                    onClick={() =>
                                        void runAction(() =>
                                            accountsPayableService.approvePaymentRun(
                                                detail.id,
                                                companyId,
                                            ),
                                        )
                                    }
                                >
                                    Approve
                                </Button>
                            ) : null}
                            {['GENERATED', 'UNDER_REVIEW'].includes(detail.status) &&
                            canUpdate ? (
                                <Button
                                    size="sm"
                                    onClick={() => {
                                        const reason = window.prompt('Rejection reason')
                                        if (!reason?.trim()) return
                                        void runAction(() =>
                                            accountsPayableService.rejectPaymentRun(
                                                detail.id,
                                                companyId,
                                                reason.trim(),
                                            ),
                                        )
                                    }}
                                >
                                    Reject
                                </Button>
                            ) : null}
                            {detail.status === 'APPROVED' && canCreate ? (
                                <Button
                                    size="sm"
                                    variant="solid"
                                    onClick={() =>
                                        void runAction(() =>
                                            accountsPayableService.convertPaymentRun(
                                                detail.id,
                                                companyId,
                                            ),
                                        )
                                    }
                                >
                                    Convert to payment
                                </Button>
                            ) : null}
                            {!['CONVERTED', 'CANCELLED', 'EXPIRED'].includes(detail.status) &&
                            canUpdate ? (
                                <Button
                                    size="sm"
                                    onClick={() =>
                                        void runAction(() =>
                                            accountsPayableService.cancelPaymentRun(
                                                detail.id,
                                                companyId,
                                                'Cancelled from payment run UI',
                                            ),
                                        )
                                    }
                                >
                                    Cancel
                                </Button>
                            ) : null}
                        </div>
                    </div>

                    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                        {[
                            ['Gross payable', detail.grossLiability],
                            ['Credits applied', detail.creditApplied],
                            ['Advances applied', detail.advanceApplied],
                            ['Discounts', detail.discountAmount],
                            ['Withholding', detail.withholdingAmount],
                            ['Net disbursement', detail.netDisbursement],
                            ['Suppliers', String(detail.supplierCount ?? 0)],
                            ['Invoice lines', String(detail.lineCount)],
                        ].map(([label, amount]) => (
                            <AdaptiveCard key={String(label)} bodyClass="p-4">
                                <dt className="text-xs font-medium uppercase tracking-wide text-gray-500">
                                    {label}
                                </dt>
                                <dd className="mt-1 text-lg font-semibold tabular-nums">
                                    {['Suppliers', 'Invoice lines'].includes(String(label))
                                        ? amount
                                        : formatMoney(detail.currencyCode, String(num(amount)))}
                                </dd>
                            </AdaptiveCard>
                        ))}
                    </div>

                    {(detail.suppliers ?? []).map((group) => (
                        <div key={group.supplierId} className="space-y-2">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <FicoCodeCell
                                    icon="posting"
                                    code={group.supplier.supplierCode}
                                    name={group.supplier.supplierName}
                                />
                                <span className="text-sm tabular-nums text-gray-600">
                                    Net{' '}
                                    {formatMoney(
                                        detail.currencyCode,
                                        String(num(group.netDisbursement)),
                                    )}
                                </span>
                            </div>
                            <FicoLedgerTable
                                title={`${group.supplier.supplierCode} lines`}
                                description="Invoice and credit drill-down. Exclusion and amount changes are validated on the server."
                                columns={lineColumns}
                                data={group.lines}
                                loading={false}
                                noData={!group.lines.length}
                                tableMinWidthClass="min-w-[980px]"
                            />
                        </div>
                    ))}
                </div>
            ) : null}

            <Dialog
                isOpen={createOpen}
                onClose={() => setCreateOpen(false)}
                onRequestClose={() => setCreateOpen(false)}
                width={640}
            >
                <h4 className="mb-4 text-lg font-semibold">New payment proposal</h4>
                <div className="grid gap-3 sm:grid-cols-2">
                    <FormItem label="Payment date" asterisk>
                        <DatePicker value={paymentDate} onChange={setPaymentDate} size="sm" />
                    </FormItem>
                    <FormItem label="Currency" asterisk>
                        <Input
                            size="sm"
                            value={currencyCode}
                            onChange={(e) => setCurrencyCode(e.target.value)}
                        />
                    </FormItem>
                    <FormItem label="Supplier id (optional)">
                        <Input
                            size="sm"
                            value={supplierId}
                            onChange={(e) => setSupplierId(e.target.value)}
                            placeholder="Limit to one supplier"
                        />
                    </FormItem>
                    <FormItem label="Payment method">
                        <Input
                            size="sm"
                            value={paymentMethodCode}
                            onChange={(e) => setPaymentMethodCode(e.target.value)}
                        />
                    </FormItem>
                    <FormItem label="Paying bank account id">
                        <Input
                            size="sm"
                            value={bankAccountId}
                            onChange={(e) => setBankAccountId(e.target.value)}
                        />
                    </FormItem>
                    <FormItem label="Due date from">
                        <DatePicker value={dueFrom} onChange={setDueFrom} size="sm" />
                    </FormItem>
                    <FormItem label="Due date to">
                        <DatePicker value={dueTo} onChange={setDueTo} size="sm" />
                    </FormItem>
                    <FormItem label="Min amount">
                        <Input
                            size="sm"
                            value={minAmount}
                            onChange={(e) => setMinAmount(e.target.value)}
                        />
                    </FormItem>
                    <FormItem label="Max amount">
                        <Input
                            size="sm"
                            value={maxAmount}
                            onChange={(e) => setMaxAmount(e.target.value)}
                        />
                    </FormItem>
                </div>
                <div className="mt-3 space-y-2">
                    <Checkbox checked={includeCredits} onChange={setIncludeCredits}>
                        Include available credit memos
                    </Checkbox>
                    <Checkbox checked={includeAdvances} onChange={setIncludeAdvances}>
                        Include supplier advances
                    </Checkbox>
                    <Checkbox checked={applyCashDiscount} onChange={setApplyCashDiscount}>
                        Apply early-payment discount (blocks convert until discount G/L is configured)
                    </Checkbox>
                </div>
                <div className="mt-6 flex justify-end gap-2">
                    <Button size="sm" onClick={() => setCreateOpen(false)}>
                        Close
                    </Button>
                    <Button size="sm" variant="solid" loading={loading} onClick={() => void createRun()}>
                        Create &amp; generate
                    </Button>
                </div>
            </Dialog>
        </div>
    )
}

export default ApPaymentRunPanel
