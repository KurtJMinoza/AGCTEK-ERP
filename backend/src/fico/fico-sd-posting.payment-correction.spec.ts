import { Prisma } from '@prisma/client'
import { FicoSdPostingService } from './fico-sd-posting.service'

describe('FicoSdPostingService POS payment correction', () => {
    const makeService = () => {
        const prisma = {
            ficoCompanyAccountingSettings: {
                findFirst: jest.fn().mockResolvedValue({
                    chartOfAccountsId: 'coa-1',
                    defaultSalesRevenueAccountId: 'revenue-gl',
                    defaultTaxOutputAccountId: null,
                    defaultReceivableAccountId: 'ar-gl',
                    defaultCashAccountId: 'cash-gl',
                }),
            },
            sdPaymentMethod: {
                findUnique: jest.fn().mockResolvedValue(null),
            },
        }
        const accountResolution = {
            resolveDetermination: jest.fn().mockRejectedValue(new Error('no rule')),
        }
        const treasuryPayment = {
            resolvePaymentAccount: jest.fn().mockImplementation(async ({ paymentMethodCode }: { paymentMethodCode: string }) => ({
                glAccountId: paymentMethodCode === 'CARD' ? 'card-gl' : 'cash-gl',
            })),
        }
        const service = new FicoSdPostingService(
            prisma as never,
            accountResolution as never,
            treasuryPayment as never,
            {} as never,
        )
        return service
    }

    it('reclassifies a mistakenly posted cash payment to AR without revenue lines', async () => {
        const lines = await makeService().resolvePosPaymentCorrectionLines({
            companyId: 'company-1',
            postingDate: new Date('2026-12-04'),
            currencyCode: 'PHP',
            reference: 'POS-000001',
            beforeTenders: [{ method: 'CASH', amount: '10000', status: 'Paid', verificationStatus: 'VERIFIED' }],
            beforeOutstanding: 0,
            afterTenders: [],
            afterOutstanding: 10000,
        })

        expect(lines).toEqual(expect.arrayContaining([
            expect.objectContaining({ glAccountId: 'ar-gl', debit: new Prisma.Decimal(10000) }),
            expect.objectContaining({ glAccountId: 'cash-gl', credit: new Prisma.Decimal(10000) }),
        ]))
        expect(lines.some((line) => line.description.includes('Revenue'))).toBe(false)
        expect(lines.reduce((sum, line) => sum.plus(line.debit), new Prisma.Decimal(0)).toString()).toBe('10000')
        expect(lines.reduce((sum, line) => sum.plus(line.credit), new Prisma.Decimal(0)).toString()).toBe('10000')
    })

    it('moves a split allocation between payment accounts without changing the total', async () => {
        const lines = await makeService().resolvePosPaymentCorrectionLines({
            companyId: 'company-1',
            postingDate: new Date('2026-12-04'),
            currencyCode: 'PHP',
            reference: 'POS-000002',
            beforeTenders: [
                { method: 'CASH', amount: '6000', status: 'Paid', verificationStatus: 'VERIFIED' },
                { method: 'CARD', amount: '4000', status: 'Paid', verificationStatus: 'VERIFIED' },
            ],
            beforeOutstanding: 0,
            afterTenders: [
                { method: 'CASH', amount: '4000' },
                { method: 'CARD', amount: '6000' },
            ],
            afterOutstanding: 0,
        })

        expect(lines).toEqual(expect.arrayContaining([
            expect.objectContaining({ glAccountId: 'cash-gl', credit: new Prisma.Decimal(2000) }),
            expect.objectContaining({ glAccountId: 'card-gl', debit: new Prisma.Decimal(2000) }),
        ]))
        expect(lines.reduce((sum, line) => sum.plus(line.debit), new Prisma.Decimal(0)).eq(
            lines.reduce((sum, line) => sum.plus(line.credit), new Prisma.Decimal(0)),
        )).toBe(true)
    })
})
