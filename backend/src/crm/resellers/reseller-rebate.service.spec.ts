import { Decimal } from '@prisma/client/runtime/library'
import { CrmResellerRebateService } from './reseller-rebate.service'

const earnedAt = new Date('2026-06-15T08:00:00.000Z')

function paidOrder() {
    return {
        id: 'so-1',
        companyId: 'co-1',
        customerId: 'buyer-1',
        currency: 'PHP',
        status: 'COMPLETED',
        paymentStatus: 'Paid',
        voidedAt: null,
        subtotal: new Decimal('5000'),
        discountAmount: new Decimal('0'),
        totalAmount: new Decimal('5600'),
        orderNumber: 'POS-000010',
        createdAt: new Date('2026-06-15T00:00:00.000Z'),
        transactionDate: new Date('2026-06-15T00:00:00.000Z'),
        channel: 'POS',
        shippedAt: null as Date | null,
        deliveredAt: null as Date | null,
        shipToAddressLine1: null as string | null,
        lines: [{ lineTotal: new Decimal('5000') }],
    }
}

const DAY = 24 * 60 * 60 * 1000

function harness(overrides?: {
    order?: Record<string, unknown> | null
    existing?: Record<string, unknown> | null
    referral?: Record<string, unknown> | null
}) {
    const created: Array<Record<string, unknown>> = []
    const prisma = {
        sdSalesOrder: {
            findUnique: jest.fn().mockResolvedValue(
                overrides && 'order' in overrides ? overrides.order : paidOrder(),
            ),
        },
        sdSalesInvoice: { findUnique: jest.fn().mockResolvedValue(null) },
        sdCustomer: { findFirst: jest.fn().mockResolvedValue({ id: 'buyer-1' }) },
        crmCustomerReferral: {
            findUnique: jest.fn().mockResolvedValue(
                overrides && 'referral' in overrides
                    ? overrides.referral
                    : {
                          id: 'ref-1',
                          capturedAt: new Date('2026-06-01T00:00:00.000Z'),
                          recruiterProfileId: 'profile-1',
                          recruiterProfile: {
                              companyId: 'co-1',
                              customerId: 'recruiter-1',
                              status: 'ACTIVE',
                              tier: { rebatePct: new Decimal('2') },
                          },
                      },
            ),
        },
        crmResellerProgramSettings: {
            findUnique: jest.fn().mockResolvedValue({
                rebateBase: 'NET_PRODUCT',
                packageEarnsRebate: false,
                rebateHoldDays: 7,
                rebateMaxMonths: null,
                rebateMaxOrders: null,
            }),
        },
        crmResellerRebate: {
            count: jest.fn().mockResolvedValue(0),
            findUnique: jest.fn().mockResolvedValue(overrides?.existing ?? null),
            findMany: jest.fn(),
            create: jest.fn().mockImplementation(async (args: { data: Record<string, unknown> }) => {
                const row = { id: 'rebate-1', reversedAmount: new Decimal(0), ...args.data }
                created.push(row)
                return row
            }),
            update: jest.fn(),
        },
        crmResellerRebateReversal: { findUnique: jest.fn().mockResolvedValue(null), create: jest.fn() },
        crmResellerRegistration: { findUnique: jest.fn() },
        $transaction: jest.fn(),
    }
    prisma.$transaction.mockImplementation((fn: (tx: typeof prisma) => unknown) => fn(prisma))
    const service = new CrmResellerRebateService(prisma as never, { assertAccess: jest.fn() } as never)
    return { service, prisma, created }
}

describe('CrmResellerRebateService', () => {
    it('accrues 2% of the net product total once the order is paid', async () => {
        const { service, created } = harness()
        const row = await service.accrueForPaidOrder('so-1')
        expect(row).toMatchObject({
            amount: '100.00',
            baseAmount: '5000.00',
            rebatePct: '2.00',
            status: 'PENDING',
            orderNumber: 'POS-000010',
        })
        const stored = created[0] as { earnedAt: Date; payableAt: Date }
        expect(stored.payableAt.getTime() - stored.earnedAt.getTime()).toBe(7 * 24 * 60 * 60 * 1000)
    })

    it('compares the referral with when the sale was taken, not the noon business-day stamp', async () => {
        const referral = (capturedAt: string) => ({
            id: 'ref-1',
            capturedAt: new Date(capturedAt),
            recruiterProfileId: 'profile-1',
            recruiterProfile: {
                companyId: 'co-1',
                customerId: 'recruiter-1',
                status: 'ACTIVE',
                tier: { rebatePct: new Decimal('2') },
            },
        })
        const posOrder = (createdAt: string) => ({
            ...paidOrder(),
            createdAt: new Date(createdAt),
            transactionDate: new Date('2026-06-15T12:00:00.000Z'),
        })

        // Linked 9:00 PM PH, sold 9:30 PM PH the same business day.
        const lateSale = harness({
            referral: referral('2026-06-15T13:00:00.000Z'),
            order: posOrder('2026-06-15T13:30:00.000Z'),
        })
        expect(await lateSale.service.accrueForPaidOrder('so-1')).toMatchObject({
            amount: '100.00',
            purchasedAt: '2026-06-15T12:00:00.000Z',
        })

        // Sold 8:00 AM PH, linked 10:00 AM PH: the sale came first.
        const earlySale = harness({
            referral: referral('2026-06-15T02:00:00.000Z'),
            order: posOrder('2026-06-15T00:00:00.000Z'),
        })
        expect(await earlySale.service.accrueForPaidOrder('so-1')).toBeNull()
    })

    it('earns on a package or upgrade order only when the settings allow it', async () => {
        const packageOrder = { ...paidOrder(), source: 'RESELLER_PACKAGE' }
        const off = harness({ order: packageOrder })
        expect(await off.service.accrueForPaidOrder('so-1')).toBeNull()
        expect(off.prisma.crmResellerRebate.create).not.toHaveBeenCalled()

        const on = harness({ order: packageOrder })
        on.prisma.crmResellerProgramSettings.findUnique.mockResolvedValue({
            rebateBase: 'NET_PRODUCT',
            packageEarnsRebate: true,
            rebateHoldDays: 7,
            rebateMaxMonths: null,
            rebateMaxOrders: null,
        })
        expect(await on.service.accrueForPaidOrder('so-1')).toMatchObject({ amount: '100.00' })
    })

    it('does not accrue an unpaid or unreferred order, and does not accrue twice', async () => {
        const unpaid = harness({ order: { ...paidOrder(), paymentStatus: 'Unpaid' } })
        expect(await unpaid.service.accrueForPaidOrder('so-1')).toBeNull()

        const stranger = harness({ referral: null })
        expect(await stranger.service.accrueForPaidOrder('so-1')).toBeNull()

        const existing = {
            id: 'rebate-1',
            salesOrderId: 'so-1',
            orderNumber: 'POS-000010',
            buyerCustomerId: 'buyer-1',
            rebatePct: new Decimal('2'),
            baseKind: 'NET_PRODUCT',
            baseAmount: new Decimal('5000'),
            amount: new Decimal('100'),
            reversedAmount: new Decimal('0'),
            status: 'PENDING',
            currency: 'PHP',
            purchasedAt: new Date('2026-06-15T00:00:00.000Z'),
            earnedAt,
            payableAt: new Date('2026-06-22T08:00:00.000Z'),
            approvedAt: null,
        }
        const again = harness({ existing })
        const row = await again.service.accrueForPaidOrder('so-1')
        expect(row?.id).toBe('rebate-1')
        expect(again.prisma.crmResellerRebate.create).not.toHaveBeenCalled()
    })

    it('reverses the open rebate on a void and ignores the same void twice', async () => {
        const rebate = {
            id: 'rebate-1',
            salesOrderId: 'so-1',
            orderNumber: 'POS-000010',
            buyerCustomerId: 'buyer-1',
            rebatePct: new Decimal('2'),
            baseKind: 'NET_PRODUCT',
            baseAmount: new Decimal('5000'),
            amount: new Decimal('100'),
            reversedAmount: new Decimal('0'),
            status: 'PENDING',
            currency: 'PHP',
            purchasedAt: new Date('2026-06-15T00:00:00.000Z'),
            earnedAt,
            payableAt: new Date('2026-06-22T00:00:00.000Z'),
            approvedAt: null,
        }
        const { service, prisma } = harness()
        prisma.crmResellerRebate.findUnique.mockResolvedValue(rebate)
        prisma.crmResellerRebate.update.mockImplementation(async (args: { data: { reversedAmount: Decimal; status: string } }) => ({
            ...rebate,
            ...args.data,
        }))

        const reversed = await service.reverse({
            salesOrderId: 'so-1',
            refundBase: null,
            reason: 'POS_VOID',
            idempotencyKey: 'pos-void:so-1',
        })
        expect(reversed).toMatchObject({ status: 'REVERSED', openAmount: '0.00' })

        prisma.crmResellerRebateReversal.findUnique.mockResolvedValue({ id: 'rev-1' })
        prisma.crmResellerRebate.findUnique.mockResolvedValue({
            ...rebate,
            reversedAmount: new Decimal('100'),
            status: 'REVERSED',
        })
        await service.reverse({
            salesOrderId: 'so-1',
            refundBase: null,
            reason: 'POS_VOID',
            idempotencyKey: 'pos-void:so-1',
        })
        expect(prisma.crmResellerRebateReversal.create).toHaveBeenCalledTimes(1)
    })

    it('holds a shipped order until it is delivered', async () => {
        const { service } = harness({
            order: { ...paidOrder(), channel: 'STANDARD', shipToAddressLine1: '12 Rizal St' },
        })
        expect(await service.accrueForPaidOrder('so-1')).toMatchObject({
            status: 'PENDING',
            awaitingDelivery: true,
        })
    })

    describe('releaseDue', () => {
        const now = new Date('2026-07-01T00:00:00.000Z')
        const due = (salesOrder: Record<string, unknown>) => ({
            id: 'rebate-1',
            companyId: 'co-1',
            amount: new Decimal('100'),
            reversedAmount: new Decimal('0'),
            earnedAt,
            salesOrder: { channel: 'POS', shippedAt: null, deliveredAt: null, shipToAddressLine1: null, ...salesOrder },
        })

        it('only releases rebates of active recruiters', async () => {
            const { service, prisma } = harness()
            prisma.crmResellerRebate.findMany.mockResolvedValue([])
            await service.releaseDue(now)
            expect(prisma.crmResellerRebate.findMany).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: expect.objectContaining({ recruiterProfile: { status: 'ACTIVE' } }),
                }),
            )
        })

        it('releases a counter sale once the hold has passed', async () => {
            const { service, prisma } = harness()
            prisma.crmResellerRebate.findMany.mockResolvedValue([due({})])
            expect(await service.releaseDue(now)).toBe(1)
            expect(prisma.crmResellerRebate.update).toHaveBeenCalledWith({
                where: { id: 'rebate-1' },
                data: { status: 'APPROVED', approvedAt: now },
            })
        })

        it('keeps an undelivered shipment on hold and checks again tomorrow', async () => {
            const { service, prisma } = harness()
            prisma.crmResellerRebate.findMany.mockResolvedValue([
                due({ channel: 'STANDARD', shippedAt: new Date('2026-06-16T00:00:00.000Z') }),
            ])
            expect(await service.releaseDue(now)).toBe(0)
            expect(prisma.crmResellerRebate.update).toHaveBeenCalledWith({
                where: { id: 'rebate-1' },
                data: { payableAt: new Date(now.getTime() + DAY) },
            })
        })

        it('runs the hold from the delivery date', async () => {
            const delivered = new Date('2026-06-28T00:00:00.000Z')
            const { service, prisma } = harness()
            prisma.crmResellerRebate.findMany.mockResolvedValue([
                due({ channel: 'ECOMMERCE', shipToAddressLine1: '12 Rizal St', deliveredAt: delivered }),
            ])
            expect(await service.releaseDue(now)).toBe(0)
            expect(prisma.crmResellerRebate.update).toHaveBeenCalledWith({
                where: { id: 'rebate-1' },
                data: { payableAt: new Date(delivered.getTime() + 7 * DAY) },
            })
        })
    })

    it('cancels every unpaid rebate when the recruiter is terminated', async () => {
        const { service, prisma } = harness()
        prisma.crmResellerRebate.findMany.mockResolvedValue([
            { id: 'r-held', amount: new Decimal('100'), reversedAmount: new Decimal('0') },
            { id: 'r-payable', amount: new Decimal('50'), reversedAmount: new Decimal('10') },
        ])
        const result = await service.cancelUnpaidForRecruiter(prisma as never, 'profile-1')
        expect(result).toEqual({ count: 2, amount: '140.00' })
        expect(prisma.crmResellerRebate.findMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: { recruiterProfileId: 'profile-1', status: { in: ['PENDING', 'APPROVED'] } },
            }),
        )
        expect(prisma.crmResellerRebateReversal.create).toHaveBeenCalledWith({
            data: {
                rebateId: 'r-payable',
                amount: new Decimal('40'),
                reason: 'RESELLER_TERMINATED',
                idempotencyKey: 'reseller-terminated:r-payable',
            },
        })
        expect(prisma.crmResellerRebate.update).toHaveBeenCalledWith({
            where: { id: 'r-held' },
            data: { reversedAmount: new Decimal('100'), status: 'REVERSED' },
        })
    })
})
