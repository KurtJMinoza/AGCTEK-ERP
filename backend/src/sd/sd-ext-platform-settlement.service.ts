import {
    BadRequestException,
    ConflictException,
    Injectable,
    NotFoundException,
} from '@nestjs/common'
import { Decimal } from '@prisma/client/runtime/library'
import { randomUUID } from 'crypto'
import type { AuthRequestUser } from '../auth/auth.decorator'
import { PrismaService } from '../prisma/prisma.service'
import { FicoAccountResolutionService } from '../fico/fico-account-resolution.service'
import { FicoAccountsReceivableService } from '../fico/fico-accounts-receivable.service'
import { FicoCompanyAccessService } from '../fico/fico-company-access.service'
import { FicoTreasuryAccountService } from '../fico/fico-treasury-account.service'
import type { RecordExtPlatformSettlementDto } from './dto/ext-platform-settlement.dto'
import type { ReverseFicoArDocumentDto } from '../fico/dto/fico-accounts-receivable.dto'
import { externalPlatformFeeDeterminationKey } from './external-platform-configuration.constants'

type Actor = AuthRequestUser | undefined

const MONEY_TOLERANCE = new Decimal('0.01')

function money(value: Decimal | number | string) {
    return new Decimal(value?.toString?.() ?? value)
}

function day(value: Date | string) {
    const date = typeof value === 'string' ? new Date(value) : new Date(value)
    if (Number.isNaN(date.getTime())) {
        throw new BadRequestException('A valid posting date is required.')
    }
    return new Date(
        Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
    )
}

function quantizeMoney(value: Decimal, precision: number): Decimal {
    return money(value).toDecimalPlaces(precision, Decimal.ROUND_HALF_UP)
}

function allocateProportionalAmounts(
    total: Decimal,
    weights: Array<{ key: string; weight: Decimal }>,
    precision: number,
): Map<string, Decimal> {
    const result = new Map<string, Decimal>()
    const weightSum = weights.reduce((sum, item) => sum.plus(item.weight), new Decimal(0))
    if (!total.gt(0) || !weightSum.gt(0)) return result
    let allocated = new Decimal(0)
    weights.forEach((item, index) => {
        const share =
            index === weights.length - 1
                ? quantizeMoney(total.minus(allocated), precision)
                : quantizeMoney(total.mul(item.weight).div(weightSum), precision)
        result.set(item.key, share)
        allocated = allocated.plus(share)
    })
    return result
}

type SettlementJournalLine = {
    glAccountId: string
    debit: Decimal
    credit: Decimal
    description: string
}

function balanceSettlementJournalLines(
    lines: SettlementJournalLine[],
    precision: number,
    receivableGlAccountId: string,
): SettlementJournalLine[] {
    const rounded = lines
        .map((line) => ({
            ...line,
            debit: quantizeMoney(line.debit, precision),
            credit: quantizeMoney(line.credit, precision),
        }))
        .filter((line) => line.debit.gt(0) || line.credit.gt(0))

    const sumSide = (side: 'debit' | 'credit') =>
        rounded.reduce((sum, line) => sum.plus(line[side]), new Decimal(0))

    let imbalance = sumSide('debit').minus(sumSide('credit'))
    if (imbalance.abs().lte(MONEY_TOLERANCE)) return rounded

    const creditLine =
        [...rounded]
            .reverse()
            .find((line) => line.glAccountId === receivableGlAccountId && line.credit.gt(0)) ??
        [...rounded].reverse().find((line) => line.credit.gt(0))
    if (!creditLine) {
        throw new BadRequestException(
            'Unable to balance marketplace settlement journal after applying company posting precision.',
        )
    }
    creditLine.credit = quantizeMoney(creditLine.credit.plus(imbalance), precision)
    imbalance = sumSide('debit').minus(sumSide('credit'))
    if (imbalance.abs().gt(MONEY_TOLERANCE)) {
        throw new BadRequestException(
            `Marketplace settlement journal is out of balance by ${imbalance.toString()} after posting rounding.`,
        )
    }
    return rounded
}

/**
 * Marketplace settlement (policy A): gross AR stays until payout; one journal
 * Dr Bank (net) · Dr marketplace fee · Cr AR (gross). Does not repost revenue/COGS.
 */
@Injectable()
export class SdExtPlatformSettlementService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly access: FicoCompanyAccessService,
        private readonly accountResolution: FicoAccountResolutionService,
        private readonly ar: FicoAccountsReceivableService,
        private readonly treasuryAccounts: FicoTreasuryAccountService,
    ) {}

    async listSettlementAccounts(transactionId: string, companyId: string, user: Actor) {
        const transaction = await this.prisma.sdExtPlatformTransaction.findUnique({
            where: { id: transactionId },
            select: { companyId: true },
        })
        if (!transaction) throw new NotFoundException('Transaction not found.')
        if (transaction.companyId !== companyId) {
            throw new BadRequestException('Company mismatch.')
        }
        await this.access.assertAccess(user, transaction.companyId)
        return this.treasuryAccounts.listMarketplaceSettlementAccounts(
            transaction.companyId,
            user,
        )
    }

    async recordSettlement(
        transactionId: string,
        dto: RecordExtPlatformSettlementDto,
        user: Actor,
    ) {
        if (
            !dto.settlementDate ||
            !Number.isFinite(Number(dto.settlementAmount)) ||
            !Number.isFinite(Number(dto.actualPayout))
        ) {
            throw new BadRequestException(
                'Enter the actual settlement date, gross amount cleared, and bank payout received.',
            )
        }
        const tx = await this.prisma.sdExtPlatformTransaction.findUnique({
            where: { id: transactionId },
            include: {
                salesSource: { select: { code: true, name: true } },
                shop: { select: { defaultSettlementTreasuryAccountId: true } },
                ficoArDocument: { include: { openItem: true } },
                feeSnapshots: { orderBy: { createdAt: 'asc' } },
            },
        })
        if (!tx) throw new NotFoundException('Transaction not found.')
        await this.access.assertAccess(user, tx.companyId)
        if (dto.companyId && dto.companyId !== tx.companyId) {
            throw new BadRequestException('Company mismatch.')
        }
        const externalReference = dto.settlementReference?.trim() || null
        const treasuryAccountId = dto.treasuryAccountId?.trim() || tx.shop?.defaultSettlementTreasuryAccountId || ''
        if (!treasuryAccountId) {
            throw new BadRequestException('Select a receiving bank account or configure a default bank account for this connected shop.')
        }
        let idempotencyKey = dto.idempotencyKey?.trim() ||
            `ext-platform-settlement:${tx.id}:${externalReference || `${dto.settlementDate}:${dto.settlementAmount}:${dto.actualPayout}`}`
        let settlementFingerprint = `${tx.id}:${idempotencyKey}`
        let priorSettlement = await this.prisma.sdMarketplaceSettlement.findUnique({
            where: { importFingerprint: settlementFingerprint },
            select: { id: true, status: true, journalEntryId: true, reversalJournalEntryId: true, arPaymentId: true, grossReceivableAmount: true, deductionTotal: true, netPayout: true, treasuryAccountId: true, settlementDate: true, referenceNumber: true },
        })
        const repostingReversedSettlement = priorSettlement?.status === 'REVERSED'
        if (repostingReversedSettlement && priorSettlement) {
            idempotencyKey = `${idempotencyKey}:repost:${priorSettlement.reversalJournalEntryId ?? priorSettlement.id}`
            settlementFingerprint = `${tx.id}:${idempotencyKey}`
            priorSettlement = await this.prisma.sdMarketplaceSettlement.findUnique({
                where: { importFingerprint: settlementFingerprint },
                select: { id: true, status: true, journalEntryId: true, reversalJournalEntryId: true, arPaymentId: true, grossReceivableAmount: true, deductionTotal: true, netPayout: true, treasuryAccountId: true, settlementDate: true, referenceNumber: true },
            })
        }
        if (!['SHIPPED', 'DELIVERED', 'COMPLETED', 'APPROVED'].includes(tx.status)) {
            throw new BadRequestException(
                'Only shipped, delivered, or completed marketplace sales can be settled.',
            )
        }
        if (tx.settlementStatus === 'SETTLED' && !priorSettlement) {
            throw new ConflictException('This transaction is already settled.')
        }
        if (!tx.ficoArDocument?.openItem) {
            throw new BadRequestException(
                'No marketplace receivable open item — post revenue / AR first.',
            )
        }
        const feeSnapshots = tx.feeSnapshots ?? []
        const settlementFeeSnapshots = feeSnapshots.filter((snapshot) => snapshot.settlementDeductible)
        for (const snapshot of settlementFeeSnapshots) {
            if ((snapshot.taxTreatment === 'VAT_ON_FEE' || snapshot.taxTreatment === 'CREDITABLE_WITHHOLDING_TAX' || snapshot.classification === 'WITHHOLDING_TAX') && !snapshot.taxCodeId) {
                throw new BadRequestException(`Fee ${snapshot.code} requires a FICO tax code before payout posting.`)
            }
        }

        const originalGross = money(tx.grandTotal)
        const openAmount = money(tx.ficoArDocument.openItem.openAmount)
        const settlementGross = money(dto.settlementAmount ?? openAmount)
        const recognizedAtConfirmation = (tx.feeSnapshots ?? []).reduce(
            (sum, snapshot) => snapshot.recognitionPolicy === 'AT_CONFIRMATION' && snapshot.postingStatus === 'POSTED' && snapshot.settlementDeductible
                ? sum.plus(snapshot.estimatedAmount.mul(settlementGross).div(originalGross))
                : sum,
            new Decimal(0),
        )
        const previouslyRecognizedArFees = (tx.feeSnapshots ?? []).reduce(
            (sum, snapshot) => snapshot.recognitionPolicy === 'AT_CONFIRMATION' && snapshot.postingStatus === 'POSTED' && snapshot.settlementDeductible && snapshot.offsetDeterminationKey === 'CUSTOMER_RECON'
                ? sum.plus(snapshot.estimatedAmount.mul(settlementGross).div(originalGross))
                : sum,
            new Decimal(0),
        )
        const receivableClearAmount = Decimal.max(settlementGross.minus(previouslyRecognizedArFees), new Decimal(0))
        const deductionsTotal = (dto.actualDeductions ?? []).reduce(
            (sum, deduction) => sum.plus(deduction.amount),
            new Decimal(0),
        )
        const fee = money(
            dto.actualPlatformFees ??
                (dto.actualDeductions?.length
                    ? deductionsTotal
                    : settlementGross.minus(dto.actualPayout)),
        )
        // actualPayout is required input: an estimate must never create a bank receipt.
        const net = money(dto.actualPayout)
        if (!originalGross.gt(0)) {
            throw new BadRequestException('Gross receivable must be greater than zero.')
        }
        if (!settlementGross.gt(0)) {
            throw new BadRequestException('Settlement amount must be greater than zero.')
        }
        const incompleteConfirmationFee = settlementFeeSnapshots.find(
            (snapshot) =>
                snapshot.recognitionPolicy === 'AT_CONFIRMATION' &&
                snapshot.estimatedAmount.gt(0) &&
                snapshot.postingStatus !== 'POSTED',
        )
        if (incompleteConfirmationFee) {
            throw new BadRequestException(
                `Fee ${incompleteConfirmationFee.code} is configured for confirmation recognition but its FICO posting is ${incompleteConfirmationFee.postingStatus}. Retry the fee accounting event before recording payout.`,
            )
        }
        if (
            dto.actualDeductions?.length &&
            deductionsTotal.minus(fee).abs().gt(MONEY_TOLERANCE)
        ) {
            throw new BadRequestException(
                'Itemized actual fee deductions must equal the actual platform fee total.',
            )
        }
        if (fee.lt(0) || net.lt(0)) {
            throw new BadRequestException('Payout and fees cannot be negative.')
        }
        const sum = net.plus(fee)
        if (sum.minus(settlementGross).abs().gt(MONEY_TOLERANCE)) {
            throw new BadRequestException(
                `Net payout (${net}) plus fees (${fee}) must equal settlement amount (${settlementGross}).`,
            )
        }
        if (priorSettlement) {
            if (
                money(priorSettlement.grossReceivableAmount).minus(settlementGross).abs().gt(MONEY_TOLERANCE) ||
                money(priorSettlement.deductionTotal).minus(fee).abs().gt(MONEY_TOLERANCE) ||
                money(priorSettlement.netPayout).minus(net).abs().gt(MONEY_TOLERANCE) ||
                priorSettlement.treasuryAccountId !== treasuryAccountId ||
                day(priorSettlement.settlementDate).getTime() !== day(dto.settlementDate).getTime()
            ) throw new ConflictException('This payout reference is already posted with different settlement amounts or bank details.')
        }
        if (priorSettlement?.status === 'POSTED') {
            return {
                created: false,
                duplicate: true,
                journalEntryId: priorSettlement.journalEntryId,
                paymentNumber: priorSettlement.arPaymentId,
                settlementStatus: tx.settlementStatus,
            }
        }

        // The journal/payment transaction commits before the SD settlement
        // summary is finalized. If summary finalization previously failed, the
        // receivable may already be cleared; allow an exact retry to finish the
        // summary without posting or allocating a second payout.
        const existingSettlementPayment = priorSettlement?.status === 'DRAFT'
            ? await this.prisma.ficoArPayment.findUnique({
                  where: { idempotencyKey },
                  select: {
                      id: true,
                      status: true,
                      paymentMethodCode: true,
                      totalAmount: true,
                      allocatedAmount: true,
                      unallocatedAmount: true,
                      journalEntryId: true,
                      journalEntry: {
                          select: {
                              id: true,
                              status: true,
                              sourceDocumentId: true,
                              sourceDocumentType: true,
                          },
                      },
                      allocations: {
                          select: { openItemId: true, amount: true, status: true },
                      },
                  },
              })
            : null
        const existingAllocation = existingSettlementPayment?.allocations?.[0]
        const canFinalizeExistingPostedPayout = Boolean(
            priorSettlement?.status === 'DRAFT' &&
                existingSettlementPayment?.status === 'POSTED' &&
                existingSettlementPayment.paymentMethodCode === 'MARKETPLACE_SETTLEMENT' &&
                existingSettlementPayment.journalEntry?.status === 'POSTED' &&
                existingSettlementPayment.journalEntry.sourceDocumentType === 'SD_MARKETPLACE_SETTLEMENT' &&
                existingSettlementPayment.journalEntry.sourceDocumentId === priorSettlement.id &&
                existingSettlementPayment.journalEntryId === existingSettlementPayment.journalEntry.id &&
                money(existingSettlementPayment.totalAmount).minus(receivableClearAmount).abs().lte(MONEY_TOLERANCE) &&
                money(existingSettlementPayment.allocatedAmount).minus(receivableClearAmount).abs().lte(MONEY_TOLERANCE) &&
                money(existingSettlementPayment.unallocatedAmount).lte(MONEY_TOLERANCE) &&
                existingSettlementPayment.allocations.length === 1 &&
                existingAllocation?.openItemId === tx.ficoArDocument.openItem.id &&
                existingAllocation.status === 'CLEARED' &&
                money(existingAllocation.amount).minus(receivableClearAmount).abs().lte(MONEY_TOLERANCE),
        )
        if (
            receivableClearAmount.minus(openAmount).gt(MONEY_TOLERANCE) &&
            !canFinalizeExistingPostedPayout
        ) {
            throw new BadRequestException(
                'Payout and deductions cannot clear more than the open marketplace receivable after fees already recognized at confirmation.',
            )
        }

        const settlementDate = day(dto.settlementDate)
        const postingDate = day(dto.postingDate ?? settlementDate)
        const currencyCode = (tx.currency ?? 'PHP').trim().toUpperCase()
        const channelCode = tx.salesSource.code.trim().toUpperCase()
        const companyAccounting = await this.prisma.ficoCompanyAccountingSettings.findFirst({
            where: { companyId: tx.companyId, status: 'ACTIVE' },
            select: {
                chartOfAccountsId: true,
                postingPrecision: true,
                defaultReceivableAccountId: true,
                defaultInventoryAccountId: true,
                defaultTaxInputAccountId: true,
                defaultCostOfGoodsSoldAccountId: true,
            },
        })
        if (!companyAccounting?.chartOfAccountsId) {
            throw new BadRequestException('Configure an active company Chart of Accounts before recording marketplace payouts.')
        }
        const postingPrecision =
            Number.isInteger(companyAccounting.postingPrecision) &&
            companyAccounting.postingPrecision >= 0 &&
            companyAccounting.postingPrecision <= 4
                ? companyAccounting.postingPrecision
                : 2
        let settlementGrossPosted = quantizeMoney(settlementGross, postingPrecision)
        let feePosted = quantizeMoney(fee, postingPrecision)
        let netPosted = quantizeMoney(net, postingPrecision)
        const postingAmountDrift = settlementGrossPosted.minus(feePosted.plus(netPosted))
        if (!postingAmountDrift.isZero()) {
            netPosted = quantizeMoney(netPosted.plus(postingAmountDrift), postingPrecision)
        }
        let receivableClearPosted = quantizeMoney(receivableClearAmount, postingPrecision)
        const receivableDrift = settlementGrossPosted.minus(receivableClearPosted)
        if (receivableDrift.abs().gt(MONEY_TOLERANCE) && receivableDrift.abs().lte(new Decimal('0.05'))) {
            receivableClearPosted = quantizeMoney(receivableClearPosted.plus(receivableDrift), postingPrecision)
        }
        const treasury = await this.prisma.ficoTreasuryAccount.findFirst({
            where: {
                id: treasuryAccountId,
                companyId: tx.companyId,
                accountKind: 'BANK',
                status: 'ACTIVE',
                postingBlocked: false,
                glAccount: {
                    chartOfAccountsId: companyAccounting.chartOfAccountsId,
                    accountType: 'ASSET',
                    status: 'ACTIVE',
                    isPostingAccount: true,
                    allowAutomaticPosting: true,
                    isReconciliationAccount: false,
                    companyAssignments: {
                        some: { companyId: tx.companyId, postingEnabled: true },
                    },
                },
            },
            select: {
                id: true, glAccountId: true, accountCode: true, accountName: true, accountKind: true,
                currencyCode: true,
                glAccount: {
                    select: {
                        taxCategory: true,
                        accountName: true,
                        accountGroup: { select: { code: true, name: true } },
                    },
                },
            },
        })
        const prohibitedTreasuryGl = treasury?.glAccount && (
            [companyAccounting.defaultReceivableAccountId, companyAccounting.defaultInventoryAccountId,
                companyAccounting.defaultTaxInputAccountId, companyAccounting.defaultCostOfGoodsSoldAccountId]
                .filter((id): id is string => Boolean(id)).includes(treasury.glAccountId) ||
            Boolean(treasury.glAccount.taxCategory) ||
            /receivable|inventory|tax|cogs|cost.of.goods|wip|write.off/i.test(
                `${treasury.glAccount.accountName} ${treasury.glAccount.accountGroup.code} ${treasury.glAccount.accountGroup.name}`,
            )
        )
        if (!treasury || prohibitedTreasuryGl) {
            throw new BadRequestException('Choose an active company bank treasury account linked to a posting-enabled asset account in the company chart of accounts.')
        }
        if (treasury.currencyCode !== currencyCode) {
            throw new BadRequestException(`Receiving bank currency ${treasury.currencyCode} does not match payout currency ${currencyCode}.`)
        }

        const receivableGlId =
            tx.ficoArDocument.reconciliationAccountId ??
            tx.ficoArDocument.openItem.reconciliationAccountId
        if (!receivableGlId) {
            throw new BadRequestException('Receivable G/L account missing on AR document.')
        }

        const feeAdjustment = feePosted.minus(
            quantizeMoney(recognizedAtConfirmation, postingPrecision),
        )
        const actualBySnapshot = new Map<string, Decimal>()
        if (dto.actualDeductions?.length) {
            for (const deduction of dto.actualDeductions) {
                const snapshot = deduction.snapshotId ? feeSnapshots.find((item) => item.id === deduction.snapshotId) : null
                if (!snapshot || !snapshot.settlementDeductible) throw new BadRequestException(`Actual deduction ${deduction.classification} must match a settlement-deductible fee snapshot.`)
                if (!Number.isFinite(Number(deduction.amount)) || Number(deduction.amount) < 0) {
                    throw new BadRequestException(`Actual deduction ${deduction.classification} must be a non-negative amount.`)
                }
                const quantized = quantizeMoney(money(deduction.amount), postingPrecision)
                actualBySnapshot.set(
                    snapshot.id,
                    (actualBySnapshot.get(snapshot.id) ?? new Decimal(0)).plus(quantized),
                )
            }
            const itemizedTotal = [...actualBySnapshot.values()].reduce(
                (sum, amount) => sum.plus(amount),
                new Decimal(0),
            )
            if (itemizedTotal.minus(feePosted).abs().gt(MONEY_TOLERANCE)) {
                actualBySnapshot.clear()
                const weights = dto.actualDeductions.map((deduction) => {
                    const snapshot = deduction.snapshotId
                        ? feeSnapshots.find((item) => item.id === deduction.snapshotId)
                        : null
                    if (!snapshot) {
                        throw new BadRequestException(
                            `Actual deduction ${deduction.classification} must match a settlement-deductible fee snapshot.`,
                        )
                    }
                    return { key: snapshot.id, weight: money(deduction.amount) }
                })
                for (const [snapshotId, share] of allocateProportionalAmounts(
                    feePosted,
                    weights,
                    postingPrecision,
                )) {
                    actualBySnapshot.set(snapshotId, share)
                }
            }
        } else {
            const eligible = feeSnapshots.filter((item) => item.settlementDeductible)
            for (const [snapshotId, share] of allocateProportionalAmounts(
                feePosted,
                eligible.map((item) => ({
                    key: item.id,
                    weight: item.estimatedAmount,
                })),
                postingPrecision,
            )) {
                actualBySnapshot.set(snapshotId, share)
            }
        }
        const configuredFeeLines = await this.resolveSnapshotFeeLines(
            feeSnapshots,
            actualBySnapshot,
            {
                companyId: tx.companyId,
                postingDate,
                currencyCode,
                channelCode,
                receivableGlId,
                settlementGross: settlementGrossPosted,
                originalGross,
                directSettlementBankGlId: treasury.glAccountId,
                postingPrecision,
            },
        )
        const feeAccountId = configuredFeeLines.length
            ? null
            : !feeAdjustment.isZero()
              ? await this.resolveFeeAccount({
                    companyId: tx.companyId,
                    postingDate,
                    currencyCode,
                    channelCode,
                    classification: 'OTHER',
                })
              : null
        const generatedInternalReference = `MPS-${tx.transactionNumber}-${randomUUID().slice(0, 8).toUpperCase()}`
        const settlementRecord = await this.prisma.sdMarketplaceSettlement.upsert({
            where: { importFingerprint: settlementFingerprint },
            create: {
                settlementNumber: generatedInternalReference,
                companyId: tx.companyId,
                salesSourceId: tx.salesSourceId,
                treasuryAccountId: treasury.id,
                settlementDate,
                postingDate,
                referenceNumber: generatedInternalReference,
                externalStatementId: externalReference,
                evidenceReference: dto.settlementEvidenceReference?.trim() || null,
                grossReceivableAmount: settlementGrossPosted,
                deductionTotal: feePosted,
                netPayout: netPosted,
                matchedGrossAmount: new Decimal(0),
                unmatchedAmount: settlementGrossPosted,
                currencyCode,
                source: 'MANUAL',
                status: 'DRAFT',
                matchingMode: receivableClearAmount.minus(openAmount).abs().lte(MONEY_TOLERANCE) ? 'FULL' : 'PARTIAL',
                importFingerprint: settlementFingerprint,
                createdBy: user?.id ?? null,
            },
            update: {},
        })
        // Recheck the persisted fingerprint after the upsert. Two requests
        // with the same payout reference can arrive concurrently, so the
        // earlier preflight read is not sufficient to protect the immutable
        // amounts/bank details attached to that idempotency key.
        if (
            money(settlementRecord.grossReceivableAmount).minus(settlementGrossPosted).abs().gt(MONEY_TOLERANCE) ||
            money(settlementRecord.deductionTotal).minus(feePosted).abs().gt(MONEY_TOLERANCE) ||
            money(settlementRecord.netPayout).minus(netPosted).abs().gt(MONEY_TOLERANCE) ||
            settlementRecord.treasuryAccountId !== treasury.id ||
            day(settlementRecord.settlementDate).getTime() !== day(settlementDate).getTime()
        ) {
            throw new ConflictException('This payout reference is already reserved with different settlement amounts or bank details.')
        }
        if (settlementRecord.status === 'POSTED') {
            return {
                created: false,
                duplicate: true,
                journalEntryId: settlementRecord.journalEntryId,
                paymentNumber: settlementRecord.arPaymentId,
                settlementStatus: tx.settlementStatus,
            }
        }
        if (settlementRecord.status !== 'DRAFT') {
            throw new ConflictException(`Marketplace payout is ${settlementRecord.status.toLowerCase()} and cannot be confirmed.`)
        }
        const offsetClearingLines = await Promise.all(Array.from(actualBySnapshot.entries()).map(async ([snapshotId, amount]) => {
                const snapshot = feeSnapshots.find((item) => item.id === snapshotId)
                if (!snapshot || snapshot.offsetDeterminationKey === 'CUSTOMER_RECON' || !amount.gt(0)) return []
                // AT_SETTLEMENT fees are withheld from the bank payout itself:
                // Dr Bank (net) + Dr fee / Cr AR (gross) already balances. No
                // separate payment-clearing account is needed (and requiring
                // one blocked marketplace payouts with no clearing rule).
                if (snapshot.recognitionPolicy === 'AT_SETTLEMENT' && snapshot.offsetDeterminationKey === 'PAYMENT_CLEARING') return []
                const offsetAccountId = await this.resolveFeeOffsetAccount({ companyId: tx.companyId, postingDate, currencyCode, channelCode, determinationKey: snapshot.offsetDeterminationKey, configuredAccountId: snapshot.offsetAccountId })
                // A fee recognized now and withheld directly from this payout
                // never enters a separate clearing account. The bank debit is
                // already the net cash received, so offsetting it would invent
                // a second bank movement. Previously accrued fees still clear.
                if (snapshot.recognitionPolicy === 'AT_SETTLEMENT' && offsetAccountId === treasury.glAccountId) return []
                return [{
                          glAccountId: offsetAccountId,
                          debit: amount,
                          credit: new Decimal(0),
                          description: `Clear marketplace fee offset · ${snapshot.code} · ${tx.transactionNumber}`,
                      }]
            }))
        const flatLines = balanceSettlementJournalLines(
            [
            ...configuredFeeLines,
            ...offsetClearingLines.flat(),
            {
                glAccountId: treasury.glAccountId,
                debit: netPosted,
                credit: new Decimal(0),
                description: `Marketplace payout · ${tx.transactionNumber}`,
            },
            ...(feeAdjustment.gt(0) && feeAccountId && !configuredFeeLines.length
                ? [
                      {
                          glAccountId: feeAccountId,
                          debit: feeAdjustment,
                          credit: new Decimal(0),
                          description: `Platform fees · ${channelCode} · ${tx.transactionNumber}`,
                      },
                  ]
                : []),
            ...(feeAdjustment.lt(0) && feeAccountId && !configuredFeeLines.length
                ? [{
                      glAccountId: feeAccountId,
                      debit: new Decimal(0),
                      credit: feeAdjustment.abs(),
                      description: `Platform fee adjustment · ${channelCode} · ${tx.transactionNumber}`,
                  }]
                : []),
            {
                glAccountId: receivableGlId,
                debit: new Decimal(0),
                credit: receivableClearPosted,
                description: `Clear marketplace AR · ${tx.transactionNumber}`,
            },
            ],
            postingPrecision,
            receivableGlId,
        )

        const settlementResult = await this.ar.postMarketplaceSettlementCollection({
            companyId: tx.companyId,
            customerId: tx.ficoArDocument.customerId,
            settlementId: settlementRecord.id,
            paymentDate: settlementDate,
            postingDate,
            currencyCode,
            totalAmount: receivableClearPosted,
            cashAmount: netPosted,
            treasuryAccountId: treasury.id,
            paymentReference: externalReference ?? settlementRecord.referenceNumber ?? settlementRecord.settlementNumber,
            remarks: dto.remarks?.trim() || `Marketplace settlement · ${tx.transactionNumber}`,
            idempotencyKey,
            allocations: [{
                openItemId: tx.ficoArDocument.openItem.id,
                amount: receivableClearPosted,
            }],
            lines: flatLines,
            attachment: dto.attachment,
            userId: user?.id ?? null,
            metadata: {
                transactionNumber: tx.transactionNumber,
                salesSourceCode: channelCode,
                grossAmount: originalGross.toString(),
                settlementGrossAmount: settlementGross.toString(),
                feeAmount: feePosted.toString(),
                netPayout: netPosted.toString(),
                settlementReference: externalReference,
                settlementDate: settlementDate.toISOString().slice(0, 10),
            },
        })
        const remainingReceivable = canFinalizeExistingPostedPayout
            ? openAmount
            : openAmount.minus(receivableClearPosted)
        const nextSettlementStatus = remainingReceivable.lte(MONEY_TOLERANCE)
            ? 'SETTLED'
            : 'PARTIALLY_SETTLED'

        await this.prisma.$transaction(async (db) => {
            const settlementClaim = await db.sdMarketplaceSettlement.updateMany({
                where: { id: settlementRecord.id, status: 'DRAFT' },
                data: {
                    status: 'POSTED',
                    journalEntryId: settlementResult.journalEntryId ?? null,
                    arPaymentId: settlementResult.id ?? null,
                    matchedGrossAmount: settlementGrossPosted,
                    unmatchedAmount: new Decimal(0),
                    postedAt: new Date(),
                },
            })
            if (!settlementClaim.count) return
            await db.sdExtPlatformTransaction.update({
                where: { id: tx.id },
                data: {
                    settlementStatus: nextSettlementStatus,
                    // Buyer payment is a separate marketplace status. A payout
                    // must never silently mark the buyer tender as paid.
                    actualPlatformFees: money(tx.actualPlatformFees ?? 0).plus(feePosted),
                    actualPayout: money(tx.actualPayout ?? 0).plus(netPosted),
                    ...(nextSettlementStatus === 'SETTLED'
                        ? { settledAt: tx.settledAt ?? settlementDate }
                        : {}),
                    settlementJournalEntryId: settlementResult.journalEntryId ?? null,
                    settlementReference: externalReference ?? settlementRecord.referenceNumber ?? settlementRecord.settlementNumber,
                    settlementEvidenceReference: dto.settlementEvidenceReference?.trim() || null,
                },
            })
            await db.sdMarketplaceSettlementAllocation.upsert({
                where: { settlementId_transactionId: { settlementId: settlementRecord.id, transactionId: tx.id } },
                create: {
                    settlementId: settlementRecord.id,
                    transactionId: tx.id,
                    openItemId: tx.ficoArDocument!.openItem!.id,
                    amount: receivableClearPosted,
                    status: 'ALLOCATED',
                },
                update: { amount: receivableClearPosted, status: 'ALLOCATED' },
            })
            const deductionRows: Array<{ settlementId: string; classification: string; amount: Decimal; glAccountId: string; glAccountCode: string | null; description: string }> = []
            for (const [snapshotId, amount] of actualBySnapshot) {
                const snapshot = feeSnapshots.find((item) => item.id === snapshotId)
                if (!snapshot || !amount.gt(0)) continue
                const settlementId = settlementRecord.id
                const isWithholding = snapshot.classification === 'WITHHOLDING_TAX' || snapshot.taxTreatment === 'CREDITABLE_WITHHOLDING_TAX'
                const isInputTax = snapshot.classification === 'VAT_ON_PLATFORM_FEE'
                const feeGlId = isWithholding || isInputTax
                    ? snapshot.taxCodeId
                        ? await this.resolveFeeTaxAssetAccount(snapshot.taxCodeId, tx.companyId, isWithholding)
                        : null
                    : snapshot.glAccountId ?? await this.resolveFeeAccount({ companyId: tx.companyId, postingDate, currencyCode, channelCode, classification: snapshot.classification })
                if (!feeGlId) throw new BadRequestException(`Creditable withholding fee ${snapshot.code} has no FICO withholding tax asset account.`)
                const feeGl = await db.ficoGlAccount.findUnique({ where: { id: feeGlId }, select: { id: true, accountCode: true } })
                if (!feeGl) throw new BadRequestException(`FICO account determination returned an unavailable fee account for ${snapshot.code}.`)
                const taxAmount = snapshot.estimatedAmount.gt(0)
                    ? amount.mul(snapshot.taxAmount).div(snapshot.estimatedAmount).toDecimalPlaces(4)
                    : new Decimal(0)
                if (isWithholding) {
                    deductionRows.push({ settlementId, classification: 'WITHHOLDING_TAX', amount, glAccountId: feeGl.id, glAccountCode: feeGl.accountCode, description: `${snapshot.name} · ${snapshot.code}` })
                    continue
                }
                if (isInputTax) {
                    deductionRows.push({ settlementId, classification: 'INPUT_TAX', amount, glAccountId: feeGl.id, glAccountCode: feeGl.accountCode, description: `${snapshot.name} · ${snapshot.code}` })
                    continue
                }
                const feeExpense = Decimal.max(amount.minus(taxAmount), new Decimal(0))
                if (feeExpense.gt(0)) deductionRows.push({ settlementId, classification: snapshot.classification, amount: feeExpense, glAccountId: feeGl.id, glAccountCode: feeGl.accountCode, description: `${snapshot.name} · ${snapshot.code}` })
                if (taxAmount.gt(0) && snapshot.taxCodeId) {
                    const taxCode = await db.ficoTaxCode.findFirst({
                        where: { id: snapshot.taxCodeId, status: 'ACTIVE', OR: [{ companyId: tx.companyId }, { companyId: null }] },
                        select: { inputTaxGlAccountId: true },
                    })
                    const taxAccount = taxCode?.inputTaxGlAccountId
                        ? await db.ficoGlAccount.findUnique({ where: { id: taxCode.inputTaxGlAccountId }, select: { id: true, accountCode: true } })
                        : null
                    if (!taxAccount) throw new BadRequestException(`Fee ${snapshot.code} tax asset account is missing during settlement audit recording.`)
                    deductionRows.push({ settlementId, classification: 'INPUT_TAX', amount: taxAmount, glAccountId: taxAccount.id, glAccountCode: taxAccount.accountCode, description: `Recoverable tax · ${snapshot.name}` })
                }
            }
            if (deductionRows.length) await db.sdMarketplaceSettlementDeduction.createMany({ data: deductionRows })
            for (const snapshot of tx.feeSnapshots ?? []) {
                if (!snapshot.settlementDeductible || !actualBySnapshot.has(snapshot.id)) continue
                const actualShare = actualBySnapshot.get(snapshot.id) ?? new Decimal(0)
                const patch = snapshot.recognitionPolicy === 'AT_SETTLEMENT'
                    ? {
                          actualAmount: money(snapshot.actualAmount ?? 0).plus(actualShare),
                          postingStatus: nextSettlementStatus === 'SETTLED' ? 'POSTED' : 'PARTIALLY_POSTED',
                          ...(actualShare.gt(0) ? { journalEntryId: settlementResult.journalEntryId ?? snapshot.journalEntryId } : {}),
                      }
                    : { actualAmount: money(snapshot.actualAmount ?? 0).plus(actualShare) }
                await db.sdExternalPlatformTransactionFee.update({ where: { id: snapshot.id }, data: patch })
            }
        })

        return {
            created: settlementResult.created,
            duplicate: settlementResult.duplicate,
            journalEntryId: settlementResult.journalEntryId,
            paymentNumber: settlementResult.paymentNumber,
            settlementStatus: nextSettlementStatus,
        }
    }

    /**
     * Controlled correction entry point for a posted marketplace payout.
     * FICO reverses the AR payment and journal first; SD then marks the
     * settlement/allocation lifecycle reversed so the payout can be recorded
     * again with corrected accounting and a new idempotency revision.
     */
    async reverseSettlement(
        transactionId: string,
        settlementId: string,
        dto: ReverseFicoArDocumentDto,
        user: Actor,
    ) {
        if (!dto.reason?.trim() || dto.reason.trim().length < 3) {
            throw new BadRequestException('Enter a reversal reason of at least 3 characters.')
        }
        const tx = await this.prisma.sdExtPlatformTransaction.findUnique({
            where: { id: transactionId },
            select: { id: true, companyId: true, grandTotal: true, actualPlatformFees: true, actualPayout: true },
        })
        if (!tx) throw new NotFoundException('Transaction not found.')
        await this.access.assertAccess(user, tx.companyId)
        if (dto.companyId !== tx.companyId) throw new BadRequestException('Company mismatch.')
        const settlement = await this.prisma.sdMarketplaceSettlement.findFirst({
            where: { id: settlementId, companyId: tx.companyId },
            select: {
                id: true,
                status: true,
                journalEntryId: true,
                reversalJournalEntryId: true,
                arPaymentId: true,
                deductionTotal: true,
                netPayout: true,
                settlementDate: true,
                postedAt: true,
                allocations: {
                    where: { transactionId },
                    select: { id: true },
                },
            },
        })
        if (!settlement) throw new NotFoundException('Marketplace settlement not found for this transaction.')
        if (settlement.status === 'REVERSED') {
            return { created: false, duplicate: true, reversalJournalEntryId: settlement.reversalJournalEntryId }
        }
        const hasTransactionAllocation = Array.isArray(settlement.allocations)
            ? settlement.allocations.length > 0
            : settlement.status === 'POSTED'
        const legacyPayment = !hasTransactionAllocation || !settlement.arPaymentId || !settlement.journalEntryId
            ? await this.prisma.ficoArPayment.findFirst({
                  where: {
                      companyId: tx.companyId,
                      status: 'POSTED',
                      paymentMethodCode: 'MARKETPLACE_SETTLEMENT',
                      journalEntry: { sourceDocumentId: settlement.id },
                      allocations: {
                          some: {
                              status: 'CLEARED',
                              openItem: { document: { sourceExtPlatformTransactionId: transactionId } },
                          },
                      },
                  },
                  select: { id: true, journalEntryId: true },
              })
            : null
        const arPaymentId = settlement.arPaymentId ?? legacyPayment?.id
        const journalEntryId = settlement.journalEntryId ?? legacyPayment?.journalEntryId
        if (
            !['POSTED', 'DRAFT'].includes(settlement.status) ||
            !arPaymentId ||
            !journalEntryId ||
            (settlement.status === 'DRAFT' && !legacyPayment)
        ) {
            throw new ConflictException('Only a posted FICO marketplace payout can be reversed.')
        }
        const laterSettlement = await this.prisma.sdMarketplaceSettlement.findFirst({
            where: {
                companyId: tx.companyId,
                id: { not: settlement.id },
                status: 'POSTED',
                allocations: { some: { transactionId } },
                OR: [
                    { settlementDate: { gt: settlement.settlementDate } },
                    ...(settlement.postedAt ? [{ settlementDate: settlement.settlementDate, postedAt: { gt: settlement.postedAt } }] : []),
                ],
            },
            select: { id: true },
        })
        if (laterSettlement) {
            throw new ConflictException('Reverse later posted marketplace settlements first so AR and fee balances can be restored in order.')
        }

        const reversal = await this.ar.reversePayment(
            arPaymentId,
            { companyId: tx.companyId, reason: dto.reason.trim(), postingDate: dto.postingDate },
            user,
        )
        const reversalJournalId = 'reversalId' in reversal ? reversal.reversalId : reversal.reversalJournalEntryId
        if (!reversalJournalId) throw new ConflictException('FICO did not return the marketplace payout reversal journal.')
        const activeSettlements = await this.prisma.sdMarketplaceSettlement.findMany({
            where: { companyId: tx.companyId, id: { not: settlement.id }, status: 'POSTED', allocations: { some: { transactionId } } },
            orderBy: [{ settlementDate: 'desc' }, { postedAt: 'desc' }],
            select: { settlementDate: true, deductionTotal: true, netPayout: true, journalEntryId: true, referenceNumber: true },
        })
        await this.prisma.$transaction(async (db) => {
            await db.sdMarketplaceSettlement.update({
                where: { id: settlement.id },
                data: {
                    status: 'REVERSED',
                    journalEntryId,
                    arPaymentId,
                    reversalJournalEntryId: reversalJournalId,
                    reversalReason: dto.reason.trim(),
                    reversedAt: new Date(),
                    reversedBy: user?.id ?? null,
                },
            })
            await db.sdMarketplaceSettlementAllocation.updateMany({
                where: { settlementId: settlement.id, status: 'ALLOCATED' },
                data: { status: 'REVERSED', reversedAt: new Date() },
            })
            await db.sdExternalPlatformTransactionFee.updateMany({
                where: { transactionId, journalEntryId, recognitionPolicy: 'AT_SETTLEMENT' },
                data: { actualAmount: null, postingStatus: 'REVERSED' },
            })
            await db.sdExtPlatformTransaction.update({
                where: { id: transactionId },
                data: {
                    settlementStatus: activeSettlements.length ? 'PARTIALLY_SETTLED' : 'PENDING',
                    actualPlatformFees: activeSettlements.reduce((sum, row) => sum.plus(row.deductionTotal), new Decimal(0)),
                    actualPayout: activeSettlements.reduce((sum, row) => sum.plus(row.netPayout), new Decimal(0)),
                    settledAt: activeSettlements[0]?.settlementDate ?? null,
                    settlementJournalEntryId: activeSettlements[0]?.journalEntryId ?? null,
                    settlementReference: activeSettlements[0]?.referenceNumber ?? null,
                },
            })
        }, { isolationLevel: 'Serializable' })
        return {
            created: !reversal.duplicate,
            duplicate: Boolean(reversal.duplicate),
            originalJournalEntryId: journalEntryId,
            reversalJournalEntryId: reversalJournalId,
            reversalDocumentNumber: 'reversalDocumentNumber' in reversal ? reversal.reversalDocumentNumber : null,
            settlementStatus: activeSettlements.length ? 'PARTIALLY_SETTLED' : 'PENDING',
        }
    }

    private async resolveSnapshotFeeLines(
        snapshots: Array<{
            id: string
            estimatedAmount: Decimal
            name: string
            classification: string
            recognitionPolicy: string
            postingStatus: string
            taxTreatment: string
            taxRate: Decimal
            taxAmount: Decimal
            glAccountId: string | null
            offsetDeterminationKey: string
            offsetAccountId: string | null
            taxCodeId: string | null
            taxCalculationMethod: string
            settlementDeductible: boolean
        }>,
        actualBySnapshot: Map<string, Decimal>,
        context: {
            companyId: string
            postingDate: Date
            currencyCode: string
            channelCode: string
            receivableGlId: string
            settlementGross: Decimal
            originalGross: Decimal
            directSettlementBankGlId: string
            postingPrecision: number
        },
    ) {
        const lines: Array<{ glAccountId: string; debit: Decimal; credit: Decimal; description: string }> = []
        const precision = context.postingPrecision
        for (const snapshot of snapshots) {
            if (!snapshot.settlementDeductible) continue
            const actualAmount = actualBySnapshot.get(snapshot.id) ?? new Decimal(0)
            const previouslyRecognized = snapshot.recognitionPolicy === 'AT_CONFIRMATION' && snapshot.postingStatus === 'POSTED'
                ? quantizeMoney(
                      snapshot.estimatedAmount.mul(context.settlementGross).div(context.originalGross),
                      precision,
                  )
                : new Decimal(0)
            const adjustment = actualAmount.minus(previouslyRecognized)
            if (adjustment.isZero()) continue
            const amount = quantizeMoney(adjustment.abs(), precision)
            const deductionLines = await this.deductionLines([{
                classification: snapshot.classification,
                amount,
                description: `${snapshot.name} (${snapshot.classification})`,
                taxTreatment: snapshot.taxTreatment,
                offsetDeterminationKey: snapshot.offsetDeterminationKey,
                taxRate: money(snapshot.taxRate),
                taxAmount: snapshot.estimatedAmount.gt(0)
                    ? quantizeMoney(
                          money(snapshot.taxAmount).mul(amount).div(snapshot.estimatedAmount),
                          precision,
                      )
                    : new Decimal(0),
                glAccountId: snapshot.glAccountId,
                offsetAccountId: snapshot.offsetAccountId,
                taxCodeId: snapshot.taxCodeId,
                taxCalculationMethod: snapshot.taxCalculationMethod,
                settlementDeductible: snapshot.settlementDeductible,
                directSettlementBankGlId: snapshot.recognitionPolicy === 'AT_SETTLEMENT' ? context.directSettlementBankGlId : null,
            }], { ...context, postingPrecision: precision })
            lines.push(...(adjustment.lt(0)
                ? deductionLines.map((line) => ({
                      ...line,
                      debit: line.credit,
                      credit: line.debit,
                      description: `Fee adjustment · ${line.description}`,
                  }))
                : deductionLines))
        }
        return lines
    }
    private async deductionLines(
        deductions: Array<{ classification: string; amount: Decimal; description: string; taxTreatment: string; offsetDeterminationKey: string; taxRate: Decimal; taxAmount: Decimal; glAccountId: string | null; offsetAccountId: string | null; taxCodeId: string | null; taxCalculationMethod: string; settlementDeductible: boolean; directSettlementBankGlId?: string | null }>,
        context: { companyId: string; postingDate: Date; currencyCode: string; channelCode: string; receivableGlId: string; postingPrecision: number },
    ) {
        const output: Array<{ glAccountId: string; debit: Decimal; credit: Decimal; description: string }> = []
        const precision = context.postingPrecision
        for (const deduction of deductions) {
            if (deduction.amount.lte(0)) continue
            if (deduction.taxTreatment === 'CREDITABLE_WITHHOLDING_TAX' || deduction.classification === 'WITHHOLDING_TAX' || deduction.classification === 'VAT_ON_PLATFORM_FEE') {
                const withholding = deduction.taxTreatment === 'CREDITABLE_WITHHOLDING_TAX' || deduction.classification === 'WITHHOLDING_TAX'
                const assetAccountId = deduction.taxCodeId
                    ? await this.resolveFeeTaxAssetAccount(deduction.taxCodeId, context.companyId, withholding)
                    : deduction.glAccountId
                if (!assetAccountId || !(await this.assertFeePostingAccount(assetAccountId, context.companyId, 'ASSET'))) throw new BadRequestException(`${withholding ? 'Creditable withholding' : 'Recoverable input VAT'} ${deduction.classification} needs an active FICO tax asset account.`)
                output.push({
                    glAccountId: assetAccountId,
                    debit: quantizeMoney(deduction.amount, precision),
                    credit: new Decimal(0),
                    description: deduction.description,
                })
                // A fee recognized at settlement is withheld from the payout;
                // the net bank debit is its clearing. Do not require a separate
                // PAYMENT_CLEARING determination for marketplace payouts.
                const withheldFromPayout =
                    Boolean(deduction.directSettlementBankGlId) &&
                    deduction.offsetDeterminationKey === 'PAYMENT_CLEARING'
                if (deduction.offsetDeterminationKey !== 'CUSTOMER_RECON' && !withheldFromPayout) {
                    const offsetId = await this.resolveFeeOffsetAccount({ ...context, determinationKey: deduction.offsetDeterminationKey, configuredAccountId: deduction.offsetAccountId })
                    if (deduction.directSettlementBankGlId && offsetId === deduction.directSettlementBankGlId) continue
                    output.push({
                        glAccountId: offsetId,
                        debit: new Decimal(0),
                        credit: quantizeMoney(deduction.amount, precision),
                        description: `Marketplace fee clearing · ${deduction.description}`,
                    })
                }
                continue
            }
            let feeExpense = deduction.amount
            let inputTax = deduction.taxAmount
            if (deduction.taxTreatment === 'VAT_ON_FEE') {
                if (!inputTax.gt(0)) {
                    const divisor = deduction.taxCalculationMethod === 'TAX_INCLUSIVE'
                        ? new Decimal(1).plus(deduction.taxRate.div(100))
                        : new Decimal(1)
                    inputTax = deduction.taxCalculationMethod === 'TAX_INCLUSIVE'
                        ? quantizeMoney(
                              deduction.amount.minus(deduction.amount.div(divisor)),
                              precision,
                          )
                        : quantizeMoney(
                              deduction.amount.mul(deduction.taxRate).div(100),
                              precision,
                          )
                }
                inputTax = quantizeMoney(inputTax, precision)
                feeExpense = quantizeMoney(deduction.amount.minus(inputTax), precision)
            }
            if (feeExpense.gt(0)) {
                let feeAccountId: string
                if (deduction.glAccountId) {
                    if (!(await this.assertFeePostingAccount(deduction.glAccountId, context.companyId, 'EXPENSE'))) {
                        throw new BadRequestException('Configured marketplace fee debit G/L is no longer active or company-compatible.')
                    }
                    feeAccountId = deduction.glAccountId
                } else {
                    feeAccountId = await this.resolveFeeAccount({
                        companyId: context.companyId,
                        postingDate: context.postingDate,
                        currencyCode: context.currencyCode,
                        channelCode: context.channelCode,
                        classification: deduction.classification,
                    })
                }
                output.push({
                    glAccountId: feeAccountId,
                    debit: feeExpense,
                    credit: new Decimal(0),
                    description: deduction.description,
                })
            }
            if (inputTax.gt(0)) {
                let taxAccountId: string
                if (deduction.taxCodeId) {
                    taxAccountId = await this.resolveFeeTaxAssetAccount(deduction.taxCodeId, context.companyId)
                    if (!(await this.assertFeePostingAccount(taxAccountId, context.companyId, 'ASSET'))) throw new BadRequestException('Fee tax code asset account is inactive or not company-compatible.')
                } else {
                    taxAccountId = await this.resolveDeterminedAccount(context, 'INPUT_TAX')
                }
                output.push({
                    glAccountId: taxAccountId,
                    debit: inputTax,
                    credit: new Decimal(0),
                    description: `Recoverable fee tax · ${deduction.description}`,
                })
            }
            if (
                deduction.offsetDeterminationKey !== 'CUSTOMER_RECON' &&
                !(
                    deduction.directSettlementBankGlId &&
                    deduction.offsetDeterminationKey === 'PAYMENT_CLEARING'
                )
            ) {
                const offsetId = await this.resolveFeeOffsetAccount({ ...context, determinationKey: deduction.offsetDeterminationKey, configuredAccountId: deduction.offsetAccountId })
                if (deduction.directSettlementBankGlId && offsetId === deduction.directSettlementBankGlId) continue
                output.push({
                    glAccountId: offsetId,
                    debit: new Decimal(0),
                    credit: quantizeMoney(deduction.amount, precision),
                    description: `Marketplace fee clearing · ${deduction.description}`,
                })
            }
        }
        return output
    }

    private async assertFeePostingAccount(glAccountId: string, companyId: string, accountType: 'ASSET' | 'EXPENSE'): Promise<boolean> {
        if (!this.prisma.ficoCompanyAccountingSettings || !this.prisma.ficoGlAccount) return false
        const settings = await this.prisma.ficoCompanyAccountingSettings.findFirst({
            where: { companyId, status: 'ACTIVE' },
            select: { chartOfAccountsId: true },
        })
        const account = settings?.chartOfAccountsId
            ? await this.prisma.ficoGlAccount.findFirst({
                  where: {
                      id: glAccountId,
                      chartOfAccountsId: settings.chartOfAccountsId,
                      accountType,
                      status: 'ACTIVE',
                      isPostingAccount: true,
                      allowAutomaticPosting: true,
                      companyAssignments: { some: { companyId, postingEnabled: true } },
                  },
                  select: { id: true, accountName: true, accountGroup: { select: { code: true, name: true } } },
              })
            : null
        return Boolean(account && !(accountType === 'EXPENSE' && /cost.of.goods|inventory|shrinkage|write.off/i.test(`${account.accountName} ${account.accountGroup.name} ${account.accountGroup.code}`)))
    }

    private async resolveFeeTaxAssetAccount(taxCodeId: string, companyId: string, withholding = false) {
        const taxCode = await this.prisma.ficoTaxCode.findFirst({
            where: { id: taxCodeId, status: 'ACTIVE', OR: [{ companyId }, { companyId: null }] },
            select: { inputTaxGlAccountId: true, withholdingReceivableGlAccountId: true },
        })
        const accountId = withholding ? taxCode?.withholdingReceivableGlAccountId : taxCode?.inputTaxGlAccountId
        if (!accountId) throw new BadRequestException(`Fee tax code has no ${withholding ? 'withholding receivable' : 'input tax'} asset account.`)
        return accountId
    }

    private async resolveDeterminedAccount(
        context: { companyId: string; postingDate: Date; currencyCode: string; channelCode: string },
        transactionKey: string,
    ) {
        const resolved = await this.accountResolution.resolveDetermination({
            companyId: context.companyId,
            sourceModule: 'SD',
            postingDate: context.postingDate,
            currencyCode: context.currencyCode,
            transactionKey,
            dimensions: { salesChannelCode: context.channelCode },
        })
        const accountId = resolved.resolution.debitLines[0]?.glAccountId ?? resolved.glAccountId
        if (!accountId) {
            throw new BadRequestException(
                `No FICO account determination exists for marketplace deduction ${transactionKey} (${context.channelCode}). Configure it in FICO before settlement.`,
            )
        }
        return accountId
    }

    private async resolveFeeAccount(input: {
        companyId: string
        postingDate: Date
        currencyCode: string
        channelCode: string
        classification: string
    }) {
        const resolved = await this.accountResolution.resolveDetermination({
            companyId: input.companyId,
            sourceModule: 'SD',
            postingDate: input.postingDate,
            currencyCode: input.currencyCode,
            transactionKey: externalPlatformFeeDeterminationKey(input.classification),
            dimensions: { salesChannelCode: input.channelCode },
        })
        const accountId =
            resolved.resolution.debitLines[0]?.glAccountId ?? resolved.glAccountId
        if (!accountId) {
            throw new BadRequestException(
                `No marketplace fee expense account for ${input.classification} on channel ${input.channelCode}. Configure FICO ${externalPlatformFeeDeterminationKey(input.classification)} determination.`,
            )
        }
        const settings = await this.prisma.ficoCompanyAccountingSettings.findFirst({
            where: { companyId: input.companyId, status: 'ACTIVE' },
            select: { chartOfAccountsId: true, defaultCostOfGoodsSoldAccountId: true },
        })
        const prepaid = input.classification === 'PREPAID_ADVERTISING'
        const account = settings?.chartOfAccountsId ? await this.prisma.ficoGlAccount.findFirst({
            where: { id: accountId, chartOfAccountsId: settings.chartOfAccountsId, accountType: prepaid ? 'ASSET' : 'EXPENSE', status: 'ACTIVE', isPostingAccount: true, allowAutomaticPosting: true, isReconciliationAccount: false, companyAssignments: { some: { companyId: input.companyId, postingEnabled: true } } },
            select: { id: true, accountName: true, accountGroup: { select: { name: true, code: true } } },
        }) : null
        if (!account || (!prepaid && (account.id === settings?.defaultCostOfGoodsSoldAccountId || /cost.of.goods|inventory|shrinkage|write.off/i.test(`${account.accountName} ${account.accountGroup.name} ${account.accountGroup.code}`)))) {
            throw new BadRequestException(`FICO ${externalPlatformFeeDeterminationKey(input.classification)} resolved an invalid account for marketplace ${input.classification} on ${input.channelCode}. Configure an active account for its accounting purpose; COGS and inventory accounts cannot be used.`)
        }
        return accountId
    }

    private async resolveFeeOffsetAccount(input: {
        companyId: string
        postingDate: Date
        currencyCode: string
        channelCode: string
        determinationKey: string
        configuredAccountId?: string | null
    }) {
        const transactionKey = input.determinationKey === 'FEES_PAYABLE'
            ? 'MARKETPLACE_FEES_PAYABLE'
            : input.determinationKey === 'PAYMENT_CLEARING'
              ? 'PAYMENT_CLEARING'
              : null
        if (!transactionKey) throw new BadRequestException(`Unsupported marketplace fee offset determination ${input.determinationKey}.`)
        const settings = await this.prisma.ficoCompanyAccountingSettings.findFirst({ where: { companyId: input.companyId, status: 'ACTIVE' }, select: { chartOfAccountsId: true } })
        if (input.configuredAccountId) {
            const configured = settings?.chartOfAccountsId ? await this.prisma.ficoGlAccount.findFirst({
                where: { id: input.configuredAccountId, chartOfAccountsId: settings.chartOfAccountsId, accountType: { in: ['ASSET', 'LIABILITY'] }, status: 'ACTIVE', isPostingAccount: true, allowAutomaticPosting: true, isReconciliationAccount: false, companyAssignments: { some: { companyId: input.companyId, postingEnabled: true } } },
                select: { id: true },
            }) : null
            if (!configured) throw new BadRequestException('Configured marketplace fee credit G/L is no longer active or company-compatible.')
            return configured.id
        }
        const resolved = await this.accountResolution.resolveDetermination({
            companyId: input.companyId,
            sourceModule: 'SD',
            postingDate: input.postingDate,
            currencyCode: input.currencyCode,
            transactionKey,
            dimensions: { salesChannelCode: input.channelCode },
        })
        const accountId = transactionKey === 'MARKETPLACE_FEES_PAYABLE'
            ? resolved.resolution.creditLines[0]?.glAccountId ?? resolved.glAccountId
            : resolved.resolution.debitLines[0]?.glAccountId ?? resolved.glAccountId
        if (!accountId) throw new BadRequestException(`No FICO ${transactionKey} account is determined for marketplace settlement.`)
        const expectedType = transactionKey === 'MARKETPLACE_FEES_PAYABLE' ? 'LIABILITY' : 'ASSET'
        const account = settings?.chartOfAccountsId ? await this.prisma.ficoGlAccount.findFirst({
            where: { id: accountId, chartOfAccountsId: settings.chartOfAccountsId, accountType: expectedType, status: 'ACTIVE', isPostingAccount: true, allowAutomaticPosting: true, isReconciliationAccount: false, companyAssignments: { some: { companyId: input.companyId, postingEnabled: true } } },
            select: { id: true },
        }) : null
        if (!account) throw new BadRequestException(`FICO ${transactionKey} resolved an inactive or incompatible marketplace offset account.`)
        return account.id
    }
}
