import { Prisma } from '@prisma/client'
import { SdExtPlatformSettlementService } from './sd-ext-platform-settlement.service'

const D = Prisma.Decimal

describe('SdExtPlatformSettlementService', () => {
    it('clears the full EPT receivable with net cash plus the confirmed commission expense', async () => {
        const tx = {
            id: 'ept-24',
            companyId: 'company-1',
            salesSourceId: 'shopee-source',
            status: 'COMPLETED',
            settlementStatus: 'PENDING',
            paymentStatus: 'UNKNOWN',
            grandTotal: new D('20000'),
            platformFees: new D('1000'),
            actualPlatformFees: null,
            actualPayout: null,
            settledAt: null,
            currency: 'PHP',
            transactionNumber: 'EPT-000024',
            salesSource: { code: 'SHOPEE', name: 'Shopee' },
            feeSnapshots: [{
                id: 'commission-24',
                code: 'COMMISSION',
                name: 'Commission Fee',
                classification: 'COMMISSION',
                estimatedAmount: new D('1000'),
                actualAmount: null,
                taxTreatment: 'NONE',
                taxRate: new D('0'),
                taxAmount: new D('0'),
                taxCodeId: null,
                taxCalculationMethod: 'TAX_EXCLUSIVE',
                glAccountId: null,
                glAccountCode: null,
                offsetAccountId: null,
                offsetDeterminationKey: 'CUSTOMER_RECON',
                postingStatus: 'AWAITING_SETTLEMENT',
                recognitionPolicy: 'AT_SETTLEMENT',
                settlementDeductible: true,
            }],
            ficoArDocument: {
                customerId: 'shopee-marketplace-customer',
                reconciliationAccountId: 'marketplace-ar',
                openItem: {
                    id: 'open-item-24',
                    openAmount: new D('20000'),
                    reconciliationAccountId: 'marketplace-ar',
                },
            },
        }
        const journalCalls: Array<{
            allocations: Array<{ openItemId: string; amount: Prisma.Decimal }>
            totalAmount: Prisma.Decimal
            lines: Array<{ glAccountId: string; debit: Prisma.Decimal; credit: Prisma.Decimal }>
        }> = []
        const updateFee = jest.fn().mockResolvedValue({})
        const prisma: Record<string, unknown> = {
            sdExtPlatformTransaction: { findUnique: jest.fn().mockResolvedValue(tx), update: jest.fn().mockResolvedValue({}) },
            sdExternalPlatformTransactionFee: { update: updateFee },
            sdMarketplaceSettlement: {
                findUnique: jest.fn().mockResolvedValue(null),
                upsert: jest.fn().mockResolvedValue({ id: 'settlement-24' }),
                updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            },
            sdMarketplaceSettlementAllocation: { upsert: jest.fn().mockResolvedValue({}) },
            sdMarketplaceSettlementDeduction: { createMany: jest.fn().mockResolvedValue({ count: 1 }) },
            ficoCompanyAccountingSettings: { findFirst: jest.fn().mockResolvedValue({ chartOfAccountsId: 'coa-1' }) },
            ficoGlAccount: {
                findFirst: jest.fn().mockResolvedValue({ id: 'commission-expense', accountCode: 'MKT-COMM', accountName: 'Marketplace Commission Expense', accountType: 'EXPENSE', isReconciliationAccount: false, accountGroup: { name: 'Marketplace Expense', code: 'MKT_EXP' } }),
                findUnique: jest.fn(({ where }: { where: { id: string } }) => Promise.resolve({ id: where.id, accountCode: where.id })),
            },
            ficoTreasuryAccount: { findFirst: jest.fn().mockResolvedValue({ id: 'bank-24', glAccountId: 'bank-gl', accountCode: 'BANK-01', accountName: 'Operating Bank', accountKind: 'BANK' }) },
            ficoTaxCode: { findFirst: jest.fn() },
            $transaction: jest.fn(async (callback: (db: unknown) => unknown) => callback(prisma)),
        }
        const ar = {
            postMarketplaceSettlementCollection: jest.fn(async (input: {
                allocations: Array<{ openItemId: string; amount: Prisma.Decimal }>
                totalAmount: Prisma.Decimal
                lines: Array<{ glAccountId: string; debit: Prisma.Decimal; credit: Prisma.Decimal }>
            }) => {
                journalCalls.push(input)
                return { created: true, duplicate: false, journalEntryId: 'settlement-je-24', paymentNumber: 'MPS-24', id: 'payment-24' }
            }),
        }
        const service = new SdExtPlatformSettlementService(
            prisma as never,
            { assertAccess: jest.fn() } as never,
            { resolveDetermination: jest.fn().mockResolvedValue({ glAccountId: 'commission-expense', resolution: { debitLines: [{ glAccountId: 'commission-expense' }] } }) } as never,
            ar as never,
        )

        await service.recordSettlement('ept-24', {
            companyId: 'company-1',
            treasuryAccountId: 'bank-24',
            settlementDate: '2026-12-07',
            settlementAmount: 20000,
            actualPlatformFees: 1000,
            actualPayout: 19000,
            settlementReference: 'SHOPEE-SETTLEMENT-24',
            actualDeductions: [{ snapshotId: 'commission-24', classification: 'COMMISSION', amount: 1000 }],
        }, undefined)

        const posting = journalCalls[0]
        expect(posting.allocations).toEqual([{ openItemId: 'open-item-24', amount: expect.objectContaining({ s: 1 }) }])
        expect(posting.totalAmount.toString()).toBe('20000')
        expect(posting.lines.map((line) => [line.glAccountId, line.debit.toString(), line.credit.toString()])).toEqual([
            ['commission-expense', '1000', '0'],
            ['bank-gl', '19000', '0'],
            ['marketplace-ar', '0', '20000'],
        ])
        expect(updateFee).toHaveBeenCalledWith(expect.objectContaining({
            where: { id: 'commission-24' },
            data: expect.objectContaining({ actualAmount: new D('1000'), postingStatus: 'POSTED', journalEntryId: 'settlement-je-24' }),
        }))
    })

    it('posts the actual Shopee payout, itemized fees, and AR clearing without changing customer payment status', async () => {
        const updateTransaction = jest.fn().mockResolvedValue({})
        const createSettlementDeductions = jest.fn().mockResolvedValue({ count: 2 })
        const transaction = {
            id: 'ept-22',
            companyId: 'company-1',
            salesSourceId: 'shopee-source',
            status: 'DELIVERED',
            settlementStatus: 'PENDING',
            paymentStatus: 'UNPAID',
            grandTotal: new D('5000'),
            platformFees: new D('600'),
            actualPlatformFees: null,
            actualPayout: null,
            settledAt: null,
            currency: 'PHP',
            transactionNumber: 'EPT-000022',
            settlementReference: null,
            salesSource: { code: 'SHOPEE', name: 'Shopee' },
            feeSnapshots: [
                {
                    id: 'fee-transaction',
                    code: 'TRANSACTION',
                    name: 'Transaction fee',
                    classification: 'TRANSACTION_FEE',
                    estimatedAmount: new D('350'),
                    actualAmount: null,
                    taxTreatment: 'NONE',
                    taxRate: new D('0'),
                    taxAmount: new D('0'),
                    taxCodeId: null,
                    taxCalculationMethod: 'TAX_EXCLUSIVE',
                    glAccountId: 'transaction-expense',
                    glAccountCode: 'FEE-TRANS',
                    offsetAccountId: null,
                    offsetDeterminationKey: 'CUSTOMER_RECON',
                    postingStatus: 'POSTED',
                    recognitionPolicy: 'AT_CONFIRMATION',
                    settlementDeductible: true,
                },
                {
                    id: 'fee-service',
                    code: 'SERVICE',
                    name: 'Service fee',
                    classification: 'SERVICE_FEE',
                    estimatedAmount: new D('250'),
                    actualAmount: null,
                    taxTreatment: 'NONE',
                    taxRate: new D('0'),
                    taxAmount: new D('0'),
                    taxCodeId: null,
                    taxCalculationMethod: 'TAX_EXCLUSIVE',
                    glAccountId: 'service-expense',
                    glAccountCode: 'FEE-SERVICE',
                    offsetAccountId: null,
                    offsetDeterminationKey: 'CUSTOMER_RECON',
                    postingStatus: 'NOT_POSTED',
                    recognitionPolicy: 'AT_SETTLEMENT',
                    settlementDeductible: true,
                },
            ],
            ficoArDocument: {
                customerId: 'shopee-marketplace-customer',
                reconciliationAccountId: 'marketplace-ar',
                openItem: {
                    id: 'open-item-22',
                    openAmount: new D('4650'),
                    reconciliationAccountId: 'marketplace-ar',
                },
            },
        }
        const updateFee = jest.fn().mockResolvedValue({})
        const prisma: Record<string, unknown> = {
            sdExtPlatformTransaction: {
                findUnique: jest.fn().mockResolvedValue(transaction),
                update: updateTransaction,
            },
            sdExternalPlatformTransactionFee: { update: updateFee },
            sdMarketplaceSettlement: {
                findUnique: jest.fn().mockResolvedValue(null),
                upsert: jest.fn().mockResolvedValue({ id: 'settlement-22' }),
                updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            },
            sdMarketplaceSettlementAllocation: { upsert: jest.fn().mockResolvedValue({}) },
            sdMarketplaceSettlementDeduction: { createMany: createSettlementDeductions },
            ficoCompanyAccountingSettings: {
                findFirst: jest.fn().mockResolvedValue({ chartOfAccountsId: 'coa-1' }),
            },
            ficoGlAccount: {
                findFirst: jest.fn(({ where }: { where: { id: string } }) => Promise.resolve({
                    id: where.id,
                    accountCode: where.id,
                    accountName: 'Marketplace Fee Expense',
                    chartOfAccountsId: 'coa-1',
                    accountType: 'EXPENSE',
                    isReconciliationAccount: false,
                    accountGroup: { name: 'Marketplace Expenses', code: 'MKT_EXP' },
                })),
                findUnique: jest.fn(({ where }: { where: { id: string } }) => Promise.resolve({ id: where.id, accountCode: where.id })),
            },
            ficoTaxCode: { findFirst: jest.fn() },
            ficoTreasuryAccount: {
                findFirst: jest.fn().mockResolvedValue({
                    id: 'bank-1',
                    glAccountId: 'bank-gl',
                    accountCode: 'BANK-1',
                }),
            },
            $transaction: jest.fn(async (callback: (db: unknown) => unknown) => callback(prisma)),
        }
        const ar = {
            postMarketplaceSettlementCollection: jest.fn().mockResolvedValue({
                created: true,
                duplicate: false,
                journalEntryId: 'journal-payout-22',
                paymentNumber: 'MP-REC-22',
                id: 'payment-22',
            }),
        }
        const service = new SdExtPlatformSettlementService(
            prisma as never,
            { assertAccess: jest.fn() } as never,
            { resolveDetermination: jest.fn(({ transactionKey }: { transactionKey: string }) => {
                const glAccountId = transactionKey === 'MARKETPLACE_TRANSACTION_FEE' ? 'transaction-expense' : 'service-expense'
                return Promise.resolve({ glAccountId, resolution: { debitLines: [{ glAccountId }] } })
            }) } as never,
            ar as never,
        )

        const result = await service.recordSettlement(
            'ept-22',
            {
                companyId: 'company-1',
                treasuryAccountId: 'bank-1',
                settlementDate: '2026-12-05',
                settlementAmount: 5000,
                settlementReference: 'SHOPEE-PAYOUT-22',
                settlementEvidenceReference: 'statement-22.pdf',
                actualPlatformFees: 600,
                actualPayout: 4400,
                actualDeductions: [
                    { snapshotId: 'fee-transaction', classification: 'TRANSACTION_FEE', amount: 350 },
                    { snapshotId: 'fee-service', classification: 'SERVICE_FEE', amount: 250 },
                ],
            },
            undefined,
        )

        expect(result).toEqual(expect.objectContaining({
            created: true,
            journalEntryId: 'journal-payout-22',
            settlementStatus: 'SETTLED',
        }))
        const payload = ar.postMarketplaceSettlementCollection.mock.calls[0][0]
        expect(payload.totalAmount.toString()).toBe('4650')
        expect(payload.allocations).toEqual([
            { openItemId: 'open-item-22', amount: expect.objectContaining({ s: 1 }) },
        ])
        expect(payload.lines.map((line: { glAccountId: string; debit: Prisma.Decimal; credit: Prisma.Decimal }) => [
            line.glAccountId,
            line.debit.toString(),
            line.credit.toString(),
        ])).toEqual([
            ['service-expense', '250', '0'],
            ['bank-gl', '4400', '0'],
            ['marketplace-ar', '0', '4650'],
        ])
        expect(updateTransaction).toHaveBeenCalledWith(expect.objectContaining({
            where: { id: 'ept-22' },
            data: expect.objectContaining({
                actualPlatformFees: new D('600'),
                actualPayout: new D('4400'),
                settlementStatus: 'SETTLED',
                settlementEvidenceReference: 'statement-22.pdf',
            }),
        }))
        expect(updateTransaction.mock.calls[0][0].data.paymentStatus).toBeUndefined()
        expect(createSettlementDeductions).toHaveBeenCalledWith(
            expect.objectContaining({ data: expect.arrayContaining([
                expect.objectContaining({ classification: 'TRANSACTION_FEE', amount: new D('350'), glAccountId: 'transaction-expense' }),
                expect.objectContaining({ classification: 'SERVICE_FEE', amount: new D('250'), glAccountId: 'service-expense' }),
            ]) }),
        )
        expect(updateFee).toHaveBeenCalledTimes(2)
    })

    it('blocks payout while a required confirmation-recognized fee posting is incomplete', async () => {
        const transaction = {
            id: 'ept-23',
            companyId: 'company-1',
            salesSourceId: 'shopee-source',
            status: 'DELIVERED',
            settlementStatus: 'PENDING',
            grandTotal: new D('5000'),
            currency: 'PHP',
            salesSource: { code: 'SHOPEE', name: 'Shopee' },
            feeSnapshots: [{
                id: 'fee-23',
                code: 'TRANSACTION',
                name: 'Transaction fee',
                classification: 'TRANSACTION_FEE',
                estimatedAmount: new D('350'),
                taxTreatment: 'NONE',
                taxCodeId: null,
                glAccountId: 'transaction-expense',
                offsetAccountId: null,
                offsetDeterminationKey: 'CUSTOMER_RECON',
                recognitionPolicy: 'AT_CONFIRMATION',
                postingStatus: 'FAILED',
                settlementDeductible: true,
            }],
            ficoArDocument: {
                customerId: 'shopee-marketplace-customer',
                reconciliationAccountId: 'marketplace-ar',
                openItem: { id: 'open-item-23', openAmount: new D('5000'), reconciliationAccountId: 'marketplace-ar' },
            },
        }
        const upsertSettlement = jest.fn()
        const prisma = {
            sdExtPlatformTransaction: { findUnique: jest.fn().mockResolvedValue(transaction) },
            sdMarketplaceSettlement: {
                findUnique: jest.fn().mockResolvedValue(null),
                upsert: upsertSettlement,
            },
        }
        const service = new SdExtPlatformSettlementService(
            prisma as never,
            { assertAccess: jest.fn().mockResolvedValue(undefined) } as never,
            {} as never,
            {} as never,
        )

        await expect(service.recordSettlement('ept-23', {
            companyId: 'company-1',
            treasuryAccountId: 'bank-1',
            settlementDate: '2026-12-05',
            settlementAmount: 5000,
            settlementReference: 'SHOPEE-PAYOUT-23',
            actualPlatformFees: 350,
            actualPayout: 4650,
        }, undefined)).rejects.toThrow(/Retry the fee accounting event before recording payout/i)
        expect(upsertSettlement).not.toHaveBeenCalled()
    })
})
