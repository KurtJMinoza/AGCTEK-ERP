'use client'

import { useEffect, useState } from 'react'
import Button from '@/components/ui/Button'
import { AccountingStatusBadge } from '@/components/shared/StatusBadge'
import Input from '@/components/ui/Input'
import Select from '@/components/ui/Select'
import {
    treasuryService,
    type TreasuryAccount,
} from '@/modules/fico/services/treasuryService'
import {
    fetchExtPlatformAccounting,
    recordExtPlatformSettlement,
    retryExtPlatformAccounting,
    reverseExtPlatformFeeAccounting,
    type ExtPlatformAccountingSnapshot,
} from '../services/extPlatformFinanceService'
import AutomaticJournalSection from './AutomaticJournalSection'
import type { ExternalPlatformFeeSnapshot } from '../types/extPlatform'

const readSettlementAttachment = (file: File) => new Promise<{ fileName: string; contentBase64: string; documentType: string; mimeType: string }>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
        const data = String(reader.result ?? '')
        resolve({ fileName: file.name, contentBase64: data.slice(data.indexOf(',') + 1), documentType: 'OTHER', mimeType: file.type || 'application/octet-stream' })
    }
    reader.onerror = () => reject(new Error('Unable to read settlement attachment.'))
    reader.readAsDataURL(file)
})

type Props = {
    transactionId: string
    companyId: string
    status: string
    feeSnapshots: ExternalPlatformFeeSnapshot[]
    grossAmount: string
}

export default function ExtPlatformAccountingPanel({
    transactionId,
    companyId,
    status,
    feeSnapshots,
    grossAmount,
}: Props) {
    const [loading, setLoading] = useState(true)
    const [snapshot, setSnapshot] =
        useState<ExtPlatformAccountingSnapshot | null>(null)
    const [error, setError] = useState<string | null>(null)
    const [retrying, setRetrying] = useState(false)
    const [settlementOpen, setSettlementOpen] = useState(false)
    const [settlementSaving, setSettlementSaving] = useState(false)
    const [treasuryAccounts, setTreasuryAccounts] = useState<TreasuryAccount[]>(
        [],
    )
    const [treasuryAccountId, setTreasuryAccountId] = useState('')
    const [settlementDate, setSettlementDate] = useState('')
    const [postingDate, setPostingDate] = useState('')
    const [settlementReference, setSettlementReference] = useState('')
    const [settlementAmount, setSettlementAmount] = useState('')
    const [actualPayout, setActualPayout] = useState('')
    const [actualDeductionAmounts, setActualDeductionAmounts] = useState<Record<string, string>>({})
    const [settlementEvidenceReference, setSettlementEvidenceReference] = useState('')
    const [settlementRemarks, setSettlementRemarks] = useState('')
    const [settlementAttachment, setSettlementAttachment] = useState<File | null>(null)
    const [settlementError, setSettlementError] = useState<string | null>(null)
    const [reversalSnapshotId, setReversalSnapshotId] = useState('')
    const [reversalReason, setReversalReason] = useState('')
    const [reversalSaving, setReversalSaving] = useState(false)
    const [reversalError, setReversalError] = useState<string | null>(null)

    useEffect(() => {
        let active = true
        void Promise.resolve().then(() => {
            if (!active) return
            setLoading(true)
            setError(null)
            return fetchExtPlatformAccounting(transactionId, companyId)
                .then((data) => {
                    if (active) setSnapshot(data)
                })
                .catch((err: unknown) => {
                    if (active) {
                        setSnapshot(null)
                        setError(
                            err instanceof Error
                                ? err.message
                                : 'Unable to load automatic journal entries.',
                        )
                    }
                })
                .finally(() => {
                    if (active) setLoading(false)
                })
        })
        return () => {
            active = false
        }
    }, [transactionId, companyId])

    const receivable = snapshot?.receivable
    const deductibleFees = feeSnapshots.filter((fee) => fee.settlementDeductible !== false)
    const actualFeeTotal = deductibleFees.reduce((sum, fee) => sum + (Number(actualDeductionAmounts[fee.id]) || 0), 0)
    const settlementGrossAmount = Number(settlementAmount || grossAmount)
    const feeAllocationRatio = Number(grossAmount) > 0 ? settlementGrossAmount / Number(grossAmount) : 0
    const expectedFeeTotal = deductibleFees.reduce((sum, fee) => sum + Number(fee.estimatedAmount || 0) * feeAllocationRatio, 0)
    const expectedNetPayout = Math.max(0, settlementGrossAmount - expectedFeeTotal)
    const actualPayoutAmount = Number(actualPayout || 0)
    const settlementVariance = Number(settlementAmount || 0) - actualPayoutAmount - actualFeeTotal
    const remainingReceivable = Math.max(0, Number(receivable?.openAmount ?? receivable?.originalAmount ?? 0) - Number(settlementAmount || 0))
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
            setReversalError('Enter a reversal reason of at least 3 characters.')
            return
        }
        setReversalSaving(true)
        setReversalError(null)
        try {
            setSnapshot(await reverseExtPlatformFeeAccounting(
                transactionId,
                reversalSnapshotId,
                {
                    companyId,
                    reason: reversalReason.trim(),
                    postingDate: new Date().toISOString(),
                },
            ))
            setReversalSnapshotId('')
            setReversalReason('')
        } catch (err) {
            setReversalError(err instanceof Error ? err.message : 'Unable to reverse fee accounting.')
        } finally {
            setReversalSaving(false)
        }
    }

    const openSettlement = async () => {
        setSettlementError(null)
        try {
            const accounts = await treasuryService.listAccounts(companyId)
            const active = accounts.filter(
                (account) =>
                    account.accountKind === 'BANK' &&
                    account.status === 'ACTIVE' && !account.postingBlocked,
            )
            setTreasuryAccounts(active)
            setTreasuryAccountId(active.length === 1 ? active[0].id : '')
            const businessDate = new Date().toISOString().slice(0, 10)
            setSettlementDate(businessDate)
            setPostingDate(businessDate)
            setSettlementAmount(grossAmount)
            setSettlementReference('')
            setActualPayout('')
            setActualDeductionAmounts({})
            setSettlementEvidenceReference('')
            setSettlementRemarks('')
            setSettlementAttachment(null)
            setSettlementOpen(true)
        } catch (err) {
            setSettlementError(
                err instanceof Error
                    ? err.message
                    : 'Unable to load bank accounts.',
            )
        }
    }

    const submitSettlement = async () => {
        if (
            !treasuryAccountId ||
            !settlementDate ||
            !settlementReference.trim()
        ) {
            setSettlementError(
                'Select a bank account and enter the settlement date and payout reference.',
            )
            return
        }
        if (!settlementAmount.trim() || !actualPayout.trim()) {
            setSettlementError(
                'Enter the gross amount cleared and the actual bank payout received.',
            )
            return
        }
        const deductibleFees = feeSnapshots.filter((fee) => fee.settlementDeductible !== false)
        if (deductibleFees.some((fee) => !actualDeductionAmounts[fee.id]?.trim())) {
            setSettlementError('Enter the actual amount for each applied fee or tax deduction. Use 0.00 when it was not deducted.')
            return
        }
        const actualDeductions = deductibleFees.map((fee) => ({
            snapshotId: fee.id,
            classification: fee.classification,
            amount: Number(actualDeductionAmounts[fee.id]),
            description: fee.name,
        }))
        const actualDeductionTotal = actualDeductions.reduce((sum, deduction) => sum + deduction.amount, 0)
        setSettlementSaving(true)
        setSettlementError(null)
        try {
            const attachment = settlementAttachment
                ? await readSettlementAttachment(settlementAttachment)
                : undefined
            await recordExtPlatformSettlement(transactionId, {
                companyId,
                treasuryAccountId,
                settlementDate,
                postingDate,
                settlementAmount: Number(settlementAmount),
                actualPayout: Number(actualPayout),
                ...(actualDeductions.length
                    ? { actualPlatformFees: actualDeductionTotal, actualDeductions }
                    : {}),
                settlementReference: settlementReference.trim(),
                ...(settlementEvidenceReference.trim() ? { settlementEvidenceReference: settlementEvidenceReference.trim() } : {}),
                ...(settlementRemarks.trim() ? { remarks: settlementRemarks.trim() } : {}),
                ...(attachment ? { attachment } : {}),
            })
            setSnapshot(
                await fetchExtPlatformAccounting(transactionId, companyId),
            )
            setSettlementOpen(false)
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
                    <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-5">
                        {[
                            ['Overall accounting', snapshot.accountingStatus],
                            ['Revenue', snapshot.revenuePostingStatus],
                            ['Inventory', snapshot.inventoryPostingStatus],
                            ['Marketplace fees', snapshot.feePostingStatus],
                            ['Payout / settlement', snapshot.settlementPostingStatus],
                        ].map(([label, value]) => <div key={label} className="rounded border border-gray-100 px-2 py-1.5 dark:border-gray-700"><p className="text-gray-500">{label}</p><p className="mt-0.5 font-semibold">{label === 'Overall accounting' ? <AccountingStatusBadge status={value} /> : value.replaceAll('_', ' ')}</p></div>)}
                    </div>
                    <div className="mt-3 grid grid-cols-2 gap-x-3 gap-y-1.5 text-xs sm:grid-cols-4">
                        {[
                            ['Gross sales', snapshot.grossSales],
                            ['Discounts', snapshot.discounts],
                            ['Platform fees', snapshot.actualPlatformFees ?? snapshot.platformFees],
                            ['Expected settlement', snapshot.expectedSettlement],
                            ['Actual settlement', snapshot.actualSettlement ?? 'Pending'],
                            ['Open marketplace AR', snapshot.outstandingReceivable ?? '—'],
                            ['Cost of goods sold', snapshot.costOfGoodsSold],
                            ['Gross profit', snapshot.grossProfit],
                            [snapshot.profitAfterMarketplaceFeesIsEstimated ? 'Estimated profit after fees' : 'Profit after fees', snapshot.profitAfterMarketplaceFees],
                        ].map(([label, value]) => <div key={label} className="flex justify-between gap-2 border-b border-gray-100 py-1 dark:border-gray-700"><span className="text-gray-500">{label}</span><span className="font-medium tabular-nums">{typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value) ? `PHP ${Number(value).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : value}</span></div>)}
                    </div>
                    <p className="mt-2 text-[11px] text-gray-500">Buyer payment: {snapshot.paymentStatus === 'UNPAID' ? 'UNKNOWN' : snapshot.paymentStatus}. Marketplace payout is tracked separately.</p>
                </div>
            ) : null}
            {receivable ? (
                <div className="rounded-lg border border-gray-200 bg-white px-3 py-2 text-xs dark:border-gray-700 dark:bg-gray-900/40">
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
                        Original: {receivable.originalAmount ?? '—'} · settled:{' '}
                        {receivable.settledAmount ?? '0'} · due:{' '}
                        {receivable.dueDate ?? '—'} · Settlement:{' '}
                        {snapshot?.settlementStatus ?? 'PENDING'}
                        {snapshot?.actualPayout
                            ? ` · paid ${snapshot.actualPayout}`
                            : null}
                        {snapshot?.settlementEvidenceReference
                            ? ` · evidence ${snapshot.settlementEvidenceReference}`
                            : null}
                    </p>
                </div>
            ) : null}
            {snapshot?.feeAccounting?.length ? (
                <div className="rounded-lg border border-gray-200 bg-white px-3 py-2 dark:border-gray-700 dark:bg-gray-900/40">
                    <p className="text-xs font-semibold heading-text">Platform fee accounting</p>
                    <div className="mt-2 space-y-2">
                        {(() => {
                            const renderedJournals = new Set<string>()
                            return snapshot.feeAccounting.map((fee) => {
                                const journalId = fee.journalEntryId
                                const canReverse = Boolean(
                                    journalId &&
                                    fee.postingStatus === 'POSTED' &&
                                    fee.recognitionPolicy === 'AT_CONFIRMATION' &&
                                    snapshot.settlementStatus === 'PENDING' &&
                                    !renderedJournals.has(journalId),
                                )
                                if (journalId) renderedJournals.add(journalId)
                                return (
                                    <div key={fee.snapshotId} className="rounded border border-gray-100 px-2 py-1.5 dark:border-gray-700">
                                        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs">
                                            <span>{fee.name} · {fee.classification.replaceAll('_', ' ')} · {fee.actualAmount ?? fee.estimatedAmount}</span>
                                            <span className="text-gray-500">
                                                {fee.postingStatus === 'AWAITING_SETTLEMENT' ? 'Awaiting Settlement' : fee.actualAmount === null ? 'Estimated' : 'Confirmed'} · {fee.recognitionPolicy === 'AT_SETTLEMENT' ? 'At settlement' : 'At confirmation'} · {fee.postingStatus.replaceAll('_', ' ')}
                                                {journalId ? ` · Journal ${journalId}` : fee.accountingEventId ? ` · Event ${fee.accountingEventId}` : ''}
                                                {fee.reversalJournalEntryId ? ` · Reversal ${fee.reversalJournalEntryId}` : ''}
                                            </span>
                                        </div>
                                        {canReverse && (
                                            <Button size="sm" variant="plain" className="mt-1" onClick={() => {
                                                setReversalSnapshotId(fee.snapshotId)
                                                setReversalReason('')
                                                setReversalError(null)
                                            }}>
                                                Reverse fee journal
                                            </Button>
                                        )}
                                        {reversalSnapshotId === fee.snapshotId && (
                                            <div className="mt-2 space-y-2">
                                                <p className="text-[11px] text-gray-500">This reverses all fee snapshots on the confirmation journal and restores any marketplace AR deduction.</p>
                                                <Input aria-label="Fee reversal reason" placeholder="Reversal reason" value={reversalReason} onChange={(event) => setReversalReason(event.target.value)} />
                                                {reversalError && <p className="text-xs text-red-600">{reversalError}</p>}
                                                <div className="flex gap-2">
                                                    <Button size="sm" variant="solid" loading={reversalSaving} disabled={reversalSaving} onClick={() => void reverseFeePosting()}>Confirm reversal</Button>
                                                    <Button size="sm" variant="plain" disabled={reversalSaving} onClick={() => setReversalSnapshotId('')}>Cancel</Button>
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
                    <p className="text-xs font-semibold heading-text">Marketplace payout history</p>
                    <div className="mt-2 space-y-3">
                        {snapshot.settlementRecords.map((settlement) => (
                            <div key={settlement.id} className="border-t border-gray-100 pt-2 first:border-0 first:pt-0 dark:border-gray-700">
                                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                                    <span>{settlement.settlementDate} · {settlement.externalStatementId ?? settlement.referenceNumber} · {settlement.status}</span>
                                    <span className="text-gray-500">Bank {settlement.bankAccountCode} · payout {settlement.netPayout} · fees/taxes {settlement.deductionTotal}</span>
                                </div>
                                {settlement.evidenceReference && <p className="mt-1 text-[11px] text-gray-500">Evidence: {settlement.evidenceReference}</p>}
                                {settlement.deductions.length > 0 && <div className="mt-1 space-y-0.5 text-[11px] text-gray-500">{settlement.deductions.map((deduction, index) => <p key={`${settlement.id}-${index}`}>{deduction.description ?? deduction.classification}: {deduction.amount} · G/L {deduction.glAccountCode ?? deduction.glAccountId}</p>)}</div>}
                                {settlement.journalEntryId && <p className="mt-1 text-[11px] text-gray-500">Journal {settlement.journalEntryId}</p>}
                            </div>
                        ))}
                    </div>
                </div>
            ) : null}
            {receivable &&
            snapshot?.settlementStatus !== 'SETTLED' &&
            ['SHIPPED', 'DELIVERED', 'COMPLETED', 'APPROVED'].includes(
                status,
            ) ? (
                <div className="rounded-lg border border-gray-200 px-3 py-2 dark:border-gray-700">
                    {!settlementOpen ? (
                        <Button
                            size="sm"
                            variant="plain"
                            onClick={() => void openSettlement()}
                        >
                            Record marketplace payout
                        </Button>
                    ) : (
                        <div className="space-y-3">
                            <div>
                                <p className="text-sm font-semibold heading-text">Record marketplace payout</p>
                                <p className="text-xs text-gray-500">Confirm the official settlement statement. Only the actual received amount is posted to the selected company bank account.</p>
                            </div>
                            <div className="grid gap-2 rounded-md bg-gray-50 p-3 text-xs dark:bg-gray-900/40 sm:grid-cols-3">
                                <p>Company <strong>{receivable.companyName ?? companyId}</strong></p>
                                <p>Marketplace / shop <strong>{receivable.platformName ?? receivable.platformCode ?? 'External platform'}{receivable.shopName ? ` · ${receivable.shopName}` : ''}</strong></p>
                                <p>Order / invoice <strong>{receivable.externalOrderRef ?? '—'}{receivable.invoiceReference ? ` · ${receivable.invoiceReference}` : ''}</strong></p>
                                <p>Open receivable <strong>PHP {Number(receivable.openAmount ?? receivable.originalAmount ?? 0).toLocaleString('en-PH', { minimumFractionDigits: 2 })}</strong></p>
                            </div>
                            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                                <Input
                                    aria-label="Payout reference"
                                    placeholder="Marketplace payout reference"
                                    value={settlementReference}
                                    onChange={(event) =>
                                        setSettlementReference(
                                            event.target.value,
                                        )
                                    }
                                />
                                <Input
                                    aria-label="Settlement date"
                                    type="date"
                                    value={settlementDate}
                                    onChange={(event) =>
                                        setSettlementDate(event.target.value)
                                    }
                                />
                                <Input
                                    aria-label="Posting date"
                                    type="date"
                                    value={postingDate}
                                    onChange={(event) => setPostingDate(event.target.value)}
                                />
                                <Select
                                    aria-label="Bank account"
                                    placeholder="Select company bank account"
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
                                <Input
                                    aria-label="Gross settlement allocation"
                                    type="number"
                                    min="0.01"
                                    step="0.01"
                                    placeholder="Gross settlement allocation"
                                    value={settlementAmount}
                                    onChange={(event) =>
                                        setSettlementAmount(event.target.value)
                                    }
                                />
                                <Input
                                    aria-label="Actual payout received"
                                    type="number"
                                    min="0"
                                    step="0.01"
                                    placeholder="Actual bank payout"
                                    value={actualPayout}
                                    onChange={(event) =>
                                        setActualPayout(event.target.value)
                                    }
                                />
                                <Input
                                    aria-label="Settlement evidence reference"
                                    placeholder="Settlement evidence / statement reference (optional)"
                                    value={settlementEvidenceReference}
                                    onChange={(event) => setSettlementEvidenceReference(event.target.value)}
                                />
                                <Input
                                    aria-label="Settlement remarks"
                                    placeholder="Remarks (optional)"
                                    value={settlementRemarks}
                                    onChange={(event) => setSettlementRemarks(event.target.value)}
                                />
                                <Input
                                    aria-label="Supporting settlement attachment"
                                    type="file"
                                    accept=".pdf,.png,.jpg,.jpeg,.webp"
                                    onChange={(event) => setSettlementAttachment((event.currentTarget as HTMLInputElement).files?.[0] ?? null)}
                                />
                            </div>
                            {feeSnapshots.filter((fee) => fee.settlementDeductible !== false).length ? (
                                <div className="rounded-lg border border-gray-200 px-3 py-2 dark:border-gray-700">
                                    <p className="mb-2 text-xs font-semibold heading-text">Marketplace deductions</p>
                                    <div className="space-y-2">
                                        {feeSnapshots.filter((fee) => fee.settlementDeductible !== false).map((fee) => (
                                            <div key={fee.id} className="grid grid-cols-1 items-center gap-2 text-xs sm:grid-cols-[minmax(0,1fr)_160px]">
                                                <span>{fee.name} · {fee.classification.replaceAll('_', ' ')} <span className="text-gray-400">(estimate PHP {Number(fee.estimatedAmount).toLocaleString('en-PH', { minimumFractionDigits: 2 })})</span></span>
                                                <Input
                                                    aria-label={`Actual deduction for ${fee.name}`}
                                                    type="number"
                                                    min="0"
                                                    step="0.01"
                                                    placeholder="Actual amount"
                                                    value={actualDeductionAmounts[fee.id] ?? ''}
                                                    onChange={(event) => setActualDeductionAmounts((current) => ({ ...current, [fee.id]: event.target.value }))}
                                                />
                                            </div>
                                        ))}
                                    </div>
                                    <p className="mt-2 text-[11px] text-gray-500">Enter the actual deduction shown on the marketplace statement; use 0.00 if it was not deducted.</p>
                                </div>
                            ) : <p className="text-xs text-gray-500">No configured fee rules apply to this transaction. Enter the actual bank payout and the clearing amount.</p>}
                            <div className="grid gap-2 rounded-md border border-gray-200 p-3 text-xs dark:border-gray-700 sm:grid-cols-2 lg:grid-cols-5">
                                <p>Estimated fees <strong className="block">PHP {expectedFeeTotal.toLocaleString('en-PH', { minimumFractionDigits: 2 })}</strong></p>
                                <p>Confirmed actual fees <strong className="block">PHP {actualFeeTotal.toLocaleString('en-PH', { minimumFractionDigits: 2 })}</strong></p>
                                <p>Expected net payout <strong className="block">PHP {expectedNetPayout.toLocaleString('en-PH', { minimumFractionDigits: 2 })}</strong></p>
                                <p>Settlement variance <strong className={`block ${Math.abs(settlementVariance) > 0.01 ? 'text-amber-600' : 'text-emerald-600'}`}>PHP {settlementVariance.toLocaleString('en-PH', { minimumFractionDigits: 2 })}</strong></p>
                                <p>Remaining receivable <strong className="block">PHP {remainingReceivable.toLocaleString('en-PH', { minimumFractionDigits: 2 })}</strong></p>
                            </div>
                            {settlementError ? (
                                <p className="text-sm text-error">
                                    {settlementError}
                                </p>
                            ) : null}
                            <div className="flex justify-end gap-2">
                                <Button
                                    size="sm"
                                    variant="plain"
                                    onClick={() => setSettlementOpen(false)}
                                    disabled={settlementSaving}
                                >
                                    Cancel
                                </Button>
                                <Button
                                    size="sm"
                                    variant="solid"
                                    onClick={() => void submitSettlement()}
                                    loading={settlementSaving}
                                >
                                    Post payout
                                </Button>
                            </div>
                        </div>
                    )}
                </div>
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
