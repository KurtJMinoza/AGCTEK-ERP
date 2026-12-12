import { Prisma } from '@prisma/client'
import { FicoAccountsReceivableService } from './fico-accounts-receivable.service'

const D = Prisma.Decimal

describe('FICO marketplace fee journal reversal', () => {
    it('reverses the fee journal and restores its marketplace AR open-item deduction atomically', async () => {
        const fee = {
            id: 'fee-snapshot-1',
            transactionId: 'ept-22',
            companyId: 'company-1',
            recognitionPolicy: 'AT_CONFIRMATION',
            postingStatus: 'POSTED',
            journalEntryId: 'fee-journal-1',
            reversalJournalEntryId: null,
            transaction: { companyId: 'company-1', settlementStatus: 'PENDING' },
        }
        const deduction = {
            id: 'fee-deduction-1',
            amount: new D('600'),
            status: 'APPLIED',
            arDocumentId: 'ar-document-1',
            arDocument: {
                openItem: {
                    id: 'open-item-1',
                    originalAmount: new D('5000'),
                    openAmount: new D('4400'),
                    settledAmount: new D('600'),
                    clearedAt: null,
                },
            },
        }
        const openItemUpdate = jest.fn().mockResolvedValue({})
        const deductionUpdate = jest.fn().mockResolvedValue({})
        const feeSnapshotUpdate = jest.fn().mockResolvedValue({ count: 1 })
        const transactionDb = {
            ficoArMarketplaceFeeDeduction: {
                findUnique: jest.fn()
                    .mockResolvedValueOnce(deduction)
                    .mockResolvedValue({ ...deduction, status: 'REVERSED' }),
                aggregate: jest.fn().mockResolvedValue({ _sum: { amount: new D('600') } }),
                update: deductionUpdate,
            },
            ficoArOpenItem: { update: openItemUpdate },
            sdExternalPlatformTransactionFee: {
                updateMany: feeSnapshotUpdate,
            },
            ficoAccountingAuditLog: { create: jest.fn().mockResolvedValue({}) },
        }
        const reverseEntry = jest.fn(async (
            _journalId: string,
            _dto: unknown,
            _user: unknown,
            options: { afterReverse?: (tx: unknown, result: unknown) => Promise<void> },
        ) => {
            await options.afterReverse?.(transactionDb, {
                original: { id: 'fee-journal-1', documentNumber: 'FEE-1' },
                reversal: { id: 'fee-reversal-1', documentNumber: 'REV-1', postedAt: new Date('2026-12-07T00:00:00Z') },
            })
            return {
                originalId: 'fee-journal-1',
                originalStatus: 'POSTED',
                reversalId: 'fee-reversal-1',
                reversalDocumentNumber: 'REV-1',
                reversalPostedAt: new Date('2026-12-07T00:00:00Z'),
            }
        })
        const prisma = {
            sdExternalPlatformTransactionFee: {
                findFirst: jest.fn().mockResolvedValue(fee),
                findMany: jest.fn().mockResolvedValue([{ id: fee.id, postingStatus: 'POSTED', recognitionPolicy: 'AT_CONFIRMATION' }]),
            },
            $transaction: jest.fn(async (callback: (tx: unknown) => unknown) => callback(transactionDb)),
            ficoArDocument: { findUnique: jest.fn().mockResolvedValue(null) },
        }
        const access = { assertAccess: jest.fn().mockResolvedValue(undefined) }
        const journal = { reverseEntry }
        const service = new FicoAccountsReceivableService(
            prisma as never,
            access as never,
            {} as never,
            {} as never,
            journal as never,
            {} as never,
            {} as never,
            {} as never,
            {} as never,
        )

        const result = await service.reverseExternalPlatformFeeJournal({
            transactionId: 'ept-22',
            snapshotId: fee.id,
            dto: { companyId: 'company-1', reason: 'Marketplace fee was assessed incorrectly' },
            user: { id: 'accountant-1' } as never,
        })

        expect(result).toEqual(expect.objectContaining({
            created: true,
            originalJournalEntryId: 'fee-journal-1',
            reversalJournalEntryId: 'fee-reversal-1',
        }))
        expect(access.assertAccess).toHaveBeenCalledWith({ id: 'accountant-1' }, 'company-1')
        expect(reverseEntry).toHaveBeenCalledWith(
            'fee-journal-1',
            expect.objectContaining({ companyId: 'company-1', reason: 'Marketplace fee was assessed incorrectly' }),
            { id: 'accountant-1' },
            expect.objectContaining({ operationalSourceReversal: true, arSubledgerReversal: true }),
        )
        expect(openItemUpdate).toHaveBeenCalledWith(expect.objectContaining({
            where: { id: 'open-item-1' },
            data: expect.objectContaining({
                openAmount: new D('5000'),
                settledAmount: new D('0'),
                status: 'OPEN',
            }),
        }))
        expect(deductionUpdate).toHaveBeenCalledWith(expect.objectContaining({
            where: { id: 'fee-deduction-1' },
            data: expect.objectContaining({ status: 'REVERSED', reversalJournalEntryId: 'fee-reversal-1' }),
        }))
        expect(feeSnapshotUpdate).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ transactionId: 'ept-22', journalEntryId: 'fee-journal-1' }),
            data: { postingStatus: 'REVERSED', reversalJournalEntryId: 'fee-reversal-1' },
        }))
    })

    it('blocks fee journal reversals once any marketplace payout has started', async () => {
        const prisma = {
            sdExternalPlatformTransactionFee: {
                findFirst: jest.fn().mockResolvedValue({
                    id: 'fee-snapshot-1',
                    transactionId: 'ept-22',
                    companyId: 'company-1',
                    recognitionPolicy: 'AT_CONFIRMATION',
                    postingStatus: 'POSTED',
                    journalEntryId: 'fee-journal-1',
                    reversalJournalEntryId: null,
                    transaction: { companyId: 'company-1', settlementStatus: 'PARTIAL' },
                }),
            },
        }
        const reverseEntry = jest.fn()
        const service = new FicoAccountsReceivableService(
            prisma as never,
            { assertAccess: jest.fn() } as never,
            {} as never,
            {} as never,
            { reverseEntry } as never,
            {} as never,
            {} as never,
            {} as never,
            {} as never,
        )

        await expect(service.reverseExternalPlatformFeeJournal({
            transactionId: 'ept-22',
            snapshotId: 'fee-snapshot-1',
            dto: { companyId: 'company-1', reason: 'Correct the marketplace fee' },
            user: { id: 'accountant-1' } as never,
        })).rejects.toThrow(/after marketplace payout clearing/i)
        expect(reverseEntry).not.toHaveBeenCalled()
    })
})
