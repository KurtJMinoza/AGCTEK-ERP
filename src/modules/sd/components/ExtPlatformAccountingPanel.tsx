'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import Button from '@/components/ui/Button'
import { AccountingStatusBadge } from '@/components/shared/StatusBadge'
import Input from '@/components/ui/Input'
import Select from '@/components/ui/Select'
import Dialog from '@/components/ui/Dialog'
import {
    treasuryService,
    type TreasuryAccount,
    type TreasuryBankStatementLine,
} from '@/modules/fico/services/treasuryService'
import {
    fetchExtPlatformAccounting,
    fetchExtPlatformSettlementAccounts,
    recordExtPlatformSettlement,
    retryExtPlatformAccounting,
    reverseExtPlatformFeeAccounting,
    reverseExtPlatformSettlement,
    type ExtPlatformAccountingSnapshot,
} from '../services/extPlatformFinanceService'
import { updateExternalPlatformShop } from '../services/extPlatformService'
import AutomaticJournalSection from './AutomaticJournalSection'
import type { ExternalPlatformFeeSnapshot } from '../types/extPlatform'
import { accountsReceivableService } from '@/modules/fico/services/accountsReceivableService'
import usePermissions from '@/utils/hooks/usePermissions'

const manilaBusinessDate = () =>
    new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Manila',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
    }).format(new Date())

const roundSettlementMoney = (value: number) =>
    Math.round((value + Number.EPSILON) * 100) / 100

const readSettlementAttachment = (file: File) =>
    new Promise<{
        fileName: string
        contentBase64: string
        documentType: string
        mimeType: string
    }>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => {
            const data = String(reader.result ?? '')
            resolve({
                fileName: file.name,
                contentBase64: data.slice(data.indexOf(',') + 1),
                documentType: 'OTHER',
                mimeType: file.type || 'application/octet-stream',
            })
        }
        reader.onerror = () =>
            reject(new Error('Unable to read settlement attachment.'))
        reader.readAsDataURL(file)
    })

const isEligibleMarketplaceBank = (account: TreasuryAccount) => {
    const gl = account.glAccount
    return (
        account.accountKind === 'BANK' &&
        account.status === 'ACTIVE' &&
        !account.postingBlocked &&
        gl.accountType === 'ASSET' &&
        gl.status === 'ACTIVE' &&
        gl.isPostingAccount === true &&
        gl.allowAutomaticPosting === true &&
        gl.isReconciliationAccount === false &&
        !gl.taxCategory &&
        !/receivable|inventory|tax|cogs|cost.of.goods|wip|write.off/i.test(
            `${gl.accountName} ${gl.accountGroup?.code ?? ''} ${gl.accountGroup?.name ?? ''}`,
        )
    )
}

const FULFILLMENT_READY_FOR_PAYOUT = [
    'SHIPPED',
    'DELIVERED',
    'COMPLETED',
    'APPROVED',
] as const

const ACCOUNTING_POSTED = new Set(['POSTED', 'PARTIALLY_POSTED'])
const ACCOUNTING_IN_FLIGHT = new Set([
    'POSTING',
    'PENDING',
    'PROCESSING',
    'RETRY_SCHEDULED',
])
const ACCOUNTING_FAILED = new Set(['POSTING_FAILED', 'FAILED'])
export const EXT_PLATFORM_ACCOUNTING_CHANGED_EVENT =
    'erp:ext-platform-accounting-changed'

type Props = {
    transactionId: string
    companyId: string
    status: string
    accountingPostingStatus?: string | null
    financialSettlementStatus?: string | null
    /** Bumps when the parent transaction row changes (e.g. after fulfillment). */
    syncRevision?: string | null
    feeSnapshots: ExternalPlatformFeeSnapshot[]
    grossAmount: string
    shopId?: string | null
}

export default function ExtPlatformAccountingPanel({
    transactionId,
    companyId,
    status,
    accountingPostingStatus,
    financialSettlementStatus,
    syncRevision,
    feeSnapshots,
    grossAmount,
    shopId,
}: Props) {
    const { can } = usePermissions()
    // Payout confirmation is part of owning the marketplace sale. It must not
    // require general FICO AR module access — AWIC cashiers can settle their own
    // channel sales without being able to open the FICO modules.
    const canConfirmPayout = can('sd.ext-platform-sales', 'update')
    const canReconcileBank = can('fico.treasury', 'update')
    const canReversePayout = can('fico.journal-reversal', 'create')
    const [loading, setLoading] = useState(true)
    const [snapshot, setSnapshot] =
        useState<ExtPlatformAccountingSnapshot | null>(null)
    const [error, setError] = useState<string | null>(null)
    const [retrying, setRetrying] = useState(false)
    const [settlementOpen, setSettlementOpen] = useState(false)
    const [adjustingPayout, setAdjustingPayout] = useState(false)
    const [settlementSaving, setSettlementSaving] = useState(false)
    const [treasuryAccounts, setTreasuryAccounts] = useState<TreasuryAccount[]>(
        [],
    )
    const [ineligibleBankAccounts, setIneligibleBankAccounts] = useState<
        TreasuryAccount[]
    >([])
    const [treasuryAccountId, setTreasuryAccountId] = useState('')
    const [settlementDate, setSettlementDate] = useState('')
    const [settlementReference, setSettlementReference] = useState('')
    const [actualPayout, setActualPayout] = useState('')
    const [actualDeductionAmounts, setActualDeductionAmounts] = useState<
        Record<string, string>
    >({})
    const [settlementAttachment, setSettlementAttachment] =
        useState<File | null>(null)
    const [saveBankAsDefault, setSaveBankAsDefault] = useState(false)
    const [settlementIdempotencyKey, setSettlementIdempotencyKey] = useState('')
    const [settlementError, setSettlementError] = useState<string | null>(null)
    const [reversalSnapshotId, setReversalSnapshotId] = useState('')
    const [reversalReason, setReversalReason] = useState('')
    const [reversalSaving, setReversalSaving] = useState(false)
    const [reversalError, setReversalError] = useState<string | null>(null)
    const [settlementReversalId, setSettlementReversalId] = useState('')
    const [settlementReversalReason, setSettlementReversalReason] = useState('')
    const [settlementReversalSaving, setSettlementReversalSaving] = useState(false)
    const [settlementReversalError, setSettlementReversalError] = useState<string | null>(null)
    const [salesReversalReconSaving, setSalesReversalReconSaving] = useState(false)
    const [salesReversalReconError, setSalesReversalReconError] = useState<string | null>(null)
    const [bankReconSettlementId, setBankReconSettlementId] = useState('')
    const [bankStatementLines, setBankStatementLines] = useState<TreasuryBankStatementLine[]>([])
    const [bankStatementLineId, setBankStatementLineId] = useState('')
    const [bankReconLoading, setBankReconLoading] = useState(false)
    const [bankReconSaving, setBankReconSaving] = useState(false)
    const [bankReconError, setBankReconError] = useState<string | null>(null)
    const snapshotDigestRef = useRef('')
    const snapshotRequestRef = useRef<symbol | null>(null)
    const payoutRefreshPending = useRef(false)

    const notifyAccountingChanged = useCallback(() => {
        window.dispatchEvent(
            new CustomEvent(EXT_PLATFORM_ACCOUNTING_CHANGED_EVENT, {
                detail: { transactionId },
            }),
        )
    }, [transactionId])

    const reloadSnapshot = useCallback(
        async (options?: { silent?: boolean }) => {
            const request = Symbol()
            snapshotRequestRef.current = request
            if (!options?.silent) {
                setLoading(true)
                setError(null)
            }
            try {
                const data = await fetchExtPlatformAccounting(
                    transactionId,
                    companyId,
                )
                if (request !== snapshotRequestRef.current) return
                setError(null)
                setSnapshot(data)
                const digest = JSON.stringify({
                    accounting:
                        data.accountingPostingStatus ?? data.accountingStatus,
                    revenue: data.revenuePostingStatus,
                    receivable: Boolean(data.receivable),
                    settlement: data.settlementStatus,
                    financialSettlement: data.financialSettlementStatus,
                    actualSettlement: data.actualSettlement,
                    outstandingReceivable: data.outstandingReceivable,
                    arClearing: data.arClearingStatus,
                    fees: data.feePostingStatus,
                    journals: data.journals?.length ?? 0,
                    events:
                        data.accountingEvents?.map(
                            (event) => `${event.eventType}:${event.status}`,
                        ) ?? [],
                })
                const changed = digest !== snapshotDigestRef.current
                snapshotDigestRef.current = digest
                // The dashboard was already notified when the payout committed.
                if (changed && !payoutRefreshPending.current) {
                    notifyAccountingChanged()
                }
                payoutRefreshPending.current = false
            } catch (err: unknown) {
                if (request !== snapshotRequestRef.current) return
                setSnapshot(null)
                setError(
                    payoutRefreshPending.current
                        ? 'Payout saved. Unable to refresh accounting details.'
                        : err instanceof Error
                          ? err.message
                          : 'Unable to load automatic journal entries.',
                )
            } finally {
                if (request === snapshotRequestRef.current) {
                    snapshotRequestRef.current = null
                    setLoading(false)
                }
            }
        },
        [transactionId, companyId, notifyAccountingChanged],
    )

    useEffect(() => {
        snapshotDigestRef.current = ''
        payoutRefreshPending.current = false
    }, [transactionId])

    useEffect(() => {
        void reloadSnapshot()
    }, [
        reloadSnapshot,
        status,
        accountingPostingStatus,
        financialSettlementStatus,
        syncRevision,
    ])

    useEffect(() => {
        const onRefresh = (event: Event) => {
            const scoped = event as CustomEvent<{ transactionId?: string }>
            if (
                scoped.detail?.transactionId &&
                scoped.detail.transactionId !== transactionId
            ) {
                return
            }
            void reloadSnapshot({ silent: true })
        }
        window.addEventListener('erp:fulfillment-changed', onRefresh)
        return () => {
            window.removeEventListener('erp:fulfillment-changed', onRefresh)
        }
    }, [reloadSnapshot, transactionId])

    const accountingUiCatchUp = useMemo(() => {
        if (
            !FULFILLMENT_READY_FOR_PAYOUT.includes(
                status as (typeof FULFILLMENT_READY_FOR_PAYOUT)[number],
            )
        ) {
            return false
        }
        const settlement =
            snapshot?.financialSettlementStatus ??
            financialSettlementStatus ??
            'PENDING'
        if (settlement !== 'PENDING') return false

        const parentAccounting = (accountingPostingStatus ?? '')
            .trim()
            .toUpperCase()
        const snapshotAccounting = (
            snapshot?.accountingPostingStatus ??
            snapshot?.accountingStatus ??
            ''
        )
            .trim()
            .toUpperCase()

        if (ACCOUNTING_FAILED.has(snapshotAccounting)) return false

        if (ACCOUNTING_IN_FLIGHT.has(snapshotAccounting)) return true
        if (!ACCOUNTING_POSTED.has(snapshotAccounting)) return true
        if (
            ACCOUNTING_POSTED.has(parentAccounting) &&
            !ACCOUNTING_POSTED.has(snapshotAccounting)
        ) {
            return true
        }
        if (
            ACCOUNTING_POSTED.has(snapshotAccounting) &&
            !snapshot?.receivable
        ) {
            return true
        }
        const pendingEvents = (snapshot?.accountingEvents ?? []).some(
            (event) =>
                !['CONSUMED', 'NOT_REQUIRED', 'FAILED'].includes(
                    (event.status ?? '').toUpperCase(),
                ),
        )
        if (pendingEvents) return true
        if (
            ACCOUNTING_POSTED.has(snapshotAccounting) &&
            (snapshot?.revenuePostingStatus ?? '').toUpperCase() === 'POSTED' &&
            (snapshot?.journals?.length ?? 0) === 0
        ) {
            return true
        }
        return false
    }, [
        status,
        snapshot,
        accountingPostingStatus,
        financialSettlementStatus,
    ])

    useEffect(() => {
        if (!accountingUiCatchUp) return
        const timer = window.setInterval(() => {
            if (!snapshotRequestRef.current) void reloadSnapshot({ silent: true })
        }, 2000)
        return () => window.clearInterval(timer)
    }, [accountingUiCatchUp, reloadSnapshot])

    const receivable = snapshot?.receivable
    const selectedTreasuryAccount = treasuryAccounts.find(
        (account) => account.id === treasuryAccountId,
    )
    const deductibleFees = feeSnapshots.filter(
        (fee) => fee.settlementDeductible !== false,
    )
    const actualFeeTotal = deductibleFees.reduce(
        (sum, fee) => sum + (Number(actualDeductionAmounts[fee.id]) || 0),
        0,
    )
    const currentReceivable = Number(
        receivable?.openAmount ?? receivable?.originalAmount ?? 0,
    )
    const previouslyRecognizedArFeeBase = deductibleFees.reduce(
        (sum, fee) =>
            fee.recognitionPolicy === 'AT_CONFIRMATION' &&
            fee.postingStatus === 'POSTED' &&
            fee.offsetDeterminationKey === 'CUSTOMER_RECON'
                ? sum + Number(fee.estimatedAmount || 0)
                : sum,
        0,
    )
    const feeAllocationRatio =
        Number(grossAmount) > 0 ? currentReceivable / Number(grossAmount) : 0
    const expectedFeeTotal = deductibleFees.reduce(
        (sum, fee) =>
            sum + Number(fee.estimatedAmount || 0) * feeAllocationRatio,
        0,
    )
    const expectedNetPayout = Math.max(0, currentReceivable - expectedFeeTotal)
    const actualPayoutAmount = Number(actualPayout || 0)
    const adjustedGrossAllocation = actualPayoutAmount + actualFeeTotal
    const remainingReceivable = currentReceivable - adjustedGrossAllocation
    const retryPosting = async () => {
        setRetrying(true)
        setError(null)
        try {
            setSnapshot(await retryExtPlatformAccounting(transactionId))
        } catch (err) {
            setError(
                err instanceof Error
                    ? err.message
                    : 'Unable to retry accounting posting.',
            )
        } finally {
            setRetrying(false)
        }
    }

    const reverseFeePosting = async () => {
        if (!reversalSnapshotId || reversalReason.trim().length < 3) {
            setReversalError(
                'Enter a reversal reason of at least 3 characters.',
            )
            return
        }
        setReversalSaving(true)
        setReversalError(null)
        try {
            setSnapshot(
                await reverseExtPlatformFeeAccounting(
                    transactionId,
                    reversalSnapshotId,
                    {
                        companyId,
                        reason: reversalReason.trim(),
                        postingDate: manilaBusinessDate(),
                    },
                ),
            )
            setReversalSnapshotId('')
            setReversalReason('')
        } catch (err) {
            setReversalError(
                err instanceof Error
                    ? err.message
                    : 'Unable to reverse fee accounting.',
            )
        } finally {
            setReversalSaving(false)
        }
    }

    const reverseSettlementPosting = async () => {
        if (!settlementReversalId || settlementReversalReason.trim().length < 3) {
            setSettlementReversalError('Enter a reversal reason of at least 3 characters.')
            return
        }
        setSettlementReversalSaving(true)
        setSettlementReversalError(null)
        try {
            await reverseExtPlatformSettlement(transactionId, settlementReversalId, {
                companyId,
                reason: settlementReversalReason.trim(),
                postingDate: manilaBusinessDate(),
            })
            setSettlementReversalId('')
            setSettlementReversalReason('')
            await reloadSnapshot()
        } catch (err) {
            setSettlementReversalError(err instanceof Error ? err.message : 'Unable to reverse marketplace payout.')
        } finally {
            setSettlementReversalSaving(false)
        }
    }

    const findBankStatementLines = async (settlementId: string, bankAccountCode: string, netPayout: string) => {
        setBankReconSettlementId(settlementId)
        setBankStatementLineId('')
        setBankReconError(null)
        setBankReconLoading(true)
        try {
            const lines = await treasuryService.listBankStatementLines(companyId)
            setBankStatementLines(lines.filter((line) =>
                line.status === 'UNMATCHED' &&
                line.direction === 'CREDIT' &&
                line.treasuryAccount.accountCode === bankAccountCode &&
                Math.abs(Number(line.amount) - Number(netPayout)) <= 0.01,
            ))
        } catch (err) {
            setBankReconError(err instanceof Error ? err.message : 'Unable to load bank statement lines.')
        } finally {
            setBankReconLoading(false)
        }
    }

    const reconcileMarketplacePayout = async () => {
        if (!bankReconSettlementId || !bankStatementLineId) return
        setBankReconSaving(true)
        setBankReconError(null)
        try {
            await treasuryService.matchMarketplacePayout(bankReconSettlementId, {
                companyId,
                bankStatementLineId,
            })
            setBankReconSettlementId('')
            setBankStatementLineId('')
            setSnapshot(await fetchExtPlatformAccounting(transactionId, companyId))
        } catch (err) {
            setBankReconError(err instanceof Error ? err.message : 'Unable to reconcile the bank payout.')
        } finally {
            setBankReconSaving(false)
        }
    }

    const reconcileSalesReversalAr = async () => {
        setSalesReversalReconSaving(true)
        setSalesReversalReconError(null)
        try {
            await accountsReceivableService.reconcileExternalPlatformReversal(transactionId, companyId)
            setSnapshot(await fetchExtPlatformAccounting(transactionId, companyId))
        } catch (err) {
            setSalesReversalReconError(err instanceof Error ? err.message : 'Unable to reconcile the sales reversal in AR.')
        } finally {
            setSalesReversalReconSaving(false)
        }
    }

    const openSettlement = async () => {
        setSettlementError(null)
        try {
            const accounts = await fetchExtPlatformSettlementAccounts(
                transactionId,
                companyId,
            )
            const activeBanks = accounts.filter(
                (account) =>
                    account.accountKind === 'BANK' &&
                    account.status === 'ACTIVE' &&
                    !account.postingBlocked,
            )
            const active = accounts.filter(isEligibleMarketplaceBank)
            setIneligibleBankAccounts(
                activeBanks.filter(
                    (account) => !isEligibleMarketplaceBank(account),
                ),
            )
            setTreasuryAccounts(active)
            const configuredId = receivable?.defaultSettlementTreasuryAccountId
            setTreasuryAccountId(
                configuredId &&
                    active.some((account) => account.id === configuredId)
                    ? configuredId
                    : '',
            )
            const businessDate = manilaBusinessDate()
            setSettlementDate(businessDate)
            setSettlementReference('')
            setActualPayout('')
            setActualDeductionAmounts({})
            setSettlementAttachment(null)
            setSaveBankAsDefault(false)
            setAdjustingPayout(false)
            setSettlementIdempotencyKey(crypto.randomUUID())
            setSettlementOpen(true)
        } catch (err) {
            setSettlementError(
                err instanceof Error
                    ? err.message
                    : 'Unable to load bank accounts.',
            )
        }
    }

    const submitSettlement = async (confirmExpected = false) => {
        const deductions = deductibleFees.map((fee) => ({
            snapshotId: fee.id,
            classification: fee.classification,
            amount: roundSettlementMoney(
                confirmExpected
                    ? Number(fee.estimatedAmount || 0) * feeAllocationRatio
                    : Number(actualDeductionAmounts[fee.id] || 0),
            ),
            description: fee.name,
        }))
        const deductionTotal = deductions.reduce(
            (sum, deduction) => sum + deduction.amount,
            0,
        )
        const grossAllocation = confirmExpected
            ? currentReceivable
            : actualPayoutAmount + deductionTotal
        const previouslyRecognizedArFees =
            Number(grossAmount) > 0
                ? (previouslyRecognizedArFeeBase * grossAllocation) /
                  Number(grossAmount)
                : 0
        const receivableClearAmount = Math.max(
            grossAllocation - previouslyRecognizedArFees,
            0,
        )
        const payoutAmount = roundSettlementMoney(
            confirmExpected
                ? Math.max(0, grossAllocation - deductionTotal)
                : actualPayoutAmount,
        )

        if (!treasuryAccountId) {
            setSettlementError('Select a receiving bank account to continue.')
            return
        }
        if (!settlementDate) {
            setSettlementError('Select the actual settlement date.')
            return
        }
        if (
            !confirmExpected &&
            (!actualPayout.trim() ||
                !Number.isFinite(payoutAmount) ||
                payoutAmount < 0)
        ) {
            setSettlementError('Enter the actual payout received.')
            return
        }
        if (
            grossAllocation <= 0 ||
            receivableClearAmount - currentReceivable > 0.01
        ) {
            setSettlementError(
                'Payout and deductions cannot clear more than the open marketplace receivable after fees already recognized at confirmation.',
            )
            return
        }
        if (
            !confirmExpected &&
            deductibleFees.some(
                (fee) => !actualDeductionAmounts[fee.id]?.trim(),
            )
        ) {
            setSettlementError(
                'Enter each actual marketplace deduction. Use 0.00 when no deduction was taken.',
            )
            return
        }
        if (saveBankAsDefault && shopId) {
            try {
                await updateExternalPlatformShop(shopId, {
                    defaultSettlementTreasuryAccountId: treasuryAccountId,
                })
            } catch (err) {
                setSettlementError(
                    err instanceof Error
                        ? err.message
                        : 'Unable to save the connected shop default bank account.',
                )
                return
            }
        }

        setSettlementSaving(true)
        setSettlementError(null)
        try {
            const attachment =
                !confirmExpected && settlementAttachment
                    ? await readSettlementAttachment(settlementAttachment)
                    : undefined
            await recordExtPlatformSettlement(transactionId, {
                companyId,
                treasuryAccountId,
                settlementDate,
                settlementAmount: grossAllocation,
                actualPayout: payoutAmount,
                ...(deductions.length
                    ? {
                          actualPlatformFees: deductionTotal,
                          actualDeductions: deductions,
                      }
                    : {}),
                ...(settlementReference.trim()
                    ? { settlementReference: settlementReference.trim() }
                    : {}),
                idempotencyKey: settlementIdempotencyKey,
                ...(attachment ? { attachment } : {}),
            })
            // The payout is committed even if the accounting read fails.
            setSettlementOpen(false)
            setSnapshot(null)
            payoutRefreshPending.current = true
            notifyAccountingChanged()
            await reloadSnapshot()
        } catch (err) {
            setSettlementError(
                err instanceof Error
                    ? err.message
                    : 'Unable to record marketplace payout.',
            )
        } finally {
            setSettlementSaving(false)
        }
    }

    return (
        <div className="space-y-3">
            {snapshot ? (
                <div className="rounded-lg border border-gray-200 bg-white p-3 dark:border-gray-700 dark:bg-gray-900/40">
                    <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-3 xl:grid-cols-6">
                        {[
                            [
                                'Accounting posting',
                                snapshot.accountingPostingStatus ??
                                    snapshot.accountingStatus,
                            ],
                            ['Revenue', snapshot.revenuePostingStatus],
                            ['Inventory', snapshot.inventoryPostingStatus],
                            ['Marketplace fees', snapshot.feePostingStatus],
                            [
                                'Financial settlement',
                                snapshot.financialSettlementStatus ??
                                    snapshot.settlementStatus,
                            ],
                            ['Marketplace AR', snapshot.arClearingStatus],
                        ].map(([label, value]) => (
                            <div
                                key={label}
                                className="rounded border border-gray-100 px-2 py-1.5 dark:border-gray-700"
                            >
                                <p className="text-gray-500">{label}</p>
                                <p className="mt-0.5 font-semibold">
                                    {label === 'Accounting posting' ? (
                                        <AccountingStatusBadge status={value} />
                                    ) : (
                                        value.replaceAll('_', ' ')
                                    )}
                                </p>
                            </div>
                        ))}
                    </div>
                    <div className="mt-3 grid grid-cols-2 gap-x-3 gap-y-1.5 text-xs sm:grid-cols-4">
                        {[
                            ['Gross sales', snapshot.grossSales],
                            ['Discounts', snapshot.discounts],
                            [
                                'Platform fees',
                                snapshot.actualPlatformFees ??
                                    snapshot.platformFees,
                            ],
                            [
                                'Expected settlement',
                                snapshot.expectedSettlement,
                            ],
                            [
                                'Actual settlement',
                                snapshot.actualSettlement ?? 'Pending',
                            ],
                            [
                                'Open marketplace AR',
                                snapshot.outstandingReceivable ?? '—',
                            ],
                            ['Cost of goods sold', snapshot.costOfGoodsSold],
                            ['Gross profit', snapshot.grossProfit],
                            [
                                snapshot.profitAfterMarketplaceFeesIsEstimated
                                    ? 'Estimated profit after fees'
                                    : 'Profit after fees',
                                snapshot.profitAfterMarketplaceFees,
                            ],
                        ].map(([label, value]) => (
                            <div
                                key={label}
                                className="flex justify-between gap-2 border-b border-gray-100 py-1 dark:border-gray-700"
                            >
                                <span className="text-gray-500">{label}</span>
                                {label === 'Actual settlement' &&
                                snapshot.actualSettlement === null &&
                                snapshot.financialSettlementStatus ===
                                    'PENDING' ? (
                                    <span className="flex flex-wrap items-center justify-end gap-2">
                                        <span className="font-medium">
                                            Pending
                                        </span>
                                        <Button
                                            size="xs"
                                            variant="plain"
                                            className="!h-6 !px-1 !text-blue-600"
                                            onClick={() =>
                                                void openSettlement()
                                            }
                                        >
                                            Confirm payout
                                        </Button>
                                        {settlementError ? (
                                            <span
                                                role="alert"
                                                className="w-full text-xs text-red-600"
                                            >
                                                {settlementError}
                                            </span>
                                        ) : null}
                                    </span>
                                ) : (
                                    <span className="font-medium tabular-nums">
                                        {typeof value === 'string' &&
                                        /^-?\d+(\.\d+)?$/.test(value)
                                            ? `PHP ${Number(value).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                                            : value}
                                    </span>
                                )}
                            </div>
                        ))}
                    </div>
                    <p className="mt-2 text-[11px] text-gray-500">
                        Buyer payment:{' '}
                        {snapshot.buyerPaymentStatus ?? snapshot.paymentStatus}.
                        Marketplace payout is tracked separately.
                    </p>
                </div>
            ) : null}
            {receivable ? (
                <div className="rounded-lg border border-gray-200 bg-white px-3 py-2 text-xs dark:border-gray-700 dark:bg-gray-900/40">
                    {snapshot?.marketplaceReceivableIssue ? (
                        <div
                            role="alert"
                            className="mb-2 rounded-md border border-amber-200 bg-amber-50 px-2.5 py-2 text-amber-900 dark:border-amber-900/50 dark:bg-amber-900/20 dark:text-amber-100"
                        >
                            <p className="font-semibold">
                                Review marketplace AR clearing
                            </p>
                            <p className="mt-0.5">
                                {snapshot.marketplaceReceivableIssue}
                            </p>
                        </div>
                    ) : null}
                    <p className="font-semibold heading-text">
                        Marketplace receivable ·{' '}
                        {receivable.platformName ??
                            receivable.platformCode ??
                            'External platform'}
                    </p>
                    <p className="mt-1 text-gray-600 dark:text-gray-300">
                        {receivable.customerName ?? 'Counterparty'}
                        {receivable.externalOrderRef
                            ? ` · ${receivable.externalOrderRef}`
                            : ''}{' '}
                        · open{' '}
                        <span className="font-mono tabular-nums">
                            {receivable.openAmount ?? receivable.originalAmount}
                        </span>{' '}
                        · {receivable.openItemStatus ?? '—'}
                    </p>
                    <p className="text-gray-500">
                        Original: {receivable.originalAmount ?? '—'} ·
                        settled: {receivable.settledAmount ?? '0'} · due:{' '}
                        {receivable.dueDate ?? '—'} · Settlement:{' '}
                        {snapshot?.settlementStatus ?? 'PENDING'}
                        {snapshot?.actualPayout
                            ? ` · paid ${snapshot.actualPayout}`
                            : null}
                        {snapshot?.settlementEvidenceReference
                            ? ` · evidence ${snapshot.settlementEvidenceReference}`
                            : null}
                    </p>
                    {snapshot?.salesReversalNeedsArReconciliation ? (
                        <div className="mt-2 rounded border border-amber-300 bg-amber-50 px-2 py-2 text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
                            <p>Revenue reversal {snapshot.salesReversalJournalDocumentNumber ?? ''} is posted, but the AR document remains open. Reconcile it as a non-cash sales reversal after active receipts and payouts have been reversed.</p>
                            {salesReversalReconError ? <p className="mt-1 text-xs">{salesReversalReconError}</p> : null}
                            <Button size="sm" variant="solid" className="mt-2" loading={salesReversalReconSaving} disabled={salesReversalReconSaving} onClick={() => void reconcileSalesReversalAr()}>
                                Reconcile sales reversal in AR
                            </Button>
                        </div>
                    ) : null}
                </div>
            ) : null}
            {snapshot?.feeAccounting?.length ? (
                <div className="rounded-lg border border-gray-200 bg-white px-3 py-2 dark:border-gray-700 dark:bg-gray-900/40">
                    <p className="text-xs font-semibold heading-text">
                        Platform fee accounting
                    </p>
                    <div className="mt-2 space-y-2">
                        {(() => {
                            const renderedJournals = new Set<string>()
                            return snapshot.feeAccounting.map((fee) => {
                                const journalId = fee.journalEntryId
                                const canReverse = Boolean(
                                    journalId &&
                                        fee.postingStatus === 'POSTED' &&
                                        fee.recognitionPolicy ===
                                            'AT_CONFIRMATION' &&
                                        snapshot.settlementStatus ===
                                            'PENDING' &&
                                        !renderedJournals.has(journalId),
                                )
                                if (journalId) renderedJournals.add(journalId)
                                return (
                                    <div
                                        key={fee.snapshotId}
                                        className="rounded border border-gray-100 px-2 py-1.5 dark:border-gray-700"
                                    >
                                        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs">
                                            <span>
                                                {fee.name} ·{' '}
                                                {fee.classification.replaceAll(
                                                    '_',
                                                    ' ',
                                                )}{' '}
                                                ·{' '}
                                                {fee.actualAmount ??
                                                    fee.estimatedAmount}
                                            </span>
                                            <span className="text-gray-500">
                                                {fee.postingStatus ===
                                                'PENDING_RECOGNITION'
                                                    ? 'Pending recognition'
                                                    : fee.postingStatus === 'POSTED' && fee.recognitionPolicy === 'AT_SETTLEMENT'
                                                      ? 'Actual'
                                                      : fee.actualAmount === null
                                                        ? 'Estimated'
                                                        : 'Confirmed'}{' '}
                                                ·{' '}
                                                {fee.recognitionPolicy ===
                                                'AT_SETTLEMENT'
                                                    ? 'At settlement'
                                                    : 'At confirmation'}{' '}
                                                ·{' '}
                                                {fee.postingStatus.replaceAll(
                                                    '_',
                                                    ' ',
                                                )}
                                                {journalId
                                                    ? ` · Journal ${fee.journalDocumentNumber ?? 'posted'}`
                                                    : fee.accountingEventId
                                                      ? ` · Event ${fee.accountingEventId}`
                                                      : ''}
                                                {fee.reversalJournalEntryId
                                                    ? ` · Reversal ${fee.reversalJournalDocumentNumber ?? 'posted'}`
                                                    : ''}
                                            </span>
                                        </div>
                                        {canReverse && (
                                            <Button
                                                size="sm"
                                                variant="plain"
                                                className="mt-1"
                                                onClick={() => {
                                                    setReversalSnapshotId(
                                                        fee.snapshotId,
                                                    )
                                                    setReversalReason('')
                                                    setReversalError(null)
                                                }}
                                            >
                                                Reverse fee journal
                                            </Button>
                                        )}
                                        {reversalSnapshotId ===
                                            fee.snapshotId && (
                                            <div className="mt-2 space-y-2">
                                                <p className="text-[11px] text-gray-500">
                                                    This reverses all fee
                                                    snapshots on the
                                                    confirmation journal and
                                                    restores any marketplace AR
                                                    deduction.
                                                </p>
                                                <Input
                                                    aria-label="Fee reversal reason"
                                                    placeholder="Reversal reason"
                                                    value={reversalReason}
                                                    onChange={(event) =>
                                                        setReversalReason(
                                                            event.target.value,
                                                        )
                                                    }
                                                />
                                                {reversalError && (
                                                    <p className="text-xs text-red-600">
                                                        {reversalError}
                                                    </p>
                                                )}
                                                <div className="flex gap-2">
                                                    <Button
                                                        size="sm"
                                                        variant="solid"
                                                        loading={reversalSaving}
                                                        disabled={
                                                            reversalSaving
                                                        }
                                                        onClick={() =>
                                                            void reverseFeePosting()
                                                        }
                                                    >
                                                        Confirm reversal
                                                    </Button>
                                                    <Button
                                                        size="sm"
                                                        variant="plain"
                                                        disabled={
                                                            reversalSaving
                                                        }
                                                        onClick={() =>
                                                            setReversalSnapshotId(
                                                                '',
                                                            )
                                                        }
                                                    >
                                                        Cancel
                                                    </Button>
                                                </div>
                                            </div>
                                        )}
                                    </div>
                                )
                            })
                        })()}
                    </div>
                </div>
            ) : null}
            {snapshot?.settlementRecords?.length ? (
                <div className="rounded-lg border border-gray-200 bg-white px-3 py-2 dark:border-gray-700 dark:bg-gray-900/40">
                    <p className="text-xs font-semibold heading-text">
                        Marketplace payout history
                    </p>
                    <div className="mt-2 space-y-3">
                        {snapshot.settlementRecords.map((settlement) => (
                            <div
                                key={settlement.id}
                                className="border-t border-gray-100 pt-2 first:border-0 first:pt-0 dark:border-gray-700"
                            >
                                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                                    <span>
                                        Settlement date {settlement.settlementDate} ·{' '}
                                        {settlement.externalStatementId ??
                                            settlement.referenceNumber}{' '}
                                        · {settlement.status}
                                    </span>
                                    <span className="text-gray-500">
                                        Bank {settlement.bankAccountCode} ·
                                        payout {settlement.netPayout} ·
                                        fees/taxes {settlement.deductionTotal}
                                    </span>
                                </div>
                                {settlement.evidenceReference && (
                                    <p className="mt-1 text-[11px] text-gray-500">
                                        Evidence: {settlement.evidenceReference}
                                    </p>
                                )}
                                {settlement.deductions.length > 0 && (
                                    <div className="mt-1 space-y-0.5 text-[11px] text-gray-500">
                                        {settlement.deductions.map(
                                            (deduction, index) => (
                                                <p
                                                    key={`${settlement.id}-${index}`}
                                                >
                                                    {deduction.description ??
                                                        deduction.classification}
                                                    : {deduction.amount}{deduction.glAccountCode ? ` · G/L ${deduction.glAccountCode}` : ''}
                                                </p>
                                            ),
                                        )}
                                    </div>
                                )}
                                {settlement.journalEntryId && (
                                    <p className="mt-1 text-[11px] text-gray-500">
                                        Journal {settlement.journalDocumentNumber ?? 'posted'}
                                    </p>
                                )}
                                <p className="mt-1 text-[11px] text-gray-500">
                                    Bank reconciliation · {settlement.bankReconciliationStatus === 'RECONCILED'
                                        ? `Matched${settlement.bankStatementReference ? ` to ${settlement.bankStatementReference}` : ''}${settlement.bankStatementDate ? ` on ${settlement.bankStatementDate}` : ''}`
                                        : 'Pending statement match'}
                                </p>
                                {canReconcileBank && settlement.status === 'POSTED' && settlement.bankReconciliationStatus !== 'RECONCILED' ? (
                                    <div className="mt-2 space-y-2">
                                        {bankReconSettlementId === settlement.id ? (
                                            <>
                                                <Select
                                                    aria-label="Matching bank deposit statement line"
                                                    placeholder={bankReconLoading ? 'Loading bank credits…' : 'Select matching bank credit'}
                                                    options={bankStatementLines.map((line) => ({
                                                        value: line.id,
                                                        label: `${line.statementDate.slice(0, 10)} · ${line.reference ?? line.externalId} · ${line.amount}`,
                                                    }))}
                                                    value={bankStatementLines
                                                        .map((line) => ({ value: line.id, label: `${line.statementDate.slice(0, 10)} · ${line.reference ?? line.externalId} · ${line.amount}` }))
                                                        .find((option) => option.value === bankStatementLineId) ?? null}
                                                    onChange={(option) => setBankStatementLineId((option as { value?: string } | null)?.value ?? '')}
                                                />
                                                {!bankReconLoading && bankStatementLines.length === 0 ? <p className="text-[11px] text-gray-500">No unmatched bank credit matches this account and payout amount. Import the statement line in FICO Treasury, then try again.</p> : null}
                                                {bankReconError ? <p role="alert" className="text-xs text-red-600">{bankReconError}</p> : null}
                                                <div className="flex gap-2">
                                                    <Button size="sm" variant="solid" loading={bankReconSaving} disabled={!bankStatementLineId || bankReconLoading || bankReconSaving} onClick={() => void reconcileMarketplacePayout()}>Match deposit</Button>
                                                    <Button size="sm" variant="plain" disabled={bankReconSaving} onClick={() => { setBankReconSettlementId(''); setBankReconError(null) }}>Cancel</Button>
                                                </div>
                                            </>
                                        ) : (
                                            <Button size="sm" variant="plain" loading={bankReconLoading} onClick={() => void findBankStatementLines(settlement.id, settlement.bankAccountCode, settlement.netPayout)}>Reconcile bank deposit</Button>
                                        )}
                                    </div>
                                ) : null}
                                {snapshot.settlementJournalReview?.filter((item) => item.settlementId === settlement.id).map((item) => (
                                    <div key={item.settlementId} className="mt-2 rounded border border-amber-300 bg-amber-50 px-2 py-1.5 text-[11px] text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
                                        <p className="font-semibold">Reconciliation review · {item.journalDocumentNumber ?? 'journal'}</p>
                                        <p>{item.finding}</p>
                                        <p>Potential offset movements: bank debit {item.excessBankDebit}, bank credit {item.bankOffsetCredit}, settlement-recognized fees {item.directFeeAmount}.</p>
                                    </div>
                                ))}
                                {settlement.postingDate && (
                                    <p className="mt-1 text-[11px] text-gray-500">
                                        Posting date {settlement.postingDate}
                                        {settlement.postedAt ? ` · Posted ${new Date(settlement.postedAt).toLocaleString()}` : ''}
                                    </p>
                                )}
                                {settlement.reversalJournalEntryId && (
                                    <p className="mt-1 text-[11px] text-gray-500">
                                        Reversal journal {settlement.reversalJournalDocumentNumber ?? 'posted'}
                                    </p>
                                )}
                                {canReversePayout && ['POSTED', 'DRAFT'].includes(settlement.status) && settlement.journalEntryId && snapshot.settlementJournalReview?.some((item) => item.settlementId === settlement.id) && (
                                    <div className="mt-2">
                                        {settlementReversalId === settlement.id ? (
                                            <div className="space-y-2">
                                                <p className="text-[11px] text-amber-700 dark:text-amber-300">
                                                    This uses FICO to reverse the linked marketplace receipt and restore AR before completing the sales reversal.
                                                </p>
                                                <Input aria-label="Settlement reversal reason" placeholder="Reason for correction" value={settlementReversalReason} onChange={(event) => setSettlementReversalReason(event.target.value)} />
                                                {settlementReversalError && <p className="text-xs text-red-600">{settlementReversalError}</p>}
                                                <div className="flex gap-2">
                                                    <Button size="sm" variant="solid" loading={settlementReversalSaving} disabled={settlementReversalSaving} onClick={() => void reverseSettlementPosting()}>Reverse payout</Button>
                                                    <Button size="sm" variant="plain" disabled={settlementReversalSaving} onClick={() => { setSettlementReversalId(''); setSettlementReversalError(null) }}>Cancel</Button>
                                                </div>
                                            </div>
                                        ) : (
                                            <Button size="sm" variant="plain" onClick={() => { setSettlementReversalId(settlement.id); setSettlementReversalReason(''); setSettlementReversalError(null) }}>{settlement.status === 'DRAFT' ? 'Reconcile posted payout' : 'Reverse for correction'}</Button>
                                        )}
                                    </div>
                                )}
                            </div>
                        ))}
                    </div>
                </div>
            ) : null}
            {canConfirmPayout && receivable &&
            snapshot?.settlementStatus !== 'SETTLED' &&
            ['SHIPPED', 'DELIVERED', 'COMPLETED', 'APPROVED'].includes(
                status,
            ) ? (
                <Button
                    size="sm"
                    variant="solid"
                    onClick={() => void openSettlement()}
                >
                    Confirm marketplace payout
                </Button>
            ) : null}
            <Dialog
                isOpen={settlementOpen}
                width={500}
                closable={!settlementSaving}
                onRequestClose={() =>
                    !settlementSaving && setSettlementOpen(false)
                }
                contentClassName="p-0"
            >
                {receivable ? (
                    <div className="max-h-[calc(100dvh-3rem)] overflow-y-auto p-5">
                        <div className="mb-4 border-b border-gray-200 pb-3 dark:border-gray-700">
                            <h3 className="text-base font-semibold heading-text">
                                {adjustingPayout
                                    ? 'Adjust marketplace payout'
                                    : 'Confirm marketplace payout'}
                            </h3>
                            <p className="mt-1 text-sm text-gray-500">
                                {receivable.platformName ??
                                    receivable.platformCode ??
                                    'Marketplace'}{' '}
                                · {snapshot?.transactionNumber}
                                {receivable.externalOrderRef
                                    ? ` · ${receivable.externalOrderRef}`
                                    : ''}
                            </p>
                        </div>
                        {!adjustingPayout ? (
                            <div className="space-y-3">
                                <p className="text-sm text-gray-700 dark:text-gray-200">
                                    Has the expected payout been received, and
                                    do the listed marketplace deductions match
                                    the settlement statement?
                                </p>
                                <div className="divide-y divide-gray-100 rounded-md border border-gray-200 px-3 dark:divide-gray-700 dark:border-gray-700">
                                    <div className="flex justify-between py-2 text-sm">
                                        <span className="text-gray-500">
                                            Gross receivable
                                        </span>
                                        <strong>
                                            ₱
                                            {currentReceivable.toLocaleString(
                                                'en-PH',
                                                { minimumFractionDigits: 2 },
                                            )}
                                        </strong>
                                    </div>
                                    <div className="flex justify-between py-2 text-sm">
                                        <span className="text-gray-500">
                                            Marketplace deductions
                                        </span>
                                        <strong>
                                            − ₱
                                            {expectedFeeTotal.toLocaleString(
                                                'en-PH',
                                                { minimumFractionDigits: 2 },
                                            )}
                                        </strong>
                                    </div>
                                    <div className="flex justify-between py-2 text-sm">
                                        <span className="font-medium">
                                            Expected net payout
                                        </span>
                                        <strong>
                                            ₱
                                            {expectedNetPayout.toLocaleString(
                                                'en-PH',
                                                { minimumFractionDigits: 2 },
                                            )}
                                        </strong>
                                    </div>
                                    <div className="flex justify-between py-2 text-sm">
                                        <span className="text-gray-500">
                                            Receiving account
                                        </span>
                                        <strong className="text-right">
                                            {selectedTreasuryAccount
                                                ? `${selectedTreasuryAccount.accountCode} · ${selectedTreasuryAccount.accountName}`
                                                : 'Select a company bank'}
                                        </strong>
                                    </div>
                                    <div className="flex justify-between py-2 text-sm">
                                        <span className="text-gray-500">
                                            Settlement date
                                        </span>
                                        <strong>
                                            {new Date(
                                                `${settlementDate}T12:00:00`,
                                            ).toLocaleDateString('en-PH', {
                                                year: 'numeric',
                                                month: 'long',
                                                day: 'numeric',
                                            })}
                                        </strong>
                                    </div>
                                </div>
                                {!selectedTreasuryAccount ? (
                                    <>
                                        {treasuryAccounts.length ? (
                                            <Select
                                                aria-label="Receiving company bank account"
                                                placeholder="Select receiving company bank account"
                                                options={treasuryAccounts.map(
                                                    (account) => ({
                                                        value: account.id,
                                                        label: `${account.accountCode} · ${account.accountName}`,
                                                    }),
                                                )}
                                                value={
                                                    treasuryAccounts
                                                        .map((account) => ({
                                                            value: account.id,
                                                            label: `${account.accountCode} · ${account.accountName}`,
                                                        }))
                                                        .find(
                                                            (option) =>
                                                                option.value ===
                                                                treasuryAccountId,
                                                        ) ?? null
                                                }
                                                onChange={(option) =>
                                                    setTreasuryAccountId(
                                                        (
                                                            option as {
                                                                value: string
                                                            } | null
                                                        )?.value ?? '',
                                                    )
                                                }
                                            />
                                        ) : (
                                            <p className="text-sm text-amber-700 dark:text-amber-300">
                                                {ineligibleBankAccounts.length ? (
                                                    <>
                                                        These active bank
                                                        accounts link to G/L
                                                        accounts that cannot
                                                        receive marketplace
                                                        payouts:
                                                        <ul className="my-2 list-inside list-disc">
                                                            {ineligibleBankAccounts.map(
                                                                (account) => (
                                                                    <li
                                                                        key={
                                                                            account.id
                                                                        }
                                                                    >
                                                                        {
                                                                            account.accountCode
                                                                        }{' '}
                                                                        → G/L{' '}
                                                                        {
                                                                            account
                                                                                .glAccount
                                                                                .accountCode
                                                                        }{' '}
                                                                        {
                                                                            account
                                                                                .glAccount
                                                                                .accountName
                                                                        }{' '}
                                                                        (
                                                                        {
                                                                            account
                                                                                .glAccount
                                                                                .accountType
                                                                        }
                                                                        )
                                                                    </li>
                                                                ),
                                                            )}
                                                        </ul>
                                                        Edit a bank account in
                                                        FICO Treasury and link
                                                        it to an active,
                                                        automatically postable
                                                        asset G/L account.
                                                    </>
                                                ) : (
                                                    <>
                                                        No active bank treasury
                                                        account is configured.
                                                        Create one linked to an
                                                        active, automatically
                                                        postable asset G/L
                                                        account in{' '}
                                                    </>
                                                )}{' '}
                                                <Link
                                                    className="underline"
                                                    href="/modules/fico/treasury"
                                                >
                                                    FICO Treasury
                                                </Link>
                                                .
                                            </p>
                                        )}
                                        {shopId && treasuryAccounts.length ? (
                                            <label className="flex items-center gap-2 text-xs text-gray-600">
                                                <input
                                                    type="checkbox"
                                                    checked={saveBankAsDefault}
                                                    onChange={(event) =>
                                                        setSaveBankAsDefault(
                                                            event.target
                                                                .checked,
                                                        )
                                                    }
                                                />
                                                Save this bank as the connected
                                                shop default
                                            </label>
                                        ) : null}
                                    </>
                                ) : null}
                                <p className="text-xs text-gray-500">
                                    Confirming posts the FICO settlement
                                    journal, recognizes actual deductions, and
                                    applies the payout against marketplace AR.
                                </p>
                                {settlementError ? (
                                    <p
                                        role="alert"
                                        className="text-sm text-red-600"
                                    >
                                        {settlementError}
                                    </p>
                                ) : null}
                                <div className="flex flex-wrap justify-end gap-2 pt-1">
                                    <Button
                                        size="sm"
                                        variant="plain"
                                        disabled={settlementSaving}
                                        onClick={() => setSettlementOpen(false)}
                                    >
                                        No
                                    </Button>
                                    <Button
                                        size="sm"
                                        variant="plain"
                                        disabled={settlementSaving}
                                        onClick={() => {
                                            setAdjustingPayout(true)
                                            setSettlementError(null)
                                        }}
                                    >
                                        Adjust Payout
                                    </Button>
                                    <Button
                                        size="sm"
                                        variant="solid"
                                        loading={settlementSaving}
                                        disabled={
                                            settlementSaving ||
                                            !treasuryAccountId
                                        }
                                        onClick={() =>
                                            void submitSettlement(true)
                                        }
                                    >
                                        Yes — Confirm Payout
                                    </Button>
                                </div>
                            </div>
                        ) : (
                            <div className="space-y-3">
                                <div className="grid grid-cols-2 gap-3 rounded-md bg-gray-50 p-3 text-sm dark:bg-gray-900/40">
                                    <div>
                                        <p className="text-xs text-gray-500">
                                            Gross receivable
                                        </p>
                                        <strong>
                                            ₱
                                            {currentReceivable.toLocaleString(
                                                'en-PH',
                                                { minimumFractionDigits: 2 },
                                            )}
                                        </strong>
                                    </div>
                                    <div>
                                        <p className="text-xs text-gray-500">
                                            Estimated deductions
                                        </p>
                                        <strong>
                                            ₱
                                            {expectedFeeTotal.toLocaleString(
                                                'en-PH',
                                                { minimumFractionDigits: 2 },
                                            )}
                                        </strong>
                                    </div>
                                </div>
                                <Input
                                    aria-label="Actual bank payout"
                                    type="number"
                                    min="0"
                                    step="0.01"
                                    placeholder="Actual payout received"
                                    value={actualPayout}
                                    onChange={(event) =>
                                        setActualPayout(event.target.value)
                                    }
                                />
                                {deductibleFees.map((fee) => (
                                    <div
                                        key={fee.id}
                                        className="grid grid-cols-[minmax(0,1fr)_140px] items-center gap-2 text-sm"
                                    >
                                        <span>
                                            {fee.name}
                                            <small className="block text-xs text-gray-500">
                                                Estimate ₱
                                                {(
                                                    Number(
                                                        fee.estimatedAmount ||
                                                            0,
                                                    ) * feeAllocationRatio
                                                ).toLocaleString('en-PH', {
                                                    minimumFractionDigits: 2,
                                                })}
                                            </small>
                                        </span>
                                        <Input
                                            aria-label={`Actual deduction for ${fee.name}`}
                                            type="number"
                                            min="0"
                                            step="0.01"
                                            placeholder="Actual amount"
                                            value={
                                                actualDeductionAmounts[
                                                    fee.id
                                                ] ?? ''
                                            }
                                            onChange={(event) =>
                                                setActualDeductionAmounts(
                                                    (current) => ({
                                                        ...current,
                                                        [fee.id]:
                                                            event.target.value,
                                                    }),
                                                )
                                            }
                                        />
                                    </div>
                                ))}
                                <Select
                                    aria-label="Receiving company bank account"
                                    placeholder="Select receiving company bank account"
                                    options={treasuryAccounts.map(
                                        (account) => ({
                                            value: account.id,
                                            label: `${account.accountCode} · ${account.accountName}`,
                                        }),
                                    )}
                                    value={
                                        treasuryAccounts
                                            .map((account) => ({
                                                value: account.id,
                                                label: `${account.accountCode} · ${account.accountName}`,
                                            }))
                                            .find(
                                                (option) =>
                                                    option.value ===
                                                    treasuryAccountId,
                                            ) ?? null
                                    }
                                    onChange={(option) =>
                                        setTreasuryAccountId(
                                            (option as { value: string } | null)
                                                ?.value ?? '',
                                        )
                                    }
                                />
                                <div className="grid grid-cols-2 gap-3">
                                    <Input
                                        aria-label="Settlement date"
                                        type="date"
                                        value={settlementDate}
                                        onChange={(event) =>
                                            setSettlementDate(
                                                event.target.value,
                                            )
                                        }
                                    />
                                    <Input
                                        aria-label="Marketplace payout reference"
                                        placeholder="Payout reference (optional)"
                                        value={settlementReference}
                                        onChange={(event) =>
                                            setSettlementReference(
                                                event.target.value,
                                            )
                                        }
                                    />
                                </div>
                                <Input
                                    aria-label="Optional marketplace settlement statement"
                                    type="file"
                                    accept=".pdf,.png,.jpg,.jpeg,.webp"
                                    onChange={(event) =>
                                        setSettlementAttachment(
                                            (
                                                event.currentTarget as HTMLInputElement
                                            ).files?.[0] ?? null,
                                        )
                                    }
                                />
                                {shopId ? (
                                    <label className="flex items-center gap-2 text-xs text-gray-600">
                                        <input
                                            type="checkbox"
                                            checked={saveBankAsDefault}
                                            onChange={(event) =>
                                                setSaveBankAsDefault(
                                                    event.target.checked,
                                                )
                                            }
                                        />
                                        Save this bank as the connected shop
                                        default
                                    </label>
                                ) : null}
                                <div className="rounded-md border border-gray-200 px-3 py-2 text-sm dark:border-gray-700">
                                    <div className="flex justify-between">
                                        <span className="text-gray-500">
                                            Actual deductions
                                        </span>
                                        <strong>
                                            ₱
                                            {actualFeeTotal.toLocaleString(
                                                'en-PH',
                                                { minimumFractionDigits: 2 },
                                            )}
                                        </strong>
                                    </div>
                                    <div className="flex justify-between">
                                        <span className="text-gray-500">
                                            Gross allocation
                                        </span>
                                        <strong>
                                            ₱
                                            {adjustedGrossAllocation.toLocaleString(
                                                'en-PH',
                                                { minimumFractionDigits: 2 },
                                            )}
                                        </strong>
                                    </div>
                                    <div className="flex justify-between">
                                        <span className="text-gray-500">
                                            Remaining receivable
                                        </span>
                                        <strong>
                                            ₱
                                            {remainingReceivable.toLocaleString(
                                                'en-PH',
                                                { minimumFractionDigits: 2 },
                                            )}
                                        </strong>
                                    </div>
                                    <div className="flex justify-between">
                                        <span className="text-gray-500">
                                            Payout vs expected
                                        </span>
                                        <strong>
                                            ₱
                                            {(
                                                actualPayoutAmount -
                                                Math.max(
                                                    0,
                                                    adjustedGrossAllocation -
                                                        expectedFeeTotal,
                                                )
                                            ).toLocaleString('en-PH', {
                                                minimumFractionDigits: 2,
                                            })}
                                        </strong>
                                    </div>
                                </div>
                                {settlementError ? (
                                    <p
                                        role="alert"
                                        className="text-sm text-red-600"
                                    >
                                        {settlementError}
                                    </p>
                                ) : null}
                                <div className="flex justify-end gap-2 pt-1">
                                    <Button
                                        size="sm"
                                        variant="plain"
                                        disabled={settlementSaving}
                                        onClick={() => {
                                            setAdjustingPayout(false)
                                            setSettlementError(null)
                                        }}
                                    >
                                        Back
                                    </Button>
                                    <Button
                                        size="sm"
                                        variant="solid"
                                        loading={settlementSaving}
                                        disabled={
                                            settlementSaving ||
                                            !treasuryAccountId ||
                                            !actualPayout.trim()
                                        }
                                        onClick={() =>
                                            void submitSettlement(false)
                                        }
                                    >
                                        Confirm adjusted payout
                                    </Button>
                                </div>
                            </div>
                        )}
                    </div>
                ) : null}
            </Dialog>{' '}
            {error && !snapshot && !loading ? (
                <Button size="sm" onClick={() => void reloadSnapshot()}>
                    Refresh accounting
                </Button>
            ) : null}
            <AutomaticJournalSection
                loading={loading}
                error={error}
                companyId={companyId}
                journals={snapshot?.journals ?? []}
                accountingEvents={snapshot?.accountingEvents ?? []}
                performerLabel="Recorded by"
                performerName={snapshot?.recordedByName ?? null}
                performerEmployeeCode={snapshot?.recordedByEmployeeCode ?? null}
                secondaryPerformer={
                    ['SHIPPED', 'DELIVERED', 'COMPLETED', 'APPROVED'].includes(
                        status,
                    ) || snapshot?.approvedByName
                        ? {
                              label: 'Fulfilled / Approved by',
                              name: snapshot?.approvedByName ?? null,
                              employeeCode:
                                  snapshot?.approvedByEmployeeCode ?? null,
                          }
                        : undefined
                }
                onRetryPosting={() => void retryPosting()}
                retrying={retrying}
                showPostingErrors
                emptyHint={
                    status === 'APPROVED'
                        ? 'No GL journal lines linked yet. Inventory-related entries appear after goods issue posting to FICO.'
                        : 'Journal entries are created after the sale is approved and stock / accounting bridges run.'
                }
            />
        </div>
    )
}
