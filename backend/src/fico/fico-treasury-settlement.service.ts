import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { Decimal } from '@prisma/client/runtime/library'
import type { AuthRequestUser } from '../auth/auth.decorator'
import { PrismaService } from '../prisma/prisma.service'
import {
    CreateFicoTreasurySettlementDto,
    ImportBankStatementDto,
} from './dto/fico-treasury.dto'
import { FicoAccountResolutionService } from './fico-account-resolution.service'
import { FicoCompanyAccessService } from './fico-company-access.service'
import { FicoJournalService } from './fico-journal.service'
import { FicoTreasuryPaymentResolutionService } from './fico-treasury-payment-resolution.service'

type Actor = AuthRequestUser | undefined

function day(value: Date | string) {
    const date = typeof value === 'string' ? new Date(value) : new Date(value)
    if (Number.isNaN(date.getTime())) {
        throw new BadRequestException('A valid posting date is required.')
    }
    return new Date(
        Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
    )
}

function money(value: Decimal | Prisma.Decimal | number | string) {
    return new Decimal(value?.toString?.() ?? value)
}

@Injectable()
export class FicoTreasurySettlementService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly access: FicoCompanyAccessService,
        private readonly journal: FicoJournalService,
        private readonly paymentResolution: FicoTreasuryPaymentResolutionService,
        private readonly accountResolution: FicoAccountResolutionService,
    ) {}

    async listSettlements(companyId: string, user: Actor) {
        await this.access.assertAccess(user, companyId)
        return this.prisma.ficoTreasurySettlement.findMany({
            where: { companyId },
            include: {
                fromTreasuryAccount: {
                    select: { id: true, accountCode: true, accountName: true },
                },
                toTreasuryAccount: {
                    select: { id: true, accountCode: true, accountName: true },
                },
                journalEntry: {
                    select: { id: true, documentNumber: true, postedAt: true },
                },
            },
            orderBy: [{ postingDate: 'desc' }, { createdAt: 'desc' }],
            take: 200,
        })
    }

    async listBankStatement(companyId: string, treasuryAccountId: string | undefined, user: Actor) {
        await this.access.assertAccess(user, companyId)
        return this.prisma.ficoTreasuryBankStatementLine.findMany({
            where: {
                companyId,
                ...(treasuryAccountId ? { treasuryAccountId } : {}),
            },
            include: {
                treasuryAccount: { select: { accountCode: true, accountName: true } },
                journalEntry: { select: { documentNumber: true } },
            },
            orderBy: [{ statementDate: 'desc' }, { createdAt: 'desc' }],
            take: 500,
        })
    }

    /**
     * Phase 12 — match a bank statement debit to a posted AP payment that used
     * outgoing bank clearing. Posts clearing → main bank once; never re-clears AP.
     */
    async matchApPaymentBankStatement(
        input: {
            companyId: string
            paymentId: string
            bankStatementLineId: string
            treasuryAccountId?: string
        },
        user: Actor,
    ) {
        await this.access.assertAccess(user, input.companyId)
        const payment = await this.prisma.ficoApPayment.findFirst({
            where: { id: input.paymentId, companyId: input.companyId },
        })
        if (!payment) throw new NotFoundException('AP payment not found.')
        if (payment.postingStatus !== 'POSTED' || !payment.journalEntryId) {
            throw new BadRequestException('Only posted AP payments can be bank-reconciled.')
        }
        if (payment.bankReconStatus === 'RECONCILED') {
            return {
                paymentId: payment.id,
                bankStatementLineId: payment.bankStatementLineId,
                duplicate: true,
            }
        }
        if (payment.bankReconStatus !== 'PENDING_RECONCILIATION' || !payment.clearingGlAccountId) {
            throw new BadRequestException(
                'This payment did not use outgoing bank clearing, or is not pending reconciliation.',
            )
        }

        const line = await this.prisma.ficoTreasuryBankStatementLine.findFirst({
            where: { id: input.bankStatementLineId, companyId: input.companyId },
            include: { treasuryAccount: true },
        })
        if (!line) throw new NotFoundException('Bank statement line not found.')
        if (line.status !== 'UNMATCHED') {
            throw new BadRequestException('Bank statement line is already matched.')
        }
        if (line.direction !== 'DEBIT') {
            throw new BadRequestException(
                'Supplier disbursement reconciliation requires a bank debit statement line.',
            )
        }
        if (!money(line.amount).minus(money(payment.netDisbursementAmount)).abs().lte(new Decimal('0.01'))) {
            throw new BadRequestException(
                'Bank statement amount does not match the AP payment net disbursement.',
            )
        }
        if (
            input.treasuryAccountId &&
            line.treasuryAccountId !== input.treasuryAccountId
        ) {
            throw new BadRequestException('Statement line treasury account mismatch.')
        }

        const postingDate = day(line.statementDate)
        const idempotencyKey = `AP_PAYMENT_BANK_RECON:${payment.id}:${line.id}`
        const existingSettlement = await this.prisma.ficoTreasurySettlement.findUnique({
            where: { idempotencyKey },
            select: { id: true, journalEntryId: true },
        })
        if (existingSettlement) {
            return { ...existingSettlement, duplicate: true }
        }

        const journalResult = await this.journal.postAutomaticJournal({
            companyId: input.companyId,
            documentType: 'TREASURY_SETTLEMENT',
            documentDate: postingDate,
            postingDate,
            currencyCode: payment.currencyCode,
            sourceModule: 'TREASURY',
            sourceDocumentType: 'AP_PAYMENT_BANK_RECON',
            sourceDocumentId: idempotencyKey,
            idempotencyKey,
            sourcePostingKey: idempotencyKey,
            description: `AP payment bank clearing ${payment.paymentNumber}`,
            reference: payment.paymentNumber,
            lines: [
                {
                    glAccountId: payment.clearingGlAccountId,
                    debit: money(payment.netDisbursementAmount),
                    credit: new Decimal(0),
                    description: 'Clear outgoing bank clearing',
                },
                {
                    glAccountId: line.treasuryAccount.glAccountId,
                    debit: new Decimal(0),
                    credit: money(payment.netDisbursementAmount),
                    description: 'Main bank account',
                },
            ],
            metadata: {
                apPaymentId: payment.id,
                bankStatementLineId: line.id,
            },
            postImmediately: true,
            postingSource: 'AUTOMATIC',
            actorUserId: user?.id ?? null,
            afterPersist: async (tx, journalEntry) => {
                await tx.ficoTreasurySettlement.create({
                    data: {
                        companyId: input.companyId,
                        settlementNumber: `SET-${journalEntry.documentNumber ?? journalEntry.id}`,
                        settlementType: 'OUTGOING_PAYMENT',
                        status: 'POSTED',
                        journalEntryId: journalEntry.id,
                        toTreasuryAccountId: line.treasuryAccountId,
                        grossAmount: money(payment.netDisbursementAmount),
                        feeAmount: new Decimal(0),
                        netAmount: money(payment.netDisbursementAmount),
                        currencyCode: payment.currencyCode,
                        postingDate,
                        valueDate: postingDate,
                        paymentMethodCode: payment.paymentMethodCode,
                        reference: payment.paymentNumber,
                        idempotencyKey,
                        metadata: {
                            apPaymentId: payment.id,
                            bankStatementLineId: line.id,
                        },
                        createdBy: user?.id ?? null,
                    },
                })
                await tx.ficoTreasuryBankStatementLine.update({
                    where: { id: line.id },
                    data: {
                        status: 'MATCHED',
                        journalEntryId: journalEntry.id,
                    },
                })
                await tx.ficoApPayment.update({
                    where: { id: payment.id },
                    data: {
                        bankReconStatus: 'RECONCILED',
                        bankStatementLineId: line.id,
                        bankClearingJournalEntryId: journalEntry.id,
                        reconciledAt: new Date(),
                        reconciledBy: user?.id ?? null,
                    },
                })
            },
        })

        return {
            paymentId: payment.id,
            bankStatementLineId: line.id,
            journalEntryId: journalResult.journalEntryId,
            documentNumber: journalResult.documentNumber,
            duplicate: journalResult.duplicate,
            created: journalResult.created,
        }
    }

    /**
     * Link an imported bank credit to an already-posted marketplace payout.
     * The payout journal is authoritative and already records cash received;
     * this operation only reconciles the imported statement line and does not
     * post another journal or AR receipt.
     */
    async matchMarketplacePayoutBankStatement(
        input: { companyId: string; settlementId: string; bankStatementLineId: string },
        user: Actor,
    ) {
        await this.access.assertAccess(user, input.companyId)
        const settlement = await this.prisma.sdMarketplaceSettlement.findFirst({
            where: { id: input.settlementId, companyId: input.companyId },
            include: { treasuryAccount: true },
        })
        if (!settlement) throw new NotFoundException('Marketplace payout not found.')
        const payoutJournal = settlement.journalEntryId
            ? await this.prisma.ficoJournalEntry.findFirst({
                  where: { id: settlement.journalEntryId, companyId: input.companyId },
                  select: { id: true, documentNumber: true, status: true },
              })
            : null
        if (settlement.status !== 'POSTED' || !payoutJournal || payoutJournal.status !== 'POSTED') {
            throw new BadRequestException('Only a posted marketplace payout can be reconciled to a bank statement.')
        }
        if (settlement.bankReconciliationStatus === 'RECONCILED') {
            if (settlement.bankStatementLineId === input.bankStatementLineId) {
                return {
                    settlementId: settlement.id,
                    bankStatementLineId: settlement.bankStatementLineId,
                    journalDocumentNumber: payoutJournal.documentNumber,
                    duplicate: true,
                }
            }
            throw new ConflictException('This payout is already reconciled to a different bank statement line.')
        }

        const line = await this.prisma.ficoTreasuryBankStatementLine.findFirst({
            where: { id: input.bankStatementLineId, companyId: input.companyId },
            include: { treasuryAccount: true },
        })
        if (!line) throw new NotFoundException('Bank statement line not found.')
        if (line.status !== 'UNMATCHED') throw new ConflictException('Bank statement line is already matched.')
        if (line.direction !== 'CREDIT') throw new BadRequestException('Marketplace payout reconciliation requires a bank credit statement line.')
        if (line.treasuryAccountId !== settlement.treasuryAccountId) {
            throw new BadRequestException('Statement line must belong to the receiving bank account selected for this payout.')
        }
        if (!money(line.amount).minus(money(settlement.netPayout)).abs().lte(new Decimal('0.01'))) {
            throw new BadRequestException('Bank statement credit must match the actual marketplace cash payout.')
        }
        if (day(line.statementDate).getTime() < day(settlement.settlementDate).getTime()) {
            throw new BadRequestException('Bank statement date cannot be earlier than the marketplace settlement date.')
        }
        const journalLine = await this.prisma.ficoTreasuryBankStatementLine.findFirst({
            where: { journalEntryId: settlement.journalEntryId, id: { not: line.id } },
            select: { id: true },
        })
        if (journalLine) throw new ConflictException('The payout journal is already matched to another bank statement line.')

        const matchedAt = new Date()
        await this.prisma.$transaction(async (tx) => {
            const claim = await tx.sdMarketplaceSettlement.updateMany({
                where: { id: settlement.id, status: 'POSTED', bankReconciliationStatus: 'PENDING' },
                data: {
                    bankStatementLineId: line.id,
                    bankReconciliationStatus: 'RECONCILED',
                    bankReconciledAt: matchedAt,
                    bankReconciledBy: user?.id ?? null,
                },
            })
            if (!claim.count) throw new ConflictException('Payout reconciliation changed while processing; reload the settlement.')
            const lineClaim = await tx.ficoTreasuryBankStatementLine.updateMany({
                where: { id: line.id, companyId: input.companyId, status: 'UNMATCHED' },
                data: { status: 'MATCHED', journalEntryId: settlement.journalEntryId },
            })
            if (!lineClaim.count) throw new ConflictException('Bank statement line was matched by another reconciliation.')
        }, { isolationLevel: 'Serializable' })

        return {
            settlementId: settlement.id,
            bankStatementLineId: line.id,
            journalEntryId: settlement.journalEntryId,
            journalDocumentNumber: payoutJournal.documentNumber,
            reconciledAt: matchedAt,
            duplicate: false,
        }
    }

    async importBankStatement(dto: ImportBankStatementDto, user: Actor) {
        await this.access.assertAccess(user, dto.companyId)
        let imported = 0
        let skipped = 0
        for (const line of dto.lines) {
            const treasury = await this.prisma.ficoTreasuryAccount.findFirst({
                where: { id: line.treasuryAccountId, companyId: dto.companyId },
            })
            if (!treasury) {
                throw new BadRequestException(
                    `Treasury account ${line.treasuryAccountId} is not valid for this company.`,
                )
            }
            try {
                await this.prisma.ficoTreasuryBankStatementLine.create({
                    data: {
                        companyId: dto.companyId,
                        treasuryAccountId: line.treasuryAccountId,
                        statementDate: day(line.statementDate),
                        amount: money(line.amount),
                        direction: line.direction,
                        reference: line.reference ?? null,
                        externalId: line.externalId,
                    },
                })
                imported += 1
            } catch (err: unknown) {
                if (
                    err &&
                    typeof err === 'object' &&
                    'code' in err &&
                    (err as { code: string }).code === 'P2002'
                ) {
                    skipped += 1
                    continue
                }
                throw err
            }
        }
        return { imported, skipped }
    }

    async createSettlement(dto: CreateFicoTreasurySettlementDto, user: Actor) {
        await this.access.assertAccess(user, dto.companyId)
        const postingDate = day(dto.postingDate)
        const valueDate = dto.valueDate ? day(dto.valueDate) : null
        const currencyCode = dto.currencyCode.trim().toUpperCase()
        const gross = money(dto.grossAmount)
        const fee = money(dto.feeAmount ?? 0)
        if (!gross.gt(0)) {
            throw new BadRequestException('Gross amount must be greater than zero.')
        }
        if (fee.gt(gross)) {
            throw new BadRequestException('Fee cannot exceed gross amount.')
        }
        const net = gross.minus(fee)
        const idempotencyKey =
            dto.idempotencyKey?.trim() ??
            `TREASURY_SETTLEMENT:${dto.companyId}:${dto.settlementType}:${dto.postingDate}:${gross}`

        const existing = await this.prisma.ficoTreasurySettlement.findUnique({
            where: { idempotencyKey },
            select: { id: true, journalEntryId: true, settlementNumber: true },
        })
        if (existing) {
            return { ...existing, duplicate: true, created: false }
        }

        const lines = await this.buildSettlementLines({
            dto,
            companyId: dto.companyId,
            postingDate,
            currencyCode,
            gross,
            fee,
            net,
        })

        const journalResult = await this.journal.postAutomaticJournal({
            companyId: dto.companyId,
            documentType: 'TREASURY_SETTLEMENT',
            documentDate: postingDate,
            postingDate,
            currencyCode,
            sourceModule: 'TREASURY',
            sourceDocumentType: dto.settlementType,
            sourceDocumentId: idempotencyKey,
            idempotencyKey,
            sourcePostingKey: idempotencyKey,
            description: `Treasury ${dto.settlementType.replace(/_/g, ' ').toLowerCase()}`,
            reference: dto.reference ?? null,
            lines: lines.map((line) => ({
                glAccountId: line.glAccountId,
                debit: line.debit,
                credit: line.credit,
                description: line.description,
            })),
            metadata: {
                settlementType: dto.settlementType,
                paymentMethodCode: dto.paymentMethodCode ?? null,
                providerCode: dto.providerCode ?? null,
            },
            postImmediately: true,
            postingSource: 'AUTOMATIC',
            actorUserId: user?.id ?? null,
            afterPersist: async (tx, journalEntry) => {
                await tx.ficoTreasurySettlement.create({
                    data: {
                        companyId: dto.companyId,
                        settlementNumber: `SET-${journalEntry.documentNumber ?? journalEntry.id}`,
                        settlementType: dto.settlementType,
                        status: 'POSTED',
                        journalEntryId: journalEntry.id,
                        fromTreasuryAccountId: dto.fromTreasuryAccountId ?? null,
                        toTreasuryAccountId: dto.toTreasuryAccountId ?? null,
                        grossAmount: gross,
                        feeAmount: fee,
                        netAmount: net,
                        currencyCode,
                        postingDate,
                        valueDate,
                        paymentMethodCode: dto.paymentMethodCode?.trim().toUpperCase() ?? null,
                        providerCode: dto.providerCode?.trim().toUpperCase() ?? null,
                        reference: dto.reference ?? null,
                        idempotencyKey,
                        createdBy: user?.id ?? null,
                    },
                })
            },
        })

        return {
            ...journalResult,
            settlementNumber: journalResult.documentNumber
                ? `SET-${journalResult.documentNumber}`
                : undefined,
        }
    }

    private async loadTreasuryGl(
        companyId: string,
        treasuryAccountId: string | undefined,
        role: string,
    ) {
        if (!treasuryAccountId) {
            throw new BadRequestException(`${role} treasury account is required.`)
        }
        const account = await this.prisma.ficoTreasuryAccount.findFirst({
            where: {
                id: treasuryAccountId,
                companyId,
                status: 'ACTIVE',
                postingBlocked: false,
            },
            select: { id: true, glAccountId: true, accountCode: true },
        })
        if (!account) {
            throw new NotFoundException(`${role} treasury account not found or blocked.`)
        }
        return account
    }

    private async resolveKeyAccount(input: {
        companyId: string
        postingDate: Date
        currencyCode: string
        transactionKey: string
        side: 'DEBIT' | 'CREDIT'
        paymentMethodCode?: string | null
    }) {
        const resolved = await this.accountResolution.resolveDetermination({
            companyId: input.companyId,
            sourceModule: 'TREASURY',
            postingDate: input.postingDate,
            currencyCode: input.currencyCode,
            transactionKey: input.transactionKey,
            dimensions: input.paymentMethodCode
                ? { paymentMethodCode: input.paymentMethodCode }
                : {},
        })
        const bucket =
            input.side === 'DEBIT'
                ? resolved.resolution.debitLines
                : resolved.resolution.creditLines
        return bucket[0]?.glAccountId ?? resolved.glAccountId
    }

    private async buildSettlementLines(input: {
        dto: CreateFicoTreasurySettlementDto
        companyId: string
        postingDate: Date
        currencyCode: string
        gross: Decimal
        fee: Decimal
        net: Decimal
    }) {
        const { dto, companyId, postingDate, currencyCode, gross, fee, net } = input
        const method = dto.paymentMethodCode?.trim().toUpperCase() ?? null

        const line = (
            glAccountId: string,
            debit: Decimal,
            credit: Decimal,
            description: string,
        ) => ({ glAccountId, debit, credit, description })

        switch (dto.settlementType) {
            case 'INTERNAL_TRANSFER': {
                const from = await this.loadTreasuryGl(
                    companyId,
                    dto.fromTreasuryAccountId,
                    'Source',
                )
                const to = await this.loadTreasuryGl(
                    companyId,
                    dto.toTreasuryAccountId,
                    'Destination',
                )
                return [
                    line(to.glAccountId, net, new Decimal(0), `Transfer to ${to.accountCode}`),
                    line(from.glAccountId, new Decimal(0), net, `Transfer from ${from.accountCode}`),
                ]
            }
            case 'CASH_DEPOSIT': {
                const from = await this.loadTreasuryGl(
                    companyId,
                    dto.fromTreasuryAccountId,
                    'Cash',
                )
                const to = await this.loadTreasuryGl(companyId, dto.toTreasuryAccountId, 'Bank')
                return [
                    line(to.glAccountId, gross, new Decimal(0), 'Cash deposit to bank'),
                    line(from.glAccountId, new Decimal(0), gross, 'Cash on hand reduction'),
                ]
            }
            case 'CASH_WITHDRAWAL': {
                const from = await this.loadTreasuryGl(
                    companyId,
                    dto.fromTreasuryAccountId,
                    'Bank',
                )
                const to = await this.loadTreasuryGl(companyId, dto.toTreasuryAccountId, 'Cash')
                return [
                    line(to.glAccountId, gross, new Decimal(0), 'Cash withdrawn'),
                    line(from.glAccountId, new Decimal(0), gross, 'Bank disbursement'),
                ]
            }
            case 'CARD_SETTLEMENT':
            case 'EWALLET_SETTLEMENT': {
                const clearing = await this.loadTreasuryGl(
                    companyId,
                    dto.fromTreasuryAccountId,
                    'Clearing',
                )
                const bank = await this.loadTreasuryGl(companyId, dto.toTreasuryAccountId, 'Bank')
                const rows = [
                    line(bank.glAccountId, net, new Decimal(0), 'Settlement to bank (net)'),
                    line(clearing.glAccountId, new Decimal(0), gross, 'Clear outstanding clearing'),
                ]
                if (fee.gt(0)) {
                    const feeAccount = await this.resolveKeyAccount({
                        companyId,
                        postingDate,
                        currencyCode,
                        transactionKey: 'BANK_CHARGES',
                        side: 'DEBIT',
                        paymentMethodCode: method,
                    })
                    rows.unshift(
                        line(feeAccount, fee, new Decimal(0), 'Merchant / provider fee'),
                    )
                }
                return rows
            }
            case 'INCOMING_PAYMENT': {
                const to = dto.toTreasuryAccountId
                    ? await this.loadTreasuryGl(companyId, dto.toTreasuryAccountId, 'Bank')
                    : null
                const debitAccount =
                    to?.glAccountId ??
                    (
                        await this.paymentResolution.resolvePaymentAccount({
                            companyId,
                            paymentMethodCode: method ?? 'BANK_TRANSFER',
                            currencyCode,
                            postingDate,
                            providerCode: dto.providerCode ?? null,
                            side: 'DEBIT',
                        })
                    ).glAccountId
                const creditAccount = await this.resolveKeyAccount({
                    companyId,
                    postingDate,
                    currencyCode,
                    transactionKey: 'PAYMENT_CLEARING',
                    side: 'CREDIT',
                    paymentMethodCode: method,
                })
                return [
                    line(debitAccount, gross, new Decimal(0), 'Incoming payment'),
                    line(creditAccount, new Decimal(0), gross, 'Clear payment clearing'),
                ]
            }
            case 'OUTGOING_PAYMENT': {
                const from = dto.fromTreasuryAccountId
                    ? await this.loadTreasuryGl(companyId, dto.fromTreasuryAccountId, 'Bank')
                    : null
                const creditAccount =
                    from?.glAccountId ??
                    (
                        await this.paymentResolution.resolvePaymentAccount({
                            companyId,
                            paymentMethodCode: method ?? 'BANK_TRANSFER',
                            currencyCode,
                            postingDate,
                            side: 'CREDIT',
                        })
                    ).glAccountId
                const debitAccount = await this.resolveKeyAccount({
                    companyId,
                    postingDate,
                    currencyCode,
                    transactionKey: 'PAYMENT_CLEARING',
                    side: 'DEBIT',
                    paymentMethodCode: method,
                })
                return [
                    line(debitAccount, gross, new Decimal(0), 'Outgoing payment clearing'),
                    line(creditAccount, new Decimal(0), gross, 'Bank disbursement'),
                ]
            }
            default:
                throw new BadRequestException(`Unsupported settlement type ${dto.settlementType}.`)
        }
    }
}
