import { FicoSdPostingService } from './fico-sd-posting.service'

describe('FICO external platform fee posting', () => {
    it('debits the configured fee account and credits marketplace AR once per fee snapshot', async () => {
        const prisma = {
            ficoGlAccount: {
                findFirst: jest.fn(({ where }: { where: { id: string } }) => Promise.resolve({
                    id: where.id,
                    chartOfAccountsId: 'coa-1',
                    accountType: where.id === 'ar-1' ? 'ASSET' : 'EXPENSE',
                    accountName: where.id === 'ar-1' ? 'Marketplace AR' : 'Marketplace Fee Expense',
                    accountGroup: { name: where.id === 'ar-1' ? 'Receivables' : 'Marketplace Expenses', code: where.id === 'ar-1' ? 'AR' : 'MKT_EXP' },
                    status: 'ACTIVE',
                    isPostingAccount: true,
                    allowAutomaticPosting: true,
                    isReconciliationAccount: where.id === 'ar-1',
                    reconciliationType: where.id === 'ar-1' ? 'CUSTOMER' : null,
                })),
            },
            ficoArDocument: {
                findUnique: jest.fn().mockResolvedValue({
                    companyId: 'company-1',
                    reconciliationAccountId: 'ar-1',
                    openItem: { id: 'open-1' },
                }),
            },
            ficoCompanyAccountingSettings: { findUnique: jest.fn().mockResolvedValue({ chartOfAccountsId: 'coa-1', defaultCostOfGoodsSoldAccountId: 'cogs-gl' }) },
            sdExtPlatformTransaction: { findUnique: jest.fn().mockResolvedValue({ currency: 'PHP', salesSource: { code: 'SHOPEE' } }) },
        }
        const accountResolution = { resolveDetermination: jest.fn().mockResolvedValue({ glAccountId: 'fee-expense-1', resolution: { debitLines: [{ glAccountId: 'fee-expense-1' }] } }) }
        const service = new FicoSdPostingService(
            prisma as never,
            accountResolution as never,
            {} as never,
            {} as never,
        )
        const lines = await service.resolveFlatLines({
            eventType: 'ExtPlatformFeesIncurred',
            companyId: 'company-1',
            documentId: 'transaction-1',
            postingDate: '2026-12-05T00:00:00.000Z',
            currencyCode: 'PHP',
            transactionId: 'transaction-1',
            transactionNumber: 'EPT-000022',
            fees: [{
                code: 'TRANSACTION',
                classification: 'TRANSACTION_FEE',
                amount: '350',
                taxAmount: '0',
                debitAccountId: null,
                offsetAccountId: 'ar-1',
                offsetDeterminationKey: 'CUSTOMER_RECON',
                settlementDeductible: true,
            }],
        } as never)

        expect(lines).toHaveLength(2)
        expect(lines.map((line) => [line.glAccountId, line.debit.toString(), line.credit.toString()])).toEqual([
            ['fee-expense-1', '350', '0'],
            ['ar-1', '0', '350'],
        ])
        expect(prisma.ficoArDocument.findUnique).toHaveBeenCalledWith(expect.objectContaining({
            where: { sourceExtPlatformTransactionId: 'transaction-1' },
        }))
    })

    it('accepts AR-labelled customer reconciliation accounts', async () => {
        const prisma = {
            ficoGlAccount: {
                findFirst: jest.fn(({ where }: { where: { id: string } }) => Promise.resolve({
                    id: where.id,
                    chartOfAccountsId: 'coa-1',
                    accountType: where.id === 'ar-1' ? 'ASSET' : 'EXPENSE',
                    accountName: where.id === 'ar-1' ? 'Marketplace AR' : 'Marketplace Fee Expense',
                    accountGroup: { name: where.id === 'ar-1' ? 'Receivables' : 'Marketplace Expenses', code: where.id === 'ar-1' ? 'AR' : 'MKT_EXP' },
                    status: 'ACTIVE',
                    isPostingAccount: true,
                    allowAutomaticPosting: true,
                    isReconciliationAccount: where.id === 'ar-1',
                    reconciliationType: where.id === 'ar-1' ? 'AR' : null,
                })),
            },
            ficoArDocument: {
                findUnique: jest.fn().mockResolvedValue({
                    companyId: 'company-1',
                    reconciliationAccountId: 'ar-1',
                    openItem: { id: 'open-1' },
                }),
            },
            ficoCompanyAccountingSettings: { findUnique: jest.fn().mockResolvedValue({ chartOfAccountsId: 'coa-1', defaultCostOfGoodsSoldAccountId: 'cogs-gl' }) },
            sdExtPlatformTransaction: { findUnique: jest.fn().mockResolvedValue({ currency: 'PHP', salesSource: { code: 'SHOPEE' } }) },
        }
        const accountResolution = { resolveDetermination: jest.fn().mockResolvedValue({ glAccountId: 'fee-expense-1', resolution: { debitLines: [{ glAccountId: 'fee-expense-1' }] } }) }
        const service = new FicoSdPostingService(
            prisma as never,
            accountResolution as never,
            {} as never,
            {} as never,
        )
        const lines = await service.resolveFlatLines({
            eventType: 'ExtPlatformFeesIncurred',
            companyId: 'company-1',
            documentId: 'transaction-1',
            postingDate: '2026-12-05T00:00:00.000Z',
            currencyCode: 'PHP',
            transactionId: 'transaction-1',
            transactionNumber: 'EPT-000022',
            fees: [{
                code: 'SERVICE',
                classification: 'SERVICE_FEE',
                amount: '250',
                taxAmount: '0',
                debitAccountId: null,
                offsetAccountId: 'ar-1',
                offsetDeterminationKey: 'CUSTOMER_RECON',
                settlementDeductible: true,
            }],
        } as never)

        expect(lines).toHaveLength(2)
        expect(lines.map((line) => line.glAccountId)).toEqual(['fee-expense-1', 'ar-1'])
    })

    it('resolves fee expense and clearing accounts through FICO determination', async () => {
        const prisma = {
            ficoGlAccount: {
                findFirst: jest.fn(({ where }: { where: { id: string } }) => Promise.resolve({
                    id: where.id,
                    chartOfAccountsId: 'coa-1',
                    accountType: where.id === 'clearing-1' ? 'ASSET' : 'EXPENSE',
                    accountName: where.id === 'fee-expense-configured' ? 'Marketplace Fee Expense' : 'Marketplace Clearing',
                    accountGroup: { name: 'Marketplace', code: 'MKT' },
                    status: 'ACTIVE',
                    isPostingAccount: true,
                    allowAutomaticPosting: true,
                    isReconciliationAccount: false,
                    reconciliationType: null,
                })),
            },
            ficoArDocument: { findUnique: jest.fn() },
            ficoCompanyAccountingSettings: { findUnique: jest.fn().mockResolvedValue({ chartOfAccountsId: 'coa-1', defaultCostOfGoodsSoldAccountId: 'cogs-gl' }) },
            sdExtPlatformTransaction: { findUnique: jest.fn().mockResolvedValue({ currency: 'PHP', salesSource: { code: 'SHOPEE' } }) },
        }
        const accountResolution = {
            resolveDetermination: jest.fn(({ transactionKey }: { transactionKey: string }) => {
                const glAccountId = transactionKey === 'PAYMENT_CLEARING' ? 'clearing-1' : 'fee-expense-resolved'
                return Promise.resolve({ glAccountId, resolution: { debitLines: [{ glAccountId }] } })
            }),
        }
        const service = new FicoSdPostingService(
            prisma as never,
            accountResolution as never,
            {} as never,
            {} as never,
        )
        const lines = await service.resolveFlatLines({
            eventType: 'ExtPlatformFeesIncurred',
            companyId: 'company-1',
            documentId: 'transaction-1',
            postingDate: '2026-12-05T00:00:00.000Z',
            currencyCode: 'PHP',
            transactionId: 'transaction-1',
            transactionNumber: 'EPT-000023',
            fees: [{
                code: 'COMMISSION',
                classification: 'COMMISSION',
                amount: '400',
                taxAmount: '0',
                debitAccountId: 'legacy-fee-expense',
                offsetAccountId: 'clearing-1',
                offsetDeterminationKey: 'PAYMENT_CLEARING',
                settlementDeductible: true,
            }],
        } as never)

        expect(lines.map((line) => [line.glAccountId, line.debit.toString(), line.credit.toString()])).toEqual([
            ['fee-expense-resolved', '400', '0'],
            ['clearing-1', '0', '400'],
        ])
        expect(accountResolution.resolveDetermination.mock.calls.map(([input]) => input.transactionKey)).toEqual([
            'PAYMENT_CLEARING',
            'MARKETPLACE_COMMISSION',
        ])
        expect(prisma.ficoArDocument.findUnique).not.toHaveBeenCalled()
    })

    it('posts creditable withholding to its tax receivable asset, not a fee expense', async () => {
        const prisma = {
            ficoGlAccount: {
                findFirst: jest.fn(({ where }: { where: { id: string } }) => Promise.resolve({
                    id: where.id,
                    chartOfAccountsId: 'coa-1',
                    accountType: where.id === 'marketplace-ar' || where.id === 'withholding-asset' ? 'ASSET' : 'EXPENSE',
                    accountName: where.id === 'marketplace-ar' ? 'Marketplace AR' : 'Withholding tax receivable',
                    accountGroup: { name: 'Tax assets', code: 'TAX_ASSET' },
                    isReconciliationAccount: where.id === 'marketplace-ar',
                    reconciliationType: where.id === 'marketplace-ar' ? 'CUSTOMER' : null,
                })),
            },
            ficoArDocument: { findUnique: jest.fn().mockResolvedValue({ companyId: 'company-1', reconciliationAccountId: 'marketplace-ar', openItem: { id: 'ar-open-1' } }) },
            ficoCompanyAccountingSettings: { findUnique: jest.fn().mockResolvedValue({ chartOfAccountsId: 'coa-1', defaultCostOfGoodsSoldAccountId: 'cogs' }) },
            ficoTaxCode: { findFirst: jest.fn().mockResolvedValue({ inputTaxGlAccountId: 'input-tax-asset', withholdingReceivableGlAccountId: 'withholding-asset' }) },
            sdExtPlatformTransaction: { findUnique: jest.fn().mockResolvedValue({ currency: 'PHP', salesSource: { code: 'SHOPEE' } }) },
        }
        const accountResolution = { resolveDetermination: jest.fn() }
        const service = new FicoSdPostingService(prisma as never, accountResolution as never, {} as never, {} as never)
        const lines = await service.resolveFlatLines({
            eventType: 'ExtPlatformFeesIncurred', companyId: 'company-1', documentId: 'transaction-1',
            postingDate: '2026-12-05T00:00:00.000Z', currencyCode: 'PHP', transactionId: 'transaction-1', transactionNumber: 'EPT-000024',
            fees: [{ code: 'WHT', classification: 'WITHHOLDING_TAX', amount: '85', taxAmount: '0', taxCodeId: 'tax-wht',
                taxTreatment: 'CREDITABLE_WITHHOLDING_TAX', offsetDeterminationKey: 'CUSTOMER_RECON', settlementDeductible: true }],
        } as never)

        expect(lines.map((line) => [line.glAccountId, line.debit.toString(), line.credit.toString()])).toEqual([
            ['withholding-asset', '85', '0'],
            ['marketplace-ar', '0', '85'],
        ])
        expect(accountResolution.resolveDetermination).not.toHaveBeenCalled()
    })

    it('splits VAT on marketplace fees to the FICO input tax asset account', async () => {
        const prisma = {
            ficoGlAccount: {
                findFirst: jest.fn(({ where }: { where: { id: string } }) => Promise.resolve({
                    id: where.id,
                    chartOfAccountsId: 'coa-1',
                    accountType: where.id === 'marketplace-ar' || where.id === 'input-tax-asset' ? 'ASSET' : 'EXPENSE',
                    accountName: where.id === 'marketplace-ar' ? 'Marketplace AR' : where.id === 'input-tax-asset' ? 'Input tax asset' : 'Marketplace service expense',
                    accountGroup: { name: 'Marketplace', code: 'MKT' },
                    isReconciliationAccount: where.id === 'marketplace-ar',
                    reconciliationType: where.id === 'marketplace-ar' ? 'AR' : null,
                })),
            },
            ficoArDocument: { findUnique: jest.fn().mockResolvedValue({ companyId: 'company-1', reconciliationAccountId: 'marketplace-ar', openItem: { id: 'ar-open-1' } }) },
            ficoCompanyAccountingSettings: { findUnique: jest.fn().mockResolvedValue({ chartOfAccountsId: 'coa-1', defaultCostOfGoodsSoldAccountId: 'cogs' }) },
            ficoTaxCode: { findFirst: jest.fn().mockResolvedValue({ inputTaxGlAccountId: 'input-tax-asset', withholdingReceivableGlAccountId: null }) },
            sdExtPlatformTransaction: { findUnique: jest.fn().mockResolvedValue({ currency: 'PHP', salesSource: { code: 'SHOPEE' } }) },
        }
        const accountResolution = { resolveDetermination: jest.fn().mockResolvedValue({ glAccountId: 'fee-expense', resolution: { debitLines: [{ glAccountId: 'fee-expense' }] } }) }
        const service = new FicoSdPostingService(prisma as never, accountResolution as never, {} as never, {} as never)
        const lines = await service.resolveFlatLines({
            eventType: 'ExtPlatformFeesIncurred', companyId: 'company-1', documentId: 'transaction-1',
            postingDate: '2026-12-05T00:00:00.000Z', currencyCode: 'PHP', transactionId: 'transaction-1', transactionNumber: 'EPT-000024',
            fees: [{ code: 'SERVICE', classification: 'SERVICE_FEE', amount: '112', taxAmount: '12', taxCodeId: 'tax-input',
                taxTreatment: 'VAT_ON_FEE', offsetDeterminationKey: 'CUSTOMER_RECON', settlementDeductible: true }],
        } as never)

        expect(lines.map((line) => [line.glAccountId, line.debit.toString(), line.credit.toString()])).toEqual([
            ['fee-expense', '100', '0'],
            ['input-tax-asset', '12', '0'],
            ['marketplace-ar', '0', '112'],
        ])
    })
})
