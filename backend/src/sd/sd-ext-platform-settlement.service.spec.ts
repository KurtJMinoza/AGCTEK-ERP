import { Prisma } from '@prisma/client'
import { SdExtPlatformSettlementService } from './sd-ext-platform-settlement.service'

const D = Prisma.Decimal

describe('SdExtPlatformSettlementService', () => {
    it('reverses a settlement through FICO and restores the SD settlement lifecycle for a corrected repost', async () => {
        const updateSettlement = jest.fn().mockResolvedValue({})
        const updateAllocations = jest.fn().mockResolvedValue({ count: 1 })
        const updateFees = jest.fn().mockResolvedValue({ count: 1 })
        const updateTransaction = jest.fn().mockResolvedValue({})
        const prisma: Record<string, unknown> = {
            sdExtPlatformTransaction: {
                findUnique: jest.fn().mockResolvedValue({ id: 'ept-27', companyId: 'company-1', grandTotal: new D('5000'), actualPlatformFees: new D('250'), actualPayout: new D('4750') }),
                update: updateTransaction,
            },
            sdMarketplaceSettlement: {
                findFirst: jest.fn()
                    .mockResolvedValueOnce({ id: 'settlement-27', status: 'POSTED', journalEntryId: 'je-27', reversalJournalEntryId: null, arPaymentId: 'payment-27', deductionTotal: new D('250'), netPayout: new D('4750') })
                    .mockResolvedValueOnce(null),
                findMany: jest.fn().mockResolvedValue([]),
                update: updateSettlement,
            },
            sdMarketplaceSettlementAllocation: { updateMany: updateAllocations },
            sdExternalPlatformTransactionFee: { updateMany: updateFees },
            $transaction: jest.fn(async (callback: (db: unknown) => unknown) => callback(prisma)),
        }
        const reversePayment = jest.fn().mockResolvedValue({ reversalId: 'reversal-je-27', reversalDocumentNumber: 'RV-2026-000099' })
        const service = new SdExtPlatformSettlementService(
            prisma as never,
            { assertAccess: jest.fn() } as never,
            {} as never,
            { reversePayment } as never,
        )

        const result = await service.reverseSettlement('ept-27', 'settlement-27', {
            companyId: 'company-1', reason: 'Correct fee offset accounting', postingDate: '2026-12-09',
        }, { id: 'finance-user' } as never)

        expect(reversePayment).toHaveBeenCalledWith('payment-27', expect.objectContaining({ companyId: 'company-1' }), expect.objectContaining({ id: 'finance-user' }))
        expect(updateSettlement).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'REVERSED', reversalJournalEntryId: 'reversal-je-27' }) }))
        expect(updateAllocations).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'REVERSED' }) }))
        expect(updateFees).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ postingStatus: 'REVERSED', actualAmount: null }) }))
        expect(updateTransaction).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ settlementStatus: 'PENDING', actualPlatformFees: new D('0'), actualPayout: new D('0') }) }))
        expect(result).toEqual(expect.objectContaining({ settlementStatus: 'PENDING', reversalDocumentNumber: 'RV-2026-000099' }))
    })

    it('reverses a legacy posted marketplace receipt attached to a DRAFT settlement summary', async () => {
        const updateSettlement = jest.fn().mockResolvedValue({})
        const updateTransaction = jest.fn().mockResolvedValue({})
        const reversePayment = jest.fn().mockResolvedValue({
            reversalId: 'reversal-je-26',
            reversalDocumentNumber: 'RV-2026-000026',
        })
        const findLegacyPayment = jest.fn().mockResolvedValue({ id: 'payment-26', journalEntryId: 'je-26' })
        const prisma: Record<string, unknown> = {
            sdExtPlatformTransaction: {
                findUnique: jest.fn().mockResolvedValue({
                    id: 'ept-26', companyId: 'company-1', grandTotal: new D('5000'),
                    actualPlatformFees: null, actualPayout: null,
                }),
                update: updateTransaction,
            },
            sdMarketplaceSettlement: {
                findFirst: jest.fn()
                    .mockResolvedValueOnce({
                        id: 'settlement-26', status: 'DRAFT', journalEntryId: null,
                        reversalJournalEntryId: null, arPaymentId: null,
                        deductionTotal: new D('0'), netPayout: new D('5000'),
                        settlementDate: new Date('2026-12-09T00:00:00Z'), postedAt: null,
                        allocations: [],
                    })
                    .mockResolvedValueOnce(null),
                findMany: jest.fn().mockResolvedValue([]),
                update: updateSettlement,
            },
            ficoArPayment: {
                findFirst: findLegacyPayment,
            },
            sdMarketplaceSettlementAllocation: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
            sdExternalPlatformTransactionFee: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
            $transaction: jest.fn(async (callback: (db: unknown) => unknown) => callback(prisma)),
        }
        const service = new SdExtPlatformSettlementService(
            prisma as never,
            { assertAccess: jest.fn() } as never,
            {} as never,
            { reversePayment } as never,
        )

        const result = await service.reverseSettlement('ept-26', 'settlement-26', {
            companyId: 'company-1', reason: 'Reconcile legacy payout',
        }, { id: 'finance-user' } as never)

        expect(findLegacyPayment).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                paymentMethodCode: 'MARKETPLACE_SETTLEMENT',
                journalEntry: { sourceDocumentId: 'settlement-26' },
            }),
        }))
        expect(reversePayment).toHaveBeenCalledWith('payment-26', expect.objectContaining({ companyId: 'company-1' }), expect.anything())
        expect(updateSettlement).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ status: 'REVERSED', reversalJournalEntryId: 'reversal-je-26' }),
        }))
        expect(result).toMatchObject({
            originalJournalEntryId: 'je-26',
            reversalJournalEntryId: 'reversal-je-26',
            settlementStatus: 'PENDING',
        })
    })

    it('rejects a payout that exceeds remaining marketplace AR after confirmation-recognized fees', async () => {
        const transaction = {
            id: 'ept-over-clear',
            companyId: 'company-1',
            status: 'COMPLETED',
            settlementStatus: 'PENDING',
            grandTotal: new D('5000'),
            currency: 'PHP',
            salesSource: { code: 'SHOPEE', name: 'Shopee' },
            shop: null,
            feeSnapshots: [{
                id: 'fee-confirmed',
                code: 'COMMISSION',
                estimatedAmount: new D('500'),
                recognitionPolicy: 'AT_CONFIRMATION',
                postingStatus: 'POSTED',
                settlementDeductible: true,
                offsetDeterminationKey: 'CUSTOMER_RECON',
            }],
            ficoArDocument: {
                customerId: 'marketplace-customer',
                openItem: { id: 'open-item', openAmount: new D('4499') },
            },
        }
        const prisma: Record<string, unknown> = {
            sdExtPlatformTransaction: { findUnique: jest.fn().mockResolvedValue(transaction) },
            sdMarketplaceSettlement: { findUnique: jest.fn().mockResolvedValue(null) },
            ficoArPayment: { findUnique: jest.fn().mockResolvedValue(null) },
        }
        const ar = { postMarketplaceSettlementCollection: jest.fn() }
        const service = new SdExtPlatformSettlementService(
            prisma as never,
            { assertAccess: jest.fn() } as never,
            {} as never,
            ar as never,
        )

        await expect(service.recordSettlement('ept-over-clear', {
            companyId: 'company-1',
            treasuryAccountId: 'bank',
            settlementDate: '2026-12-09',
            settlementAmount: 5000,
            actualPlatformFees: 500,
            actualPayout: 4500,
            idempotencyKey: 'over-clear-once',
        }, undefined)).rejects.toThrow(
            'Payout and deductions cannot clear more than the open marketplace receivable after fees already recognized at confirmation.',
        )
        expect(ar.postMarketplaceSettlementCollection).not.toHaveBeenCalled()
    })

    it('finalizes a draft summary when an exact payout retry finds its posted AR payment', async () => {
        const transaction = {
            id: 'ept-recovery',
            companyId: 'company-1',
            salesSourceId: 'shopee-source',
            status: 'COMPLETED',
            settlementStatus: 'PENDING',
            grandTotal: new D('5000'),
            platformFees: new D('0'),
            actualPlatformFees: null,
            actualPayout: null,
            settledAt: null,
            currency: 'PHP',
            transactionNumber: 'EPT-000026',
            settlementJournalEntryId: null,
            settlementReference: 'PAYOUT-26',
            salesSource: { code: 'SHOPEE', name: 'Shopee' },
            shop: { defaultSettlementTreasuryAccountId: 'bank-26' },
            feeSnapshots: [],
            ficoArDocument: {
                customerId: 'marketplace-customer',
                reconciliationAccountId: 'marketplace-ar',
                openItem: {
                    id: 'open-item-26',
                    openAmount: new D('0'),
                    reconciliationAccountId: 'marketplace-ar',
                },
            },
        }
        const settlement = {
            id: 'settlement-26',
            status: 'DRAFT',
            journalEntryId: null,
            arPaymentId: null,
            grossReceivableAmount: new D('5000'),
            deductionTotal: new D('0'),
            netPayout: new D('5000'),
            treasuryAccountId: 'bank-26',
            settlementDate: new Date('2026-12-09T00:00:00.000Z'),
            referenceNumber: 'PAYOUT-26',
        }
        const updateTransaction = jest.fn().mockResolvedValue({})
        const updateSettlement = jest.fn().mockResolvedValue({ count: 1 })
        const upsertAllocation = jest.fn().mockResolvedValue({})
        const prisma: Record<string, unknown> = {
            sdExtPlatformTransaction: {
                findUnique: jest.fn().mockResolvedValue(transaction),
                update: updateTransaction,
            },
            ficoArPayment: {
                findUnique: jest.fn().mockResolvedValue({
                    id: 'payment-26',
                    status: 'POSTED',
                    paymentMethodCode: 'MARKETPLACE_SETTLEMENT',
                    totalAmount: new D('5000'),
                    allocatedAmount: new D('5000'),
                    unallocatedAmount: new D('0'),
                    journalEntryId: 'payout-je-26',
                    journalEntry: {
                        id: 'payout-je-26',
                        status: 'POSTED',
                        sourceDocumentId: 'settlement-26',
                        sourceDocumentType: 'SD_MARKETPLACE_SETTLEMENT',
                    },
                    allocations: [{
                        openItemId: 'open-item-26',
                        amount: new D('5000'),
                        status: 'CLEARED',
                    }],
                }),
            },
            sdExternalPlatformTransactionFee: { update: jest.fn().mockResolvedValue({}) },
            sdMarketplaceSettlement: {
                findUnique: jest.fn().mockResolvedValue(settlement),
                upsert: jest.fn().mockResolvedValue(settlement),
                updateMany: updateSettlement,
            },
            sdMarketplaceSettlementAllocation: { upsert: upsertAllocation },
            sdMarketplaceSettlementDeduction: { createMany: jest.fn() },
            ficoCompanyAccountingSettings: { findFirst: jest.fn().mockResolvedValue({ chartOfAccountsId: 'coa-1' }) },
            ficoTreasuryAccount: {
                findFirst: jest.fn().mockResolvedValue({
                    id: 'bank-26', glAccountId: 'bank-gl', accountKind: 'BANK', currencyCode: 'PHP',
                }),
            },
            ficoGlAccount: { findFirst: jest.fn(), findUnique: jest.fn() },
            ficoTaxCode: { findFirst: jest.fn() },
            $transaction: jest.fn(async (callback: (db: unknown) => unknown) => callback(prisma)),
        }
        const ar = {
            postMarketplaceSettlementCollection: jest.fn().mockResolvedValue({
                created: false,
                duplicate: true,
                journalEntryId: 'payout-je-26',
                paymentNumber: 'MPS-JE-2026-000002',
                id: 'payment-26',
            }),
        }
        const service = new SdExtPlatformSettlementService(
            prisma as never,
            { assertAccess: jest.fn() } as never,
            { resolveDetermination: jest.fn() } as never,
            ar as never,
        )

        const result = await service.recordSettlement('ept-recovery', {
            companyId: 'company-1',
            settlementDate: '2026-12-09',
            settlementAmount: 5000,
            actualPlatformFees: 0,
            actualPayout: 5000,
            settlementReference: 'PAYOUT-26',
            idempotencyKey: 'confirm-ept-26',
        }, undefined)

        expect(result.settlementStatus).toBe('SETTLED')
        expect(ar.postMarketplaceSettlementCollection).toHaveBeenCalledTimes(1)
        expect(updateSettlement).toHaveBeenCalledWith(expect.objectContaining({
            where: { id: 'settlement-26', status: 'DRAFT' },
            data: expect.objectContaining({
                status: 'POSTED',
                journalEntryId: 'payout-je-26',
                arPaymentId: 'payment-26',
            }),
        }))
        expect(updateTransaction).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ settlementStatus: 'SETTLED' }),
        }))
        expect(upsertAllocation).toHaveBeenCalledWith(expect.objectContaining({
            create: expect.objectContaining({ amount: new D('5000') }),
        }))
    })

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
            shop: { defaultSettlementTreasuryAccountId: 'bank-24' },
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
                offsetAccountId: 'bank-gl',
                offsetDeterminationKey: 'PAYMENT_CLEARING',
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
            paymentReference: string
        }> = []
        const updateFee = jest.fn().mockResolvedValue({})
        const createSettlement = jest.fn(({ create }: { create: Record<string, unknown> }) => Promise.resolve({ ...create, id: 'settlement-24' }))
        const prisma: Record<string, unknown> = {
            sdExtPlatformTransaction: { findUnique: jest.fn().mockResolvedValue(tx), update: jest.fn().mockResolvedValue({}) },
            sdExternalPlatformTransactionFee: { update: updateFee },
            sdMarketplaceSettlement: {
                findUnique: jest.fn().mockResolvedValue(null),
                upsert: createSettlement,
                updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            },
            sdMarketplaceSettlementAllocation: { upsert: jest.fn().mockResolvedValue({}) },
            sdMarketplaceSettlementDeduction: { createMany: jest.fn().mockResolvedValue({ count: 1 }) },
            ficoCompanyAccountingSettings: { findFirst: jest.fn().mockResolvedValue({ chartOfAccountsId: 'coa-1' }) },
            ficoGlAccount: {
                findFirst: jest.fn(async ({ where }: { where?: { id?: string } }) => where?.id === 'bank-gl'
                    ? { id: 'bank-gl' }
                    : { id: 'commission-expense', accountCode: 'MKT-COMM', accountName: 'Marketplace Commission Expense', accountType: 'EXPENSE', isReconciliationAccount: false, accountGroup: { name: 'Marketplace Expense', code: 'MKT_EXP' } }),
                findUnique: jest.fn(({ where }: { where: { id: string } }) => Promise.resolve({ id: where.id, accountCode: where.id })),
            },
            ficoTreasuryAccount: { findFirst: jest.fn().mockResolvedValue({ id: 'bank-24', glAccountId: 'bank-gl', accountCode: 'BANK-01', accountName: 'Operating Bank', accountKind: 'BANK', currencyCode: 'PHP' }) },
            ficoTaxCode: { findFirst: jest.fn() },
            $transaction: jest.fn(async (callback: (db: unknown) => unknown) => callback(prisma)),
        }
        const ar = {
            postMarketplaceSettlementCollection: jest.fn(async (input: {
                allocations: Array<{ openItemId: string; amount: Prisma.Decimal }>
                totalAmount: Prisma.Decimal
                lines: Array<{ glAccountId: string; debit: Prisma.Decimal; credit: Prisma.Decimal }>
                paymentReference: string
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
            settlementDate: '2026-12-07',
            settlementAmount: 20000,
            actualPlatformFees: 1000,
            actualPayout: 19000,
                idempotencyKey: 'confirm-ept-24-once',
            actualDeductions: [{ snapshotId: 'commission-24', classification: 'COMMISSION', amount: 1000 }],
        }, undefined)

        const posting = journalCalls[0]
        expect(posting.allocations).toEqual([{ openItemId: 'open-item-24', amount: expect.objectContaining({ s: 1 }) }])
        expect(posting.totalAmount.toString()).toBe('20000')
        expect(posting.paymentReference).toMatch(/^MPS-EPT-000024-[A-F0-9]{8}$/)
        expect(createSettlement.mock.calls[0][0].create).toEqual(expect.objectContaining({
            externalStatementId: null,
            referenceNumber: expect.stringMatching(/^MPS-EPT-000024-/),
        }))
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

    it('supports partial payout allocation while leaving the remainder open', async () => {
        const tx = {
            id: 'ept-partial', companyId: 'company-1', salesSourceId: 'source', status: 'COMPLETED',
            settlementStatus: 'PENDING', grandTotal: new D('5000'), platformFees: new D('500'),
            actualPlatformFees: null, actualPayout: null, settledAt: null, currency: 'PHP',
            transactionNumber: 'EPT-000026', salesSource: { code: 'SHOPEE', name: 'Shopee' }, shop: null,
            feeSnapshots: [{ id: 'fee-partial', code: 'COMM', name: 'Commission', classification: 'COMMISSION',
                estimatedAmount: new D('500'), actualAmount: null, taxTreatment: 'NONE', taxRate: new D('0'),
                taxAmount: new D('0'), taxCodeId: null, taxCalculationMethod: 'TAX_EXCLUSIVE', glAccountId: null,
                glAccountCode: null, offsetAccountId: null, offsetDeterminationKey: 'CUSTOMER_RECON',
                postingStatus: 'AWAITING_SETTLEMENT', recognitionPolicy: 'AT_SETTLEMENT', settlementDeductible: true }],
            ficoArDocument: { customerId: 'marketplace', reconciliationAccountId: 'ar', openItem: { id: 'open-partial', openAmount: new D('5000'), reconciliationAccountId: 'ar' } },
        }
        const transactionUpdate = jest.fn().mockResolvedValue({})
        const allocation = jest.fn().mockResolvedValue({})
        const prisma: Record<string, unknown> = {
            sdExtPlatformTransaction: { findUnique: jest.fn().mockResolvedValue(tx), update: transactionUpdate },
            sdExternalPlatformTransactionFee: { update: jest.fn().mockResolvedValue({}) },
            sdMarketplaceSettlement: { findUnique: jest.fn().mockResolvedValue(null), upsert: jest.fn(({ create }: { create: Record<string, unknown> }) => Promise.resolve({ ...create, id: 'settlement-partial' })), updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
            sdMarketplaceSettlementAllocation: { upsert: allocation },
            sdMarketplaceSettlementDeduction: { createMany: jest.fn().mockResolvedValue({ count: 1 }) },
            ficoCompanyAccountingSettings: { findFirst: jest.fn().mockResolvedValue({ chartOfAccountsId: 'coa' }) },
            ficoGlAccount: { findFirst: jest.fn().mockResolvedValue({ id: 'expense', accountCode: 'EXP', accountName: 'Marketplace fee', accountType: 'EXPENSE', isReconciliationAccount: false, accountGroup: { name: 'Marketplace Expense', code: 'MKT_EXP' } }), findUnique: jest.fn(({ where }: { where: { id: string } }) => Promise.resolve({ id: where.id, accountCode: where.id })) },
            ficoTreasuryAccount: { findFirst: jest.fn().mockResolvedValue({ id: 'bank', glAccountId: 'bank-gl', accountCode: 'BANK', accountName: 'Bank', accountKind: 'BANK', currencyCode: 'PHP' }) },
            ficoTaxCode: { findFirst: jest.fn() },
            $transaction: jest.fn(async (callback: (db: unknown) => unknown) => callback(prisma)),
        }
        const ar = { postMarketplaceSettlementCollection: jest.fn().mockResolvedValue({ created: true, duplicate: false, journalEntryId: 'partial-je', paymentNumber: 'MP-26', id: 'payment-26' }) }
        const service = new SdExtPlatformSettlementService(prisma as never, { assertAccess: jest.fn() } as never,
            { resolveDetermination: jest.fn().mockResolvedValue({ glAccountId: 'expense', resolution: { debitLines: [{ glAccountId: 'expense' }] } }) } as never, ar as never)
        const result = await service.recordSettlement('ept-partial', {
            companyId: 'company-1', treasuryAccountId: 'bank', settlementDate: '2026-12-09',
            settlementAmount: 2500, actualPlatformFees: 125, actualPayout: 2375,
            actualDeductions: [{ snapshotId: 'fee-partial', classification: 'COMMISSION', amount: 125 }],
            idempotencyKey: 'partial-confirm-26',
        }, undefined)
        expect(result.settlementStatus).toBe('PARTIALLY_SETTLED')
        expect(ar.postMarketplaceSettlementCollection).toHaveBeenCalledWith(expect.objectContaining({
            totalAmount: new D('2500'), allocations: [{ openItemId: 'open-partial', amount: new D('2500') }],
        }))
        expect(transactionUpdate).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ settlementStatus: 'PARTIALLY_SETTLED' }) }))
        expect(allocation).toHaveBeenCalledWith(expect.objectContaining({ create: expect.objectContaining({ amount: new D('2500'), status: 'ALLOCATED' }) }))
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
                upsert: jest.fn(({ create }: { create: Record<string, unknown> }) => Promise.resolve({ ...create, id: 'settlement-22' })),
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
                    currencyCode: 'PHP',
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
