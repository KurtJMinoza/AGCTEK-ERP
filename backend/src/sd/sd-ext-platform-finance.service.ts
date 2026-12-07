import { BadRequestException, Injectable, NotFoundException, Optional } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { PrismaService } from '../prisma/prisma.service'
import { GoodsIssueService } from '../mm/stock-ops/goods-issue.service'
import { FicoAccountingEventsService } from '../fico/fico-accounting-events.service'
import { FicoSdAccountingBridgeService } from '../fico/fico-sd-accounting-bridge.service'
import { FicoAccountsReceivableService } from '../fico/fico-accounts-receivable.service'
import type { ReverseJournalEntryDto } from '../fico/dto/fico.dto'
import type { AuthRequestUser } from '../auth/auth.decorator'
import { resolveSdActor } from './sd-user-actor.util'
import { extPlatformAccountingStatus, extPlatformSettlementPostingStatus } from './ext-platform-accounting-status'
import { ExternalPlatformConfigurationService } from './external-platform-configuration.service'
import type {
    SalesOrderAccountingSnapshot,
    SalesOrderJournalLineSummary,
    SalesOrderJournalSummary,
} from './sd-sales-order-finance.service'

const EXT_GI_SOURCE = 'EXT_PLATFORM_SALE'

export type ExtPlatformReceivableSnapshot = {
    arDocumentId: string | null
    invoiceReference: string | null
    platformCode: string | null
    platformName: string | null
    shopName: string | null
    companyName: string | null
    externalOrderRef: string | null
    branchId: string | null
    branchCode: string | null
    settledAmount: string | null
    openAmount: string | null
    originalAmount: string | null
    openItemStatus: string | null
    customerId: string | null
    customerName: string | null
    dueDate: string | null
}

export type ExtPlatformAccountingSnapshot = {
    transactionId: string
    transactionNumber: string
    companyId: string
    status: string
    fulfillmentStatus: string
    paymentStatus: string
    accountingStatus: string
    revenuePostingStatus: string
    inventoryPostingStatus: string
    feePostingStatus: string
    settlementPostingStatus: string
    grossSales: string
    discounts: string
    costOfGoodsSold: string
    expectedSettlement: string
    actualSettlement: string | null
    outstandingReceivable: string | null
    grossProfit: string
    profitAfterMarketplaceFees: string
    profitAfterMarketplaceFeesIsEstimated: boolean
    settlementStatus: string
    platformFees: string
    actualPlatformFees: string | null
    actualPayout: string | null
    settledAt: string | null
    settlementJournalEntryId: string | null
    settlementEvidenceReference: string | null
    feeAccounting: Array<{
        snapshotId: string
        code: string
        name: string
        classification: string
        estimatedAmount: string
        actualAmount: string | null
        recognitionPolicy: string
        recognitionMode: string
        postingStatus: string
        journalEntryId: string | null
        reversalJournalEntryId: string | null
        glAccountCode: string | null
        offsetAccountCode: string | null
        accountingEventId: string | null
    }>
    settlementRecords: Array<{
        id: string
        settlementNumber: string
        referenceNumber: string | null
        externalStatementId: string | null
        evidenceReference: string | null
        settlementDate: string
        grossReceivableAmount: string
        deductionTotal: string
        netPayout: string
        matchedGrossAmount: string
        unmatchedAmount: string
        status: string
        journalEntryId: string | null
        bankAccountCode: string
        bankAccountName: string
        deductions: Array<{ classification: string; amount: string; glAccountId: string; glAccountCode: string | null; description: string | null }>
    }>
    recordedByUserId: string | null
    recordedByName: string | null
    recordedByEmployeeCode: string | null
    approvedByUserId: string | null
    approvedByName: string | null
    approvedByEmployeeCode: string | null
    receivable: ExtPlatformReceivableSnapshot | null
    journals: SalesOrderJournalSummary[]
    accountingEvents: SalesOrderAccountingSnapshot['accountingEvents']
}

@Injectable()
export class SdExtPlatformFinanceService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly goodsIssue: GoodsIssueService,
        private readonly accountingEvents: FicoAccountingEventsService,
        @Optional() private readonly accountingBridge?: FicoSdAccountingBridgeService,
        @Optional() private readonly platformConfiguration?: ExternalPlatformConfigurationService,
        @Optional() private readonly accountsReceivable?: FicoAccountsReceivableService,
    ) {}

    /**
     * Retries the existing FICO bridge events for an External Platform sale.
     * SCM/SD never creates journals here; FICO remains the authorized posting
     * owner and performs its own idempotency/concurrency checks.
     */
    async retryAccounting(transactionId: string, user: AuthRequestUser) {
        const tx = await this.prisma.sdExtPlatformTransaction.findUnique({
            where: { id: transactionId },
            select: { id: true, companyId: true, packageId: true },
        })
        if (!tx) throw new NotFoundException('Transaction not found.')
        const recovered = await this.platformConfiguration?.recoverFeeSnapshotAssignments(transactionId, user?.id) ?? { recovered: 0 }
        await this.ensurePlatformFeeEvents(transactionId)
        const issues = await this.goodsIssuesForTransaction(
            transactionId,
            tx.packageId,
        )
        const events = await this.prisma.mmAccountingEvent.findMany({
            where: {
                companyId: tx.companyId,
                eventType: {
                    in: [
                        'GoodsIssuePosted',
                        'ExtPlatformSaleApproved',
                        'ExtPlatformFeesIncurred',
                        'ExtPlatformFeeAccrued',
                    ],
                },
                OR: [
                    { documentId: transactionId },
                    ...(issues.length
                        ? [{ documentId: { in: issues.map((issue) => issue.id) } }]
                        : []),
                ],
                status: { not: 'CONSUMED' },
            },
            orderBy: { createdAt: 'asc' },
            select: { id: true },
        })
        if (!events.length) {
            throw new BadRequestException(
                'No retryable FICO accounting event exists for this transaction.',
            )
        }
        const results = []
        for (const event of events) {
            results.push(await this.accountingEvents.retry(event.id, user))
        }
        return {
            transactionId,
            retriedEventIds: events.map((event) => event.id),
            results,
            recoveredFeeSnapshots: recovered.recovered,
            snapshot: await this.getAccountingForTransaction(
                transactionId,
                tx.companyId,
            ),
        }
    }

    async reverseFeeAccounting(
        transactionId: string,
        snapshotId: string,
        dto: ReverseJournalEntryDto,
        user: AuthRequestUser,
    ) {
        if (!this.accountsReceivable) {
            throw new BadRequestException('FICO Accounts Receivable reversal service is unavailable.')
        }
        await this.accountsReceivable.reverseExternalPlatformFeeJournal({
            transactionId,
            snapshotId,
            dto,
            user,
        })
        const tx = await this.prisma.sdExtPlatformTransaction.findUnique({
            where: { id: transactionId },
            select: { companyId: true },
        })
        if (!tx) throw new NotFoundException('Transaction not found.')
        return this.getAccountingForTransaction(transactionId, tx.companyId)
    }

    private async ensurePlatformFeeEvents(transactionId: string) {
        if (!this.accountingBridge) return
        const tx = await this.prisma.sdExtPlatformTransaction.findUnique({
            where: { id: transactionId },
            include: { feeSnapshots: true },
        })
        if (!tx) return
        for (const mode of ['CONFIRMED', 'ESTIMATED']) {
            const fees = tx.feeSnapshots.filter((fee) => fee.recognitionPolicy === 'AT_CONFIRMATION' && fee.recognitionMode === mode && fee.estimatedAmount.gt(0))
            if (!fees.length) continue
            const eventType = mode === 'ESTIMATED' ? 'ExtPlatformFeeAccrued' : 'ExtPlatformFeesIncurred'
            const key = `ext-platform-fees:${tx.id}:${mode.toLowerCase()}`
            const total = fees.reduce((sum, fee) => sum.plus(fee.estimatedAmount), new Prisma.Decimal(0))
            const arDeduction = fees.reduce((sum, fee) => fee.settlementDeductible && fee.offsetDeterminationKey === 'CUSTOMER_RECON' ? sum.plus(fee.estimatedAmount) : sum, new Prisma.Decimal(0))
            await this.accountingBridge.recordAndDispatch({
                eventType,
                documentType: 'EXT_PLATFORM_PLATFORM_FEES',
                documentId: tx.id,
                companyId: tx.companyId,
                postingDate: tx.approvedAt ?? tx.transactionDate,
                currencyCode: tx.currency ?? 'PHP',
                idempotencyKey: key,
                totalValue: total,
                payload: {
                    transactionId: tx.id,
                    transactionNumber: tx.transactionNumber,
                    companyId: tx.companyId,
                    fees: fees.map((fee) => ({
                        snapshotId: fee.id,
                        sourceRuleId: fee.sourceRuleId,
                        configurationVersion: fee.configurationVersion,
                        code: fee.code,
                        classification: fee.classification,
                        calculationMethod: fee.calculationMethod,
                        calculationBasis: fee.calculationBasis,
                        applicationScope: fee.applicationScope,
                        rate: fee.rate.toString(),
                        fixedAmount: fee.fixedAmount.toString(),
                        calculationBase: fee.calculationBase.toString(),
                        amount: fee.estimatedAmount.toString(),
                        taxAmount: fee.taxAmount.toString(),
                        taxTreatment: fee.taxTreatment,
                        taxRate: fee.taxRate.toString(),
                        taxCalculationMethod: fee.taxCalculationMethod,
                        debitAccountId: fee.glAccountId,
                        offsetAccountId: fee.offsetAccountId,
                        offsetDeterminationKey: fee.offsetDeterminationKey,
                        taxCodeId: fee.taxCodeId,
                        recognitionPolicy: fee.recognitionPolicy,
                        recognitionMode: fee.recognitionMode,
                        settlementDeductible: fee.settlementDeductible,
                    })),
                    marketplaceReceivableDeduction: arDeduction.toString(),
                },
            })
            await this.prisma.sdExternalPlatformTransactionFee.updateMany({
                where: { id: { in: fees.map((fee) => fee.id) }, postingStatus: 'NOT_POSTED' },
                data: { accountingEventId: key, postingStatus: 'PENDING' },
            })
        }
    }

    async getAccountingForTransaction(
        transactionId: string,
        companyId?: string,
    ): Promise<ExtPlatformAccountingSnapshot> {
        const tx = await this.prisma.sdExtPlatformTransaction.findUnique({
            where: { id: transactionId },
            select: {
                id: true,
                transactionNumber: true,
                companyId: true,
                company: { select: { name: true } },
                shop: { select: { name: true } },
                status: true,
                fulfillmentStatus: true,
                paymentStatus: true,
                paymentMethod: true,
                paymentEntitlementPolicy: true,
                accountingStatus: true,
                settlementStatus: true,
                subtotal: true,
                discountTotal: true,
                grandTotal: true,
                platformFees: true,
                actualPlatformFees: true,
                actualPayout: true,
                settledAt: true,
                settlementJournalEntryId: true,
                settlementEvidenceReference: true,
                createdBy: true,
                approvedBy: true,
                packageId: true,
                isCompanyInventory: true,
                salesSource: { select: { code: true, revenueRecognitionPolicy: true, paymentEntitlementPolicy: true } },
                feeSnapshots: {
                    select: {
                        id: true,
                        code: true,
                        name: true,
                        classification: true,
                        estimatedAmount: true,
                        actualAmount: true,
                        recognitionPolicy: true,
                        recognitionMode: true,
                        postingStatus: true,
                        journalEntryId: true,
                        reversalJournalEntryId: true,
                        glAccountCode: true,
                        offsetAccountCode: true,
                        accountingEventId: true,
                    },
                },
                ficoArDocument: {
                    select: {
                        id: true,
                        referenceNumber: true,
                        customerId: true,
                        receivableAmount: true,
                        dueDate: true,
                        sourceExtPlatformTransaction: {
                            select: {
                                externalOrderRef: true,
                                salesSource: { select: { code: true, name: true } },
                                branch: { select: { id: true, code: true } },
                            },
                        },
                        customer: { select: { companyName: true } },
                        openItem: {
                            select: {
                                originalAmount: true,
                                openAmount: true,
                                status: true,
                            },
                        },
                    },
                },
            },
        })
        if (!tx) throw new NotFoundException('Transaction not found.')
        if (companyId && tx.companyId !== companyId) {
            throw new NotFoundException('Transaction not found.')
        }

        const [recorded, approved, settlements] = await Promise.all([
            resolveSdActor(this.prisma, tx.createdBy),
            resolveSdActor(this.prisma, tx.approvedBy),
            this.prisma.sdMarketplaceSettlementAllocation.findMany({
                where: { transactionId: tx.id },
                orderBy: { createdAt: 'asc' },
                include: {
                    settlement: {
                        include: {
                            treasuryAccount: { select: { accountCode: true, accountName: true } },
                            deductions: true,
                        },
                    },
                },
            }),
        ])

        const goodsIssues = await this.goodsIssuesForTransaction(
            tx.id,
            tx.packageId,
        )
        for (const gi of goodsIssues) {
            if (gi.status === 'POSTED') {
                await this.goodsIssue.findOne(gi.id)
            }
        }
        const giIds = goodsIssues.map((row) => row.id)

        const events = await this.prisma.mmAccountingEvent.findMany({
            where: {
                companyId: tx.companyId,
                OR: [
                    { documentId: tx.id },
                    ...(giIds.length ? [{ documentId: { in: giIds } }] : []),
                ],
            },
            orderBy: { createdAt: 'desc' },
            select: {
                id: true,
                eventType: true,
                status: true,
                journalEntryId: true,
                lastError: true,
                idempotencyKey: true,
            },
        })

        const eventJournalIds = events
            .map((row) => row.journalEntryId)
            .filter((id): id is string => Boolean(id))
            .concat(settlements.flatMap((row) => [row.settlement.journalEntryId, row.settlement.reversalJournalEntryId]).filter((id): id is string => Boolean(id)))

        const journals = await this.prisma.ficoJournalEntry.findMany({
            where: {
                companyId: tx.companyId,
                OR: [
                    { sourceDocumentId: tx.id },
                    ...(giIds.length
                        ? [{ sourceDocumentId: { in: giIds } }]
                        : []),
                    ...(tx.settlementJournalEntryId ? [{ id: tx.settlementJournalEntryId }] : []),
                    ...(eventJournalIds.length
                        ? [{ id: { in: eventJournalIds } }]
                        : []),
                ],
            },
            orderBy: [{ postingDate: 'desc' }, { createdAt: 'desc' }],
            include: {
                lines: {
                    orderBy: { lineNumber: 'asc' },
                    include: {
                        glAccount: {
                            select: {
                                id: true,
                                accountCode: true,
                                accountName: true,
                            },
                        },
                    },
                },
            },
        })
        const journalStatuses = new Map(journals.map((journal) => [journal.id, journal.status]))
        const statusEvents = events.map((event) => ({
            ...event,
            journalStatus: event.journalEntryId
                ? journalStatuses.get(event.journalEntryId) ?? null
                : null,
        }))
        const stage = ['SHIPPED', 'DELIVERED', 'COMPLETED'].includes(tx.status)
        const revenueRequired =
            (tx.salesSource.revenueRecognitionPolicy === 'ON_SHIPMENT' && stage) ||
            (tx.salesSource.revenueRecognitionPolicy === 'ON_DELIVERY' && ['DELIVERED', 'COMPLETED'].includes(tx.status)) ||
            (tx.salesSource.revenueRecognitionPolicy === 'ON_COMPLETION' && tx.status === 'COMPLETED')

        const ar = tx.ficoArDocument
        const receivable: ExtPlatformReceivableSnapshot | null = ar
            ? {
                  arDocumentId: ar.id,
                  invoiceReference: ar.referenceNumber,
                  companyName: tx.company.name,
                  shopName: tx.shop?.name ?? null,
                  platformCode:
                      ar.sourceExtPlatformTransaction?.salesSource.code ?? null,
                  platformName:
                      ar.sourceExtPlatformTransaction?.salesSource.name ?? null,
                  externalOrderRef:
                      ar.sourceExtPlatformTransaction?.externalOrderRef ?? null,
                  branchId: ar.sourceExtPlatformTransaction?.branch?.id ?? null,
                  branchCode: ar.sourceExtPlatformTransaction?.branch?.code ?? null,
                  settledAmount:
                      ar.openItem
                          ? ar.openItem.originalAmount
                                .minus(ar.openItem.openAmount)
                                .toString()
                          : null,
                  openAmount: ar.openItem?.openAmount.toString() ?? null,
                  originalAmount:
                      ar.openItem?.originalAmount.toString() ??
                      ar.receivableAmount.toString(),
                  openItemStatus: ar.openItem?.status ?? null,
                  customerId: ar.customerId,
                  customerName: ar.customer.companyName,
                  dueDate: ar.dueDate?.toISOString().slice(0, 10) ?? null,
              }
            : null
        const settlementEvents = settlements.map(({ settlement }) => ({
            id: settlement.id,
            eventType: 'ExtPlatformMarketplaceSettlement',
            status: settlement.status === 'POSTED' ? 'CONSUMED' : settlement.status === 'EXCEPTION' ? 'FAILED' : 'PENDING',
            journalEntryId: settlement.journalEntryId,
            journalStatus: settlement.journalEntryId ? journalStatuses.get(settlement.journalEntryId) ?? null : null,
            lastError: settlement.exceptionMessage,
            idempotencyKey: settlement.importFingerprint,
        }))
        const settlementCompletionEvent = {
            eventType: 'ExtPlatformMarketplaceSettlement',
            status: tx.settlementStatus === 'SETTLED' ? 'CONSUMED' : tx.settlementStatus === 'EXCEPTION' ? 'FAILED' : 'PENDING',
            journalEntryId: tx.settlementStatus === 'SETTLED' ? tx.settlementJournalEntryId : null,
            journalStatus: tx.settlementJournalEntryId ? journalStatuses.get(tx.settlementJournalEntryId) ?? null : null,
        }
        // A settlement-recognized fee is evidenced by its snapshot's link to
        // the posted settlement journal. No separate fee journal/event is
        // expected when both are posted atomically as one composite AR journal.
        const settlementFeeEvents = tx.feeSnapshots
            .filter((fee) => fee.recognitionPolicy === 'AT_SETTLEMENT' && fee.postingStatus === 'POSTED' && fee.journalEntryId)
            .map((fee) => ({
                eventType: 'ExtPlatformFeesIncurred',
                status: 'CONSUMED',
                journalEntryId: fee.journalEntryId,
                journalStatus: journalStatuses.get(fee.journalEntryId!) ?? null,
            }))
        const accountingEventsForStatus = [...statusEvents, ...settlementEvents, settlementCompletionEvent, ...settlementFeeEvents]
        const marketplaceSettlementRequired = tx.salesSource.code.trim().toUpperCase() !== 'POS' &&
            ['PLATFORM_PAYOUT', 'COD'].includes((tx.paymentMethod ?? '').trim().toUpperCase()) &&
            (tx.paymentEntitlementPolicy ?? tx.salesSource.paymentEntitlementPolicy) !== 'NOT_APPLICABLE' &&
            (Boolean(ar) || settlements.length > 0 || tx.settlementStatus !== 'NOT_APPLICABLE')
        const settlementTriggered = (tx.settlementStatus !== 'PENDING' && tx.settlementStatus !== 'NOT_APPLICABLE') || settlements.length > 0
        const feesRequired = revenueRequired && tx.feeSnapshots.some((fee) =>
            fee.estimatedAmount.gt(0) && (
                fee.recognitionPolicy === 'AT_CONFIRMATION' ||
                (settlementTriggered && (fee.actualAmount === null || fee.actualAmount.gt(0)))
            ),
        )
        const inventoryRequired = tx.isCompanyInventory && stage
        const settlementRequired = revenueRequired && marketplaceSettlementRequired && settlementTriggered
        const awaitingSettlement = revenueRequired && marketplaceSettlementRequired && !settlementTriggered
        const revenuePosted = statusEvents.some((event) => event.eventType === 'ExtPlatformSaleApproved' && event.status === 'CONSUMED' && event.journalStatus === 'POSTED')
        const inventoryPosted = statusEvents.some((event) => event.eventType === 'GoodsIssuePosted' && event.status === 'CONSUMED' && event.journalStatus === 'POSTED')
        const feePosted = tx.feeSnapshots.length > 0 && tx.feeSnapshots.every((fee) => fee.estimatedAmount.lte(0) || fee.postingStatus === 'POSTED')
        const cogsAmount = journals.flatMap((journal) => journal.sourceDocumentId && giIds.includes(journal.sourceDocumentId)
            ? journal.lines.filter((line) => line.debitAmount.gt(0) && /cost.of.goods|cogs/i.test(line.glAccount.accountName)).map((line) => line.debitAmount)
            : []).reduce((total, amount) => total.plus(amount), new Prisma.Decimal(0))
        const resolvedAccountingStatus = tx.accountingStatus === 'REVERSED'
            ? 'REVERSED'
            : extPlatformAccountingStatus(tx.accountingStatus, accountingEventsForStatus, {
                  revenue: revenueRequired,
                  cogs: inventoryRequired,
                  fees: feesRequired,
                  settlement: settlementRequired,
                  awaitingSettlement,
              })
        const settlementPostingStatus = extPlatformSettlementPostingStatus({
            required: revenueRequired && marketplaceSettlementRequired,
            transactionStatus: tx.status,
            transactionSettlementStatus: tx.settlementStatus,
            hasMarketplaceReceivable: Boolean(ar),
            receivableOpenAmount: ar?.openItem?.openAmount.toString() ?? null,
            receivableOriginalAmount: ar?.openItem?.originalAmount.toString() ?? ar?.receivableAmount.toString() ?? null,
            settlements: settlements.map(({ settlement }) => ({
                status: settlement.status,
                journalStatus: settlement.journalEntryId ? journalStatuses.get(settlement.journalEntryId) ?? null : null,
                reversalJournalStatus: settlement.reversalJournalEntryId ? journalStatuses.get(settlement.reversalJournalEntryId) ?? null : null,
            })),
        })
        if (resolvedAccountingStatus !== tx.accountingStatus) {
            await this.prisma.sdExtPlatformTransaction.updateMany({
                where: { id: tx.id, companyId: tx.companyId, accountingStatus: tx.accountingStatus },
                data: { accountingStatus: resolvedAccountingStatus },
            })
        }

        return {
            transactionId: tx.id,
            transactionNumber: tx.transactionNumber,
            companyId: tx.companyId,
            status: tx.status,
            fulfillmentStatus: tx.fulfillmentStatus,
            paymentStatus: tx.paymentStatus === 'UNPAID' ? 'UNKNOWN' : tx.paymentStatus,
            accountingStatus: resolvedAccountingStatus,
            revenuePostingStatus: !revenueRequired ? 'NOT_REQUIRED' : revenuePosted ? 'POSTED' : 'PENDING',
            inventoryPostingStatus: !inventoryRequired ? 'NOT_REQUIRED' : inventoryPosted ? 'POSTED' : 'PENDING',
            feePostingStatus: !tx.feeSnapshots.length ? 'NOT_REQUIRED' : feePosted ? 'POSTED' : tx.feeSnapshots.some((fee) => fee.postingStatus === 'FAILED') ? 'POSTING_FAILED' : tx.feeSnapshots.some((fee) => fee.postingStatus === 'PARTIALLY_POSTED') ? 'PARTIALLY_POSTED' : !settlementTriggered && tx.feeSnapshots.every((fee) => fee.recognitionPolicy === 'AT_SETTLEMENT' || fee.estimatedAmount.lte(0)) ? 'AWAITING_SETTLEMENT' : tx.feeSnapshots.some((fee) => fee.postingStatus === 'PENDING') ? 'POSTING' : 'ESTIMATED',
            settlementPostingStatus,
            grossSales: tx.subtotal.toString(),
            discounts: tx.discountTotal.toString(),
            costOfGoodsSold: cogsAmount.toString(),
            expectedSettlement: tx.grandTotal.minus(tx.platformFees).toString(),
            actualSettlement: tx.actualPayout?.toString() ?? null,
            outstandingReceivable: ar?.openItem?.openAmount.toString() ?? null,
            grossProfit: tx.grandTotal.minus(cogsAmount).toString(),
            profitAfterMarketplaceFees: tx.grandTotal.minus(cogsAmount).minus(tx.actualPlatformFees ?? tx.platformFees).toString(),
            profitAfterMarketplaceFeesIsEstimated: tx.actualPlatformFees === null,
            settlementStatus: tx.settlementStatus,
            platformFees: tx.platformFees.toString(),
            actualPlatformFees: tx.actualPlatformFees?.toString() ?? null,
            actualPayout: tx.actualPayout?.toString() ?? null,
            settledAt: tx.settledAt?.toISOString() ?? null,
            settlementJournalEntryId: tx.settlementJournalEntryId,
            settlementEvidenceReference: tx.settlementEvidenceReference,
            feeAccounting: tx.feeSnapshots.map((fee) => ({
                snapshotId: fee.id,
                code: fee.code,
                name: fee.name,
                classification: fee.classification,
                estimatedAmount: fee.estimatedAmount.toString(),
                actualAmount: fee.actualAmount?.toString() ?? null,
                recognitionPolicy: fee.recognitionPolicy,
                recognitionMode: fee.recognitionMode,
                postingStatus: fee.postingStatus === 'POSTED' ? 'POSTED' :
                    fee.postingStatus === 'FAILED' ? 'POSTING_FAILED' :
                    fee.postingStatus === 'REVERSED' ? 'REVERSED' :
                    fee.postingStatus === 'PENDING' ? 'POSTING' :
                    fee.actualAmount !== null ? 'CONFIRMED' :
                    fee.recognitionPolicy === 'AT_SETTLEMENT' && !settlementTriggered ? 'AWAITING_SETTLEMENT' :
                    'ESTIMATED',
                journalEntryId: fee.journalEntryId,
                reversalJournalEntryId: fee.reversalJournalEntryId,
                glAccountCode: fee.glAccountCode,
                offsetAccountCode: fee.offsetAccountCode,
                accountingEventId: fee.accountingEventId,
            })),
            settlementRecords: settlements.map(({ settlement }) => ({
                id: settlement.id,
                settlementNumber: settlement.settlementNumber,
                referenceNumber: settlement.referenceNumber,
                externalStatementId: settlement.externalStatementId,
                evidenceReference: settlement.evidenceReference,
                settlementDate: settlement.settlementDate.toISOString().slice(0, 10),
                grossReceivableAmount: settlement.grossReceivableAmount.toString(),
                deductionTotal: settlement.deductionTotal.toString(),
                netPayout: settlement.netPayout.toString(),
                matchedGrossAmount: settlement.matchedGrossAmount.toString(),
                unmatchedAmount: settlement.unmatchedAmount.toString(),
                status: settlement.status,
                journalEntryId: settlement.journalEntryId,
                bankAccountCode: settlement.treasuryAccount.accountCode,
                bankAccountName: settlement.treasuryAccount.accountName,
                deductions: settlement.deductions.map((item) => ({
                    classification: item.classification,
                    amount: item.amount.toString(),
                    glAccountId: item.glAccountId,
                    glAccountCode: item.glAccountCode,
                    description: item.description,
                })),
            })),
            recordedByUserId: recorded.userId,
            recordedByName: recorded.fullName,
            recordedByEmployeeCode: recorded.employeeCode,
            approvedByUserId: approved.userId,
            approvedByName: approved.fullName,
            approvedByEmployeeCode: approved.employeeCode,
            receivable,
            journals: journals.map((row) => this.mapJournal(row)),
            accountingEvents: [...statusEvents, ...settlementEvents],
        }
    }

    private async goodsIssuesForTransaction(
        transactionId: string,
        packageId: string | null,
    ) {
        return this.prisma.mmGoodsIssue.findMany({
            where: {
                OR: [
                    {
                        sourceDocumentType: EXT_GI_SOURCE,
                        sourceDocumentId: transactionId,
                    },
                    ...(packageId ? [{ packageId }] : []),
                ],
            },
            select: { id: true, status: true },
        })
    }

    private mapJournal(
        row: Prisma.FicoJournalEntryGetPayload<{
            include: {
                lines: {
                    include: {
                        glAccount: {
                            select: {
                                id: true
                                accountCode: true
                                accountName: true
                            }
                        }
                    }
                }
            }
        }>,
    ): SalesOrderJournalSummary {
        const primaryLine =
            row.lines.find((line) => line.debitAmount.gt(0)) ?? row.lines[0]
        const metadata =
            row.metadata &&
            typeof row.metadata === 'object' &&
            !Array.isArray(row.metadata)
                ? (row.metadata as Record<string, unknown>)
                : null
        const lines: SalesOrderJournalLineSummary[] = row.lines.map((line) => ({
            lineNumber: line.lineNumber,
            glAccountId: line.glAccountId,
            accountCode: line.glAccount.accountCode,
            accountName: line.glAccount.accountName,
            debitAmount: line.debitAmount.toString(),
            creditAmount: line.creditAmount.toString(),
            description: line.description,
        }))
        return {
            id: row.id,
            documentNumber: row.documentNumber,
            documentType: row.documentType,
            status: row.status,
            postingDate: row.postingDate.toISOString(),
            currencyCode: row.currencyCode,
            totalAmount: row.totalAmount.toString(),
            description: row.description,
            sourceModule: row.sourceModule,
            idempotencyKey: row.idempotencyKey,
            primaryGlAccountId: primaryLine?.glAccountId ?? null,
            primaryAccountCode: primaryLine?.glAccount.accountCode ?? null,
            lineCount: row.lines.length,
            metadata,
            lines,
        }
    }
}
