import { BadRequestException, ConflictException } from '@nestjs/common'
import { FicoTreasurySettlementService } from './fico-treasury-settlement.service'

describe('FicoTreasurySettlementService marketplace payout reconciliation', () => {
    const settlement = {
        id: 'settlement-28',
        companyId: 'company-1',
        status: 'POSTED',
        bankReconciliationStatus: 'PENDING',
        bankStatementLineId: null,
        treasuryAccountId: 'bank-1',
        settlementDate: new Date('2026-12-10T00:00:00.000Z'),
        netPayout: '4750.00',
        journalEntryId: 'journal-28',
        journalEntry: { id: 'journal-28', documentNumber: 'JE-2026-000004', status: 'POSTED' },
        treasuryAccount: { id: 'bank-1', companyId: 'company-1' },
    }
    const line = {
        id: 'statement-line-1',
        companyId: 'company-1',
        status: 'UNMATCHED',
        direction: 'CREDIT',
        amount: '4750.00',
        statementDate: new Date('2026-12-10T00:00:00.000Z'),
        treasuryAccountId: 'bank-1',
        treasuryAccount: { id: 'bank-1' },
    }

    const setup = (overrides: Record<string, unknown> = {}) => {
        const tx = {
            sdMarketplaceSettlement: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
            ficoTreasuryBankStatementLine: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
        }
        const prisma = {
            sdMarketplaceSettlement: { findFirst: jest.fn().mockResolvedValue(settlement) },
            ficoJournalEntry: { findFirst: jest.fn().mockResolvedValue(settlement.journalEntry) },
            ficoTreasuryBankStatementLine: {
                findFirst: jest.fn()
                    .mockResolvedValueOnce(line)
                    .mockResolvedValueOnce(null),
            },
            $transaction: jest.fn(async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx)),
        }
        const access = { assertAccess: jest.fn().mockResolvedValue(undefined) }
        const journal = { postAutomaticJournal: jest.fn() }
        const service = new FicoTreasurySettlementService(
            prisma as never,
            access as never,
            journal as never,
            {} as never,
            {} as never,
        )
        return { service, prisma, tx, journal, ...overrides }
    }

    it('matches a statement credit to the existing payout journal without posting another journal', async () => {
        const { service, tx, journal } = setup()

        const result = await service.matchMarketplacePayoutBankStatement(
            { companyId: 'company-1', settlementId: 'settlement-28', bankStatementLineId: 'statement-line-1' },
            { id: 'finance-user' } as never,
        )

        expect(result).toMatchObject({
            settlementId: 'settlement-28',
            bankStatementLineId: 'statement-line-1',
            journalEntryId: 'journal-28',
            journalDocumentNumber: 'JE-2026-000004',
            duplicate: false,
        })
        expect(tx.sdMarketplaceSettlement.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: { id: 'settlement-28', status: 'POSTED', bankReconciliationStatus: 'PENDING' },
            data: expect.objectContaining({ bankReconciliationStatus: 'RECONCILED', bankStatementLineId: 'statement-line-1' }),
        }))
        expect(tx.ficoTreasuryBankStatementLine.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: { id: 'statement-line-1', companyId: 'company-1', status: 'UNMATCHED' },
            data: { status: 'MATCHED', journalEntryId: 'journal-28' },
        }))
        expect(journal.postAutomaticJournal).not.toHaveBeenCalled()
    })

    it('rejects a bank credit whose cash amount differs from the posted payout', async () => {
        const { service, prisma } = setup()
        prisma.ficoTreasuryBankStatementLine.findFirst.mockReset()
        prisma.ficoTreasuryBankStatementLine.findFirst.mockResolvedValue({ ...line, amount: '4700.00' })

        await expect(service.matchMarketplacePayoutBankStatement(
            { companyId: 'company-1', settlementId: 'settlement-28', bankStatementLineId: 'statement-line-1' },
            { id: 'finance-user' } as never,
        )).rejects.toThrow(BadRequestException)
    })

    it('does not allow a statement line from a different bank account', async () => {
        const { service, prisma } = setup()
        prisma.ficoTreasuryBankStatementLine.findFirst.mockReset()
        prisma.ficoTreasuryBankStatementLine.findFirst.mockResolvedValue({ ...line, treasuryAccountId: 'bank-2' })

        await expect(service.matchMarketplacePayoutBankStatement(
            { companyId: 'company-1', settlementId: 'settlement-28', bankStatementLineId: 'statement-line-1' },
            { id: 'finance-user' } as never,
        )).rejects.toThrow(BadRequestException)
    })

    it('returns idempotently for the same matched line and conflicts on another line', async () => {
        const { service, prisma } = setup()
        prisma.sdMarketplaceSettlement.findFirst.mockResolvedValue({
            ...settlement,
            bankReconciliationStatus: 'RECONCILED',
            bankStatementLineId: 'statement-line-1',
        })
        await expect(service.matchMarketplacePayoutBankStatement(
            { companyId: 'company-1', settlementId: 'settlement-28', bankStatementLineId: 'statement-line-1' },
            { id: 'finance-user' } as never,
        )).resolves.toMatchObject({ duplicate: true })
        await expect(service.matchMarketplacePayoutBankStatement(
            { companyId: 'company-1', settlementId: 'settlement-28', bankStatementLineId: 'statement-line-2' },
            { id: 'finance-user' } as never,
        )).rejects.toThrow(ConflictException)
        expect(prisma.ficoTreasuryBankStatementLine.findFirst).not.toHaveBeenCalled()
    })
})
