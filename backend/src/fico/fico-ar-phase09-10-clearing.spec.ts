import { BadRequestException } from '@nestjs/common'
import { Decimal } from '@prisma/client/runtime/library'
import { FicoAccountsReceivableService } from './fico-accounts-receivable.service'

describe('FicoAccountsReceivableService Phase 09/10 clearing helpers', () => {
    const service = new FicoAccountsReceivableService(
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
    )

    const assertClearing = (service as any).assertClearingOpenItems.bind(service)

    it('rejects cross-customer clearing pairs', () => {
        expect(() =>
            assertClearing({
                companyId: 'co-1',
                customerId: 'cust-1',
                currencyCode: 'PHP',
                allocations: [
                    {
                        debitOpenItemId: 'd1',
                        creditOpenItemId: 'c1',
                        amount: new Decimal(100),
                    },
                ],
                openItems: [
                    {
                        id: 'd1',
                        companyId: 'co-1',
                        customerId: 'cust-1',
                        direction: 'DEBIT',
                        status: 'OPEN',
                        currencyCode: 'PHP',
                        openAmount: new Decimal(100),
                        reconciliationAccountId: 'ar',
                        document: { status: 'POSTED' },
                    },
                    {
                        id: 'c1',
                        companyId: 'co-1',
                        customerId: 'cust-2',
                        direction: 'CREDIT',
                        status: 'OPEN',
                        currencyCode: 'PHP',
                        openAmount: new Decimal(100),
                        reconciliationAccountId: 'ar',
                        document: { status: 'POSTED' },
                    },
                ],
            }),
        ).toThrow(BadRequestException)
    })

    it('rejects allocation above remaining open amount', () => {
        expect(() =>
            assertClearing({
                companyId: 'co-1',
                customerId: 'cust-1',
                currencyCode: 'PHP',
                allocations: [
                    {
                        debitOpenItemId: 'd1',
                        creditOpenItemId: 'c1',
                        amount: new Decimal(150),
                    },
                ],
                openItems: [
                    {
                        id: 'd1',
                        companyId: 'co-1',
                        customerId: 'cust-1',
                        direction: 'DEBIT',
                        status: 'OPEN',
                        currencyCode: 'PHP',
                        openAmount: new Decimal(100),
                        reconciliationAccountId: 'ar',
                        document: { status: 'POSTED' },
                    },
                    {
                        id: 'c1',
                        companyId: 'co-1',
                        customerId: 'cust-1',
                        direction: 'CREDIT',
                        status: 'OPEN',
                        currencyCode: 'PHP',
                        openAmount: new Decimal(200),
                        reconciliationAccountId: 'adv',
                        document: { status: 'POSTED' },
                    },
                ],
            }),
        ).toThrow(/exceeds an open-item remaining amount/)
    })

    it('accepts invoice + credit memo with available balances', () => {
        expect(() =>
            assertClearing({
                companyId: 'co-1',
                customerId: 'cust-1',
                currencyCode: 'PHP',
                allocations: [
                    {
                        debitOpenItemId: 'd1',
                        creditOpenItemId: 'c1',
                        amount: new Decimal(3000),
                    },
                ],
                openItems: [
                    {
                        id: 'd1',
                        companyId: 'co-1',
                        customerId: 'cust-1',
                        direction: 'DEBIT',
                        status: 'OPEN',
                        currencyCode: 'PHP',
                        openAmount: new Decimal(10000),
                        reconciliationAccountId: 'ar',
                        document: { status: 'POSTED' },
                    },
                    {
                        id: 'c1',
                        companyId: 'co-1',
                        customerId: 'cust-1',
                        direction: 'CREDIT',
                        status: 'OPEN',
                        currencyCode: 'PHP',
                        openAmount: new Decimal(3000),
                        reconciliationAccountId: 'ar',
                        document: { status: 'POSTED' },
                    },
                ],
            }),
        ).not.toThrow()
    })

    it('applyPosCollectionToOpenItem skips when payment already exists', async () => {
        const prisma = {
            ficoArPayment: {
                findUnique: jest.fn().mockResolvedValue({ id: 'pay-1' }),
            },
        }
        const ar = new FicoAccountsReceivableService(
            prisma as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
        )
        const result = await ar.applyPosCollectionToOpenItem({
            companyId: 'co-1',
            collectionId: 'col-1',
            journalEntryId: 'je-1',
            collectedAmount: '4000',
        })
        expect(result.skipped).toBe(true)
        expect(result.duplicate).toBe(true)
        expect(prisma.ficoArPayment.findUnique).toHaveBeenCalled()
    })
})
