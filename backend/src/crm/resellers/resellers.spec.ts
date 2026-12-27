import {
    BadRequestException,
    ConflictException,
    ForbiddenException,
} from '@nestjs/common'
import { Prisma } from '@prisma/client'
import type { AuthRequestUser } from '../../auth/auth.decorator'
import type { FicoCompanyAccessService } from '../../fico/fico-company-access.service'
import type { PrismaService } from '../../prisma/prisma.service'
import type { CustomerService } from '../../sd/customer.service'
import type { QuotationMailService } from '../../sd/mail.service'
import type { CrmMessagesService } from '../messages/crm-messages.service'
import { allocateResellerCode } from './reseller-code'
import { CrmResellerProgramService } from './reseller-program.service'
import type { CrmResellerRebateService } from './reseller-rebate.service'
import type { CrmResellerMembershipService } from './reseller-membership.service'
import type { CrmResellerPackageOrdersService } from './reseller-package-orders.service'
import {
    captureCustomerReferral,
    CrmResellerReferralsService,
} from './reseller-referrals.service'
import { CrmResellersService } from './resellers.service'
import type { CreateResellerRegistrationDto } from './dto/reseller.dto'

const approver = { id: 'approver', role: 'admin', userName: 'approver' } as AuthRequestUser
const verifier = { id: 'verifier', role: 'admin', userName: 'verifier' } as AuthRequestUser
const employee = { id: 'employee', role: 'employee', userName: 'employee' } as AuthRequestUser

function registration(overrides: Record<string, unknown> = {}) {
    return {
        id: 'reg-1',
        companyId: 'co-1',
        status: 'PENDING',
        verifiedAt: new Date('2026-12-01T00:00:00Z'),
        verifiedBy: 'verifier',
        customerId: 'cust-1',
        email: 'ana@example.com',
        businessName: 'Ana Shop',
        fullName: 'Ana Reyes',
        mobile: '09171234567',
        recruiterProfileId: null,
        tierId: 'tier-1',
        packageAmount: new Prisma.Decimal('1488.00'),
        discountPct: new Prisma.Decimal('5.00'),
        rebatePct: new Prisma.Decimal('2.00'),
        paymentAmount: new Prisma.Decimal('1488.00'),
        shippingFee: new Prisma.Decimal('0.00'),
        profile: null,
        ...overrides,
    }
}

function resellerPrisma(row = registration()) {
    let code = 0
    let chain = Promise.resolve()
    const prisma = {
        sdCustomer: { findUnique: jest.fn().mockResolvedValue({ id: 'cust-1' }) },
        crmResellerRegistration: {
            findUnique: jest.fn().mockImplementation(async () => row),
            updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        },
        crmResellerProfile: {
            updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            findUnique: jest.fn().mockResolvedValue(null),
            create: jest.fn().mockImplementation(async (args: { data: { resellerCode: string; customerId: string } }) => ({
                id: 'profile-new',
                status: 'ACTIVE',
                ...args.data,
            })),
        },
        crmResellerCodeCounter: {
            update: jest.fn(() => {
                const run = chain.then(() => {
                    code += 1
                    return { lastValue: code }
                })
                chain = run.then(
                    () => undefined,
                    () => undefined,
                )
                return run
            }),
        },
        $executeRaw: jest.fn().mockResolvedValue(1),
        $transaction: jest.fn(),
    }
    prisma.$transaction.mockImplementation((arg: unknown) =>
        typeof arg === 'function' ? (arg as (tx: unknown) => unknown)(prisma) : Promise.all(arg as unknown[]),
    )
    return prisma
}

function resellerService(prisma: ReturnType<typeof resellerPrisma>, mail = { sendQuotationEmail: jest.fn() }) {
    const access = { assertAccess: jest.fn().mockResolvedValue(undefined) }
    const messages = { recordSystemOn: jest.fn().mockResolvedValue({ count: 1 }) }
    const customers = { create: jest.fn() }
    const program = {}
    const rebates = {
        cancelUnpaidForRecruiter: jest.fn().mockResolvedValue({ count: 2, amount: '90.00' }),
    }
    const packageOrders = {
        ensureForRegistration: jest.fn().mockResolvedValue({
            salesOrderId: 'so-1',
            orderNumber: 'SO-000001',
            created: true,
            problem: null,
            fulfillmentWarning: null,
        }),
    }
    const termStartedAt = new Date('2026-12-21T00:00:00Z')
    const termEndsAt = new Date('2027-12-21T00:00:00Z')
    const membership = {
        newTerm: jest.fn().mockResolvedValue({ termStartedAt, termEndsAt }),
        summary: jest.fn().mockResolvedValue(null),
    }
    return {
        mail,
        messages,
        customers,
        rebates,
        access,
        packageOrders,
        membership,
        termEndsAt,
        service: new CrmResellersService(
            prisma as unknown as PrismaService,
            access as unknown as FicoCompanyAccessService,
            program as unknown as CrmResellerProgramService,
            customers as unknown as CustomerService,
            messages as unknown as CrmMessagesService,
            mail as unknown as QuotationMailService,
            rebates as unknown as CrmResellerRebateService,
            packageOrders as unknown as CrmResellerPackageOrdersService,
            membership as unknown as CrmResellerMembershipService,
        ),
    }
}

describe('CrmResellersService.changeStatus', () => {
    function approved(status: string) {
        return registration({
            status: 'APPROVED',
            profile: { id: 'profile-1', resellerCode: 'RSL-000004', customerId: 'cust-1', status },
        })
    }

    function harness(status: string) {
        const prisma = resellerPrisma(approved(status))
        const built = resellerService(prisma)
        jest.spyOn(built.service, 'findOne').mockResolvedValue({} as never)
        return { prisma, ...built }
    }

    it('suspends an active reseller with the reason, who, and when', async () => {
        const { service, prisma, messages, rebates, access } = harness('ACTIVE')
        await service.changeStatus('reg-1', 'SUSPENDED', 'Unpaid balance', approver)
        expect(access.assertAccess).toHaveBeenCalledWith(approver, 'co-1')
        expect(prisma.crmResellerProfile.updateMany).toHaveBeenCalledWith({
            where: { id: 'profile-1', status: 'ACTIVE' },
            data: expect.objectContaining({
                status: 'SUSPENDED',
                statusReason: 'Unpaid balance',
                statusChangedBy: 'approver',
                statusChangedAt: expect.any(Date),
            }),
        })
        expect(rebates.cancelUnpaidForRecruiter).not.toHaveBeenCalled()
        expect(messages.recordSystemOn).toHaveBeenCalledWith(
            prisma,
            { resellerRegistrationId: 'reg-1' },
            [expect.objectContaining({ field: 'resellerStatus', from: 'ACTIVE', to: 'SUSPENDED' })],
            'approver',
        )
    })

    it('reactivates only a suspended reseller', async () => {
        const { service, prisma } = harness('SUSPENDED')
        await service.changeStatus('reg-1', 'ACTIVE', 'Balance settled', approver)
        expect(prisma.crmResellerProfile.updateMany).toHaveBeenCalledWith(
            expect.objectContaining({ where: { id: 'profile-1', status: 'SUSPENDED' } }),
        )
    })

    it('terminates and cancels unpaid rebates in the same transaction', async () => {
        const { service, prisma, rebates, messages } = harness('SUSPENDED')
        await service.changeStatus('reg-1', 'TERMINATED', 'Fraud', approver)
        expect(rebates.cancelUnpaidForRecruiter).toHaveBeenCalledWith(prisma, 'profile-1')
        const [, , [change]] = messages.recordSystemOn.mock.calls[0]
        expect(change.summary).toContain('2 unpaid rebates cancelled, PHP 90.00')
    })

    it('treats termination as final', async () => {
        const { service, prisma } = harness('TERMINATED')
        await expect(service.changeStatus('reg-1', 'ACTIVE', 'Mistake', approver)).rejects.toBeInstanceOf(
            ConflictException,
        )
        await expect(service.changeStatus('reg-1', 'SUSPENDED', 'Mistake', approver)).rejects.toBeInstanceOf(
            ConflictException,
        )
        expect(prisma.crmResellerProfile.updateMany).not.toHaveBeenCalled()
    })

    it('starts a new membership term when reactivating an expired reseller', async () => {
        const { service, prisma, membership, termEndsAt } = harness('EXPIRED')
        await service.changeStatus('reg-1', 'ACTIVE', 'Renewed by staff', approver)
        expect(membership.newTerm).toHaveBeenCalledWith(prisma, 'co-1', expect.any(Date))
        expect(prisma.crmResellerProfile.updateMany).toHaveBeenCalledWith({
            where: { id: 'profile-1', status: 'EXPIRED' },
            data: expect.objectContaining({ status: 'ACTIVE', termEndsAt }),
        })
    })

    it('keeps the term when reactivating a suspended reseller', async () => {
        const { service, membership } = harness('SUSPENDED')
        await service.changeStatus('reg-1', 'ACTIVE', 'Balance settled', approver)
        expect(membership.newTerm).not.toHaveBeenCalled()
    })

    it('does not suspend an expired reseller', async () => {
        const { service } = harness('EXPIRED')
        await expect(service.changeStatus('reg-1', 'SUSPENDED', 'x', approver)).rejects.toThrow(
            'An expired reseller cannot be suspended',
        )
    })

    it('changes nothing when the reseller already has that status', async () => {
        const { service, prisma } = harness('ACTIVE')
        await service.changeStatus('reg-1', 'ACTIVE', 'Again', approver)
        expect(prisma.crmResellerProfile.updateMany).not.toHaveBeenCalled()
    })

    it('refuses a registration that was never approved', async () => {
        const prisma = resellerPrisma(registration())
        const { service } = resellerService(prisma)
        await expect(service.changeStatus('reg-1', 'SUSPENDED', 'x', approver)).rejects.toBeInstanceOf(
            ConflictException,
        )
    })

    it('refuses when someone else changed the status first', async () => {
        const { service, prisma, rebates } = harness('ACTIVE')
        prisma.crmResellerProfile.updateMany.mockResolvedValueOnce({ count: 0 })
        await expect(service.changeStatus('reg-1', 'TERMINATED', 'Fraud', approver)).rejects.toThrow(
            'Reseller changed concurrently',
        )
        expect(rebates.cancelUnpaidForRecruiter).not.toHaveBeenCalled()
    })
})

describe('CrmResellersService.approve', () => {
    it('is idempotent once the registration is already approved', async () => {
        const prisma = resellerPrisma(
            registration({
                status: 'APPROVED',
                profile: { id: 'profile-1', resellerCode: 'RSL-000004', customerId: 'cust-1', status: 'ACTIVE' },
            }),
        )
        const { service, mail } = resellerService(prisma)
        const result = await service.approve('reg-1', approver)
        expect(result.alreadyApproved).toBe(true)
        expect(result.profile).toEqual(expect.objectContaining({ resellerCode: 'RSL-000004' }))
        expect(prisma.$executeRaw).not.toHaveBeenCalled()
        expect(mail.sendQuotationEmail).not.toHaveBeenCalled()
    })

    it('blocks approval when payment has not been verified', async () => {
        const prisma = resellerPrisma(registration({ verifiedAt: null, verifiedBy: null }))
        const { service } = resellerService(prisma)
        await expect(service.approve('reg-1', approver)).rejects.toBeInstanceOf(BadRequestException)
        expect(prisma.$transaction).not.toHaveBeenCalled()
    })

    it('blocks approval when the approver verified the payment', async () => {
        const prisma = resellerPrisma(registration({ verifiedBy: approver.id }))
        const { service } = resellerService(prisma)
        await expect(service.approve('reg-1', approver)).rejects.toBeInstanceOf(ForbiddenException)
        expect(prisma.crmResellerProfile.create).not.toHaveBeenCalled()
    })

    it('rolls the approval back when creating the profile fails', async () => {
        const prisma = resellerPrisma()
        prisma.crmResellerProfile.create.mockRejectedValue(new Error('profile failed'))
        let committed = false
        prisma.$transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => {
            try {
                const result = await fn(prisma)
                committed = true
                return result
            } catch (error) {
                committed = false
                throw error
            }
        })
        const { service } = resellerService(prisma)
        await expect(service.approve('reg-1', approver)).rejects.toThrow('profile failed')
        expect(committed).toBe(false)
        expect(prisma.crmResellerRegistration.updateMany).not.toHaveBeenCalled()
    })

    it('keeps the approval when the welcome email fails', async () => {
        const prisma = resellerPrisma()
        const mail = { sendQuotationEmail: jest.fn().mockRejectedValue(new Error('smtp down')) }
        const { service, messages } = resellerService(prisma, mail)
        const result = await service.approve('reg-1', approver)
        expect(result.alreadyApproved).toBe(false)
        expect(result.profile).toEqual(expect.objectContaining({ resellerCode: 'RSL-000001' }))
        expect(result.welcomeEmail).toEqual(expect.objectContaining({ sent: false }))
        expect(messages.recordSystemOn).toHaveBeenCalledWith(
            prisma,
            { resellerRegistrationId: 'reg-1' },
            [expect.objectContaining({ field: 'welcomeEmail' })],
            approver.id,
        )
    })

    it('starts the first membership term and sells the package after approval', async () => {
        const prisma = resellerPrisma()
        const { service, packageOrders, termEndsAt } = resellerService(prisma, {
            sendQuotationEmail: jest.fn().mockResolvedValue({ sent: true, messageId: 'm-1' }),
        })
        const result = await service.approve('reg-1', approver)
        expect(prisma.crmResellerProfile.create).toHaveBeenCalledWith({
            data: expect.objectContaining({ status: 'ACTIVE', termEndsAt }),
        })
        expect(packageOrders.ensureForRegistration).toHaveBeenCalledWith('reg-1', approver.id)
        expect(result.alreadyApproved).toBe(false)
        expect('packageOrder' in result && result.packageOrder).toEqual(
            expect.objectContaining({ orderNumber: 'SO-000001' }),
        )
    })

    it('keeps the approval when the package order cannot be created yet', async () => {
        const prisma = resellerPrisma()
        const { service, packageOrders } = resellerService(prisma, {
            sendQuotationEmail: jest.fn().mockResolvedValue({ sent: true, messageId: 'm-1' }),
        })
        packageOrders.ensureForRegistration.mockResolvedValueOnce({
            salesOrderId: null,
            orderNumber: null,
            created: false,
            problem: 'Tier Starter has no package product',
            fulfillmentWarning: null,
        })
        const result = await service.approve('reg-1', approver)
        expect(result.alreadyApproved).toBe(false)
        expect(prisma.crmResellerRegistration.updateMany).toHaveBeenCalledWith(
            expect.objectContaining({ data: expect.objectContaining({ status: 'APPROVED' }) }),
        )
        expect('packageOrder' in result && result.packageOrder).toEqual(
            expect.objectContaining({ problem: 'Tier Starter has no package product' }),
        )
    })

    it('allocates distinct reseller codes under concurrent approvals', async () => {
        let chain = Promise.resolve()
        let last = 0
        const tx = {
            $executeRaw: jest.fn().mockResolvedValue(1),
            crmResellerCodeCounter: {
                update: jest.fn(() => {
                    const run = chain.then(() => {
                        last += 1
                        return { lastValue: last }
                    })
                    chain = run.then(
                        () => undefined,
                        () => undefined,
                    )
                    return run
                }),
            },
        }
        const codes = await Promise.all([
            allocateResellerCode(tx as unknown as Prisma.TransactionClient, 'co-1'),
            allocateResellerCode(tx as unknown as Prisma.TransactionClient, 'co-1'),
        ])
        expect(codes.sort()).toEqual(['RSL-000001', 'RSL-000002'])
    })
})

describe('customer referrals', () => {
    function referralPrisma() {
        const prisma = {
            sdCustomer: { findUnique: jest.fn().mockResolvedValue({ id: 'cust-1' }) },
            crmResellerProfile: { findUnique: jest.fn() },
            crmCustomerReferral: {
                findUnique: jest.fn().mockResolvedValue(null),
                create: jest.fn().mockImplementation(async (args: { data: object }) => ({ id: 'ref-1', ...args.data })),
                update: jest.fn().mockImplementation(async (args: { data: object }) => ({ id: 'ref-1', ...args.data })),
            },
            crmMessage: { create: jest.fn().mockResolvedValue({ id: 'msg-1' }) },
            $transaction: jest.fn(),
        }
        prisma.$transaction.mockImplementation((fn: (tx: typeof prisma) => unknown) => fn(prisma))
        return prisma
    }

    const activeProfile = {
        id: 'profile-1',
        companyId: 'co-1',
        customerId: 'recruiter',
        resellerCode: 'RSL-000001',
        status: 'ACTIVE',
    }

    it('rejects a self-referral', async () => {
        const prisma = referralPrisma()
        prisma.crmResellerProfile.findUnique.mockResolvedValue({ ...activeProfile, customerId: 'cust-1' })
        const service = new CrmResellerReferralsService(
            prisma as unknown as PrismaService,
            { assertAccess: jest.fn() } as unknown as FicoCompanyAccessService,
            { recordSystemOn: jest.fn() } as unknown as CrmMessagesService,
        )
        await expect(
            service.put('cust-1', { companyId: 'co-1', resellerCode: 'RSL-000001' }, employee),
        ).rejects.toBeInstanceOf(BadRequestException)
        expect(prisma.crmCustomerReferral.create).not.toHaveBeenCalled()
    })

    it('keeps a single recruiter per customer', async () => {
        const tx = referralPrisma()
        tx.crmResellerProfile.findUnique.mockResolvedValue(activeProfile)
        tx.crmCustomerReferral.findUnique.mockResolvedValue({
            id: 'ref-1',
            recruiterProfileId: 'someone-else',
            companyId: 'co-1',
            customerId: 'cust-1',
        })
        await expect(
            captureCustomerReferral(tx as unknown as Prisma.TransactionClient, {
                customerId: 'cust-1',
                recruiterProfileId: 'profile-1',
                source: 'LEAD_CONVERSION',
                capturedBy: 'user-1',
            }),
        ).rejects.toBeInstanceOf(ConflictException)
    })

    it('refuses a non-admin change to an existing referral', async () => {
        const prisma = referralPrisma()
        prisma.crmResellerProfile.findUnique.mockResolvedValue(activeProfile)
        prisma.crmCustomerReferral.findUnique.mockResolvedValue({
            id: 'ref-1',
            recruiterProfileId: 'other-profile',
            companyId: 'co-1',
            customerId: 'cust-1',
        })
        const service = new CrmResellerReferralsService(
            prisma as unknown as PrismaService,
            { assertAccess: jest.fn() } as unknown as FicoCompanyAccessService,
            { recordSystemOn: jest.fn() } as unknown as CrmMessagesService,
        )
        await expect(
            service.put(
                'cust-1',
                { companyId: 'co-1', resellerCode: 'RSL-000001', override: true },
                employee,
            ),
        ).rejects.toBeInstanceOf(ForbiddenException)
        expect(prisma.crmCustomerReferral.update).not.toHaveBeenCalled()
    })

    it('lets an admin replace a referral and audits the change', async () => {
        const prisma = referralPrisma()
        prisma.crmResellerProfile.findUnique.mockResolvedValue(activeProfile)
        prisma.crmCustomerReferral.findUnique.mockResolvedValue({
            id: 'ref-1',
            recruiterProfileId: 'other-profile',
            companyId: 'co-1',
            customerId: 'cust-1',
        })
        const messages = { recordSystemOn: jest.fn().mockResolvedValue({ count: 1 }) }
        const service = new CrmResellerReferralsService(
            prisma as unknown as PrismaService,
            { assertAccess: jest.fn() } as unknown as FicoCompanyAccessService,
            messages as unknown as CrmMessagesService,
        )
        await service.put(
            'cust-1',
            { companyId: 'co-1', resellerCode: 'RSL-000001', override: true },
            approver,
        )
        expect(prisma.crmCustomerReferral.update).toHaveBeenCalledWith(
            expect.objectContaining({
                data: expect.objectContaining({ source: 'ADMIN_OVERRIDE', recruiterProfileId: 'profile-1' }),
            }),
        )
        expect(messages.recordSystemOn).toHaveBeenCalled()
    })
})

describe('linking an existing SD customer', () => {
    const tier = {
        id: 'tier-1',
        code: 'STARTER',
        packageAmount: new Prisma.Decimal('1488.00'),
        discountPct: new Prisma.Decimal('5.00'),
        rebatePct: new Prisma.Decimal('2.00'),
    }
    const input = {
        companyId: 'co-1',
        customerId: 'cust-9',
        fullName: 'Ana Reyes',
        nickname: 'Ana',
        businessName: 'Ana Shop',
        mobile: '09171234567',
        email: 'ana@example.com',
        fbAccount: 'ana.fb',
        messagingHandle: 'ana',
        cityProvince: 'Manila',
        address: '1 Rizal',
        tierId: 'tier-1',
        referralSource: 'SOCIAL_MEDIA',
        paymentMethod: 'CASH',
        preferredCourier: 'LBC',
        deliveryAddress: '1 Rizal',
        shippingFee: '0.00',
        confirmedDetails: true,
        acceptedTerms: true,
    } as CreateResellerRegistrationDto

    function createHarness(profile: { resellerCode: string } | null = null) {
        const prisma = {
            sdCustomer: {
                findUnique: jest.fn().mockResolvedValue({ id: 'cust-9' }),
                findFirst: jest.fn().mockResolvedValue(null),
            },
            crmResellerProfile: { findUnique: jest.fn().mockResolvedValue(profile) },
            crmResellerRegistration: {
                findFirst: jest.fn().mockResolvedValue(null),
                create: jest.fn().mockImplementation(async (args: { data: Record<string, unknown> }) => ({
                    id: 'reg-new',
                    status: 'PENDING',
                    verifiedAt: null,
                    ...args.data,
                })),
            },
            $transaction: jest.fn(),
        }
        prisma.$transaction.mockImplementation((fn: (tx: typeof prisma) => unknown) => fn(prisma))
        const service = new CrmResellersService(
            prisma as unknown as PrismaService,
            { assertAccess: jest.fn() } as unknown as FicoCompanyAccessService,
            {
                getSettings: jest.fn().mockResolvedValue({ enabled: true }),
                resolveCurrentTier: jest.fn().mockResolvedValue(tier),
            } as unknown as CrmResellerProgramService,
            { create: jest.fn() } as unknown as CustomerService,
            { recordSystemOn: jest.fn() } as unknown as CrmMessagesService,
            { sendQuotationEmail: jest.fn() } as unknown as QuotationMailService,
            {} as unknown as CrmResellerRebateService,
            {} as unknown as CrmResellerPackageOrdersService,
            {} as unknown as CrmResellerMembershipService,
        )
        return { service, prisma }
    }

    it('stores the linked customer and does not create a second SD customer', async () => {
        const { service, prisma } = createHarness()
        const row = await service.create(input, employee)
        expect(row.customerId).toBe('cust-9')
        expect(prisma.crmResellerRegistration.create).toHaveBeenCalledWith(
            expect.objectContaining({ data: expect.objectContaining({ customerId: 'cust-9' }) }),
        )
    })

    it('refuses a customer who is already a reseller', async () => {
        const { service, prisma } = createHarness({ resellerCode: 'RSL-000004' })
        await expect(service.create(input, employee)).rejects.toBeInstanceOf(ConflictException)
        expect(prisma.crmResellerRegistration.create).not.toHaveBeenCalled()
    })
})

describe('reseller tier versions', () => {
    it('does not rewrite a tier row that a registration already snapshots', async () => {
        const yesterday = new Date(Date.UTC(2020, 0, 1))
        const current = {
            id: 'tier-1',
            companyId: 'co-1',
            code: 'STARTER',
            name: 'Starter',
            packageAmount: new Prisma.Decimal('1488.00'),
            discountPct: new Prisma.Decimal('5.00'),
            rebatePct: new Prisma.Decimal('2.00'),
            isActive: true,
            effectiveFrom: yesterday,
        }
        const prisma = {
            crmResellerTier: {
                findUnique: jest.fn().mockImplementation(async (args: { where: { id?: string } }) =>
                    args.where.id ? current : null,
                ),
                findFirst: jest.fn(),
                count: jest.fn(),
                update: jest.fn(),
                create: jest.fn().mockImplementation(async (args: { data: object }) => ({
                    ...current,
                    ...args.data,
                    id: 'tier-2',
                })),
            },
            crmResellerRegistration: { count: jest.fn().mockResolvedValue(1), update: jest.fn() },
            crmResellerProfile: { count: jest.fn().mockResolvedValue(0) },
            $transaction: jest.fn(),
        }
        prisma.$transaction.mockImplementation((fn: (tx: typeof prisma) => unknown) => fn(prisma))
        const service = new CrmResellerProgramService(
            prisma as unknown as PrismaService,
            { assertAccess: jest.fn() } as unknown as FicoCompanyAccessService,
            { recordSystemOn: jest.fn().mockResolvedValue({ count: 1 }) } as unknown as CrmMessagesService,
        )
        const next = await service.updateTier('tier-1', { packageAmount: '2000.00' }, verifier)
        expect(next.id).toBe('tier-2')
        expect(next.packageAmount).toBe('2000.00')
        expect(prisma.crmResellerTier.update).not.toHaveBeenCalled()
        expect(prisma.crmResellerRegistration.update).not.toHaveBeenCalled()
        expect(current.packageAmount.toFixed(2)).toBe('1488.00')
    })
})
