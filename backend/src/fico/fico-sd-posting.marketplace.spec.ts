import { FicoSdPostingService } from './fico-sd-posting.service'

describe('FicoSdPostingService marketplace revenue', () => {
    function service() {
        const prisma = {
            ficoCompanyAccountingSettings: {
                findFirst: jest.fn().mockResolvedValue({
                    chartOfAccountsId: 'chart-1',
                    defaultSalesRevenueAccountId: 'revenue-default',
                    defaultTaxOutputAccountId: 'tax-default',
                    defaultReceivableAccountId: 'ar-default',
                    defaultCashAccountId: 'cash-default',
                }),
            },
            sdExtPlatformTransactionLine: {
                findMany: jest.fn().mockResolvedValue([]),
            },
            sdExtPlatformTransaction: {
                findUnique: jest.fn().mockResolvedValue({
                    companyId: 'company-1',
                    salesSource: { code: 'SHOPEE', name: 'Shopee', counterpartyCustomerId: 'marketplace-customer' },
                    shop: null,
                }),
            },
            ficoCustomerCompanyAccount: {
                findUnique: jest.fn().mockResolvedValue({
                    status: 'ACTIVE',
                    postingBlocked: false,
                    reconciliationAccountId: 'marketplace-ar',
                }),
            },
            ficoGlAccount: {
                findFirst: jest.fn().mockResolvedValue({ id: 'marketplace-ar' }),
            },
        }
        const accountResolution = {
            resolveDetermination: jest.fn().mockImplementation(({ transactionKey }: { transactionKey: string }) =>
                Promise.resolve({
                    glAccountId:
                        transactionKey === 'CONTRACT_ASSET'
                            ? 'contract-asset'
                            : transactionKey === 'CUSTOMER_RECON'
                              ? 'marketplace-ar'
                              : 'tax-account',
                    resolution: {
                        debitLines:
                            transactionKey === 'CONTRACT_ASSET' ||
                            transactionKey === 'CUSTOMER_RECON'
                                ? [{ glAccountId: transactionKey === 'CONTRACT_ASSET' ? 'contract-asset' : 'marketplace-ar' }]
                                : [],
                        creditLines: [],
                    },
                }),
            ),
        }
        const revenueResolution = {
            resolveSalesRevenueGlAccountId: jest.fn().mockResolvedValue('sales-revenue'),
        }
        return new FicoSdPostingService(
            prisma as never,
            accountResolution as never,
            {} as never,
            revenueResolution as never,
        )
    }

    const payload = (policy: string) =>
        ({
            eventType: 'ExtPlatformSaleApproved',
            companyId: 'company-1',
            documentId: 'ept-1',
            postingDate: '2026-12-04T00:00:00.000Z',
            currencyCode: 'PHP',
            transactionNumber: 'EPT-000001',
            totalAmount: '10000',
            taxAmount: '0',
            salesSourceCode: 'SHOPEE',
            paymentEntitlementPolicy: policy,
        }) as never

    it('posts conditional marketplace consideration to contract asset, never cash', async () => {
        const lines = await service().resolveFlatLines(payload('CONDITIONAL'))

        expect(lines).toEqual(
            expect.arrayContaining([
                expect.objectContaining({ glAccountId: 'contract-asset', debit: expect.anything() }),
                expect.objectContaining({ glAccountId: 'sales-revenue', credit: expect.anything() }),
            ]),
        )
        expect(lines.some((line) => line.glAccountId === 'cash-default')).toBe(false)
    })

    it('posts unconditional marketplace consideration to marketplace AR', async () => {
        const lines = await service().resolveFlatLines(payload('UNCONDITIONAL_AT_REVENUE'))

        expect(lines).toEqual(
            expect.arrayContaining([
                expect.objectContaining({ glAccountId: 'marketplace-ar', debit: expect.anything() }),
            ]),
        )
        expect(lines.some((line) => line.glAccountId === 'cash-default')).toBe(false)
    })
})
