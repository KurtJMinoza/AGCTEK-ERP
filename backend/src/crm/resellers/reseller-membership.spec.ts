import { Prisma } from '@prisma/client'
import type { PrismaService } from '../../prisma/prisma.service'
import type { CrmMessagesService } from '../messages/crm-messages.service'
import {
    DEFAULT_MEMBERSHIP_POLICY,
    membershipDecision,
    termEnd,
    type MembershipPolicy,
} from './membership-engine'
import { CrmResellerMembershipService } from './reseller-membership.service'

const d = (iso: string) => new Date(iso)
const peso = (value: string) => new Prisma.Decimal(value)

function policy(overrides: Partial<MembershipPolicy> = {}): MembershipPolicy {
    return { ...DEFAULT_MEMBERSHIP_POLICY, minPurchase: peso('5000'), ...overrides }
}

describe('membership engine', () => {
    it('ends a term on the same calendar day, clamped to the end of a shorter month', () => {
        const yearly = policy({ termMonths: 12 })
        expect(termEnd(yearly, d('2026-12-21T08:00:00Z'))?.toISOString()).toBe('2027-12-21T08:00:00.000Z')
        expect(termEnd(policy({ termMonths: 1 }), d('2026-01-31T00:00:00Z'))?.toISOString()).toBe(
            '2026-02-28T00:00:00.000Z',
        )
    })

    it('defaults to a 12-month volume renewal with a zero minimum', () => {
        expect(DEFAULT_MEMBERSHIP_POLICY.mode).toBe('VOLUME_RENEWAL')
        expect(termEnd(DEFAULT_MEMBERSHIP_POLICY, d('2026-12-21T00:00:00Z'))?.toISOString()).toBe(
            '2027-12-21T00:00:00.000Z',
        )
        expect(
            membershipDecision({
                policy: DEFAULT_MEMBERSHIP_POLICY,
                termEndsAt: d('2027-12-21T00:00:00Z'),
                purchased: peso('0'),
                now: d('2027-12-21T01:00:00Z'),
            }),
        ).toBe('RENEW')
    })

    it('has no term end for lifetime membership', () => {
        expect(termEnd(policy({ mode: 'LIFETIME' }), d('2026-12-21T00:00:00Z'))).toBeNull()
    })

    it('renews when the minimum was bought', () => {
        expect(
            membershipDecision({
                policy: policy(),
                termEndsAt: d('2027-01-01T00:00:00Z'),
                purchased: peso('5000.00'),
                now: d('2027-01-01T01:00:00Z'),
            }),
        ).toBe('RENEW')
    })

    it('waits during the grace period, then expires', () => {
        const input = { policy: policy(), termEndsAt: d('2027-01-01T00:00:00Z'), purchased: peso('4999.99') }
        expect(membershipDecision({ ...input, now: d('2027-01-30T23:00:00Z') })).toBe('WAIT')
        expect(membershipDecision({ ...input, now: d('2027-01-31T00:00:00Z') })).toBe('EXPIRE')
    })

    it('never renews a fixed term, whatever was bought', () => {
        expect(
            membershipDecision({
                policy: policy({ mode: 'FIXED_TERM', graceDays: 0 }),
                termEndsAt: d('2027-01-01T00:00:00Z'),
                purchased: peso('100000'),
                now: d('2027-01-01T00:00:00Z'),
            }),
        ).toBe('EXPIRE')
    })
})

describe('CrmResellerMembershipService.evaluateDue', () => {
    const termEndsAt = d('2027-01-01T00:00:00Z')
    const profile = {
        id: 'profile-1',
        companyId: 'co-1',
        customerId: 'cust-1',
        resellerCode: 'RSL-000001',
        registrationId: 'reg-1',
        activatedAt: d('2026-01-01T00:00:00Z'),
        termStartedAt: d('2026-01-01T00:00:00Z'),
        termEndsAt,
    }

    function harness(orders: Array<{ subtotal: string; discountAmount: string }>, settings = {}) {
        const prisma = {
            crmResellerProgramSettings: {
                findUnique: jest.fn().mockResolvedValue({
                    membershipMode: 'VOLUME_RENEWAL',
                    membershipTermMonths: 12,
                    renewalMinPurchase: peso('5000'),
                    renewalGraceDays: 30,
                    ...settings,
                }),
            },
            crmResellerProfile: {
                findMany: jest.fn().mockResolvedValueOnce([profile]).mockResolvedValue([]),
                updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            },
            sdCustomer: {
                findUnique: jest.fn().mockResolvedValue({ id: 'cust-1', email: null, retailClientId: null }),
            },
            sdSalesOrder: {
                findMany: jest.fn().mockResolvedValue(
                    orders.map((o) => ({ subtotal: peso(o.subtotal), discountAmount: peso(o.discountAmount) })),
                ),
            },
            $transaction: jest.fn(),
        }
        prisma.$transaction.mockImplementation((fn: (tx: unknown) => unknown) => fn(prisma))
        const messages = { recordSystemOn: jest.fn().mockResolvedValue({ count: 1 }) }
        const service = new CrmResellerMembershipService(
            prisma as unknown as PrismaService,
            messages as unknown as CrmMessagesService,
        )
        return { prisma, messages, service }
    }

    it('renews for another term when net purchases reach the minimum', async () => {
        const { service, prisma, messages } = harness([
            { subtotal: '3000.00', discountAmount: '0.00' },
            { subtotal: '2500.00', discountAmount: '500.00' },
        ])
        const counts = await service.evaluateDue(d('2027-01-02T00:00:00Z'))
        expect(counts).toEqual({ renewed: 1, expired: 0, waiting: 0 })
        expect(prisma.crmResellerProfile.updateMany).toHaveBeenCalledWith({
            where: { id: 'profile-1', status: 'ACTIVE', termEndsAt },
            data: { termStartedAt: termEndsAt, termEndsAt: d('2028-01-01T00:00:00Z') },
        })
        expect(messages.recordSystemOn.mock.calls[0][2][0].summary).toContain('PHP 5000.00 bought')
    })

    it('counts only paid, non-package orders in the term window', async () => {
        const { service, prisma } = harness([{ subtotal: '5000.00', discountAmount: '0.00' }])
        await service.evaluateDue(d('2027-01-02T00:00:00Z'))
        const where = prisma.sdSalesOrder.findMany.mock.calls[0][0].where
        expect(where.source).toEqual({ not: 'RESELLER_PACKAGE' })
        expect(where.status).toEqual({ not: 'CANCELLED' })
        expect(where.voidedAt).toBeNull()
        expect(where.createdAt).toEqual({ gte: profile.termStartedAt, lt: d('2027-01-02T00:00:00Z') })
    })

    it('waits during the grace period without changing the profile', async () => {
        const { service, prisma } = harness([{ subtotal: '100.00', discountAmount: '0.00' }])
        const counts = await service.evaluateDue(d('2027-01-10T00:00:00Z'))
        expect(counts).toEqual({ renewed: 0, expired: 0, waiting: 1 })
        expect(prisma.crmResellerProfile.updateMany).not.toHaveBeenCalled()
    })

    it('expires after the grace period with the shortfall as the reason', async () => {
        const { service, prisma, messages } = harness([{ subtotal: '100.00', discountAmount: '0.00' }])
        const now = d('2027-02-15T00:00:00Z')
        const counts = await service.evaluateDue(now)
        expect(counts).toEqual({ renewed: 0, expired: 1, waiting: 0 })
        expect(prisma.crmResellerProfile.updateMany).toHaveBeenCalledWith({
            where: { id: 'profile-1', status: 'ACTIVE', termEndsAt },
            data: {
                status: 'EXPIRED',
                statusReason: 'Membership expired: PHP 100.00 bought, minimum PHP 5000.00',
                statusChangedBy: null,
                statusChangedAt: now,
            },
        })
        expect(messages.recordSystemOn).toHaveBeenCalledWith(
            prisma,
            { resellerRegistrationId: 'reg-1' },
            [expect.objectContaining({ field: 'resellerStatus', from: 'ACTIVE', to: 'EXPIRED' })],
            null,
        )
        // Purchases after the grace period do not rescue the ended term.
        expect(prisma.sdSalesOrder.findMany.mock.calls[0][0].where.createdAt.lt).toEqual(d('2027-01-31T00:00:00Z'))
    })

    it('writes no history when a staff change won the race', async () => {
        const { service, prisma, messages } = harness([])
        prisma.crmResellerProfile.updateMany.mockResolvedValue({ count: 0 })
        await service.evaluateDue(d('2027-02-15T00:00:00Z'))
        expect(messages.recordSystemOn).not.toHaveBeenCalled()
    })
})
