import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import type { AuthRequestUser } from '../../auth/auth.decorator'
import type { FicoCompanyAccessService } from '../../fico/fico-company-access.service'
import type { PrismaService } from '../../prisma/prisma.service'
import type { SalesOrderService } from '../../sd/sales-order.service'
import type { CrmMessagesService } from '../messages/crm-messages.service'
import { CrmResellerPackageOrdersService } from './reseller-package-orders.service'
import type { CrmResellerProgramService } from './reseller-program.service'
import { CrmResellerUpgradesService } from './reseller-upgrades.service'

const verifier = { id: 'verifier', role: 'admin', userName: 'verifier' } as AuthRequestUser
const approver = { id: 'approver', role: 'admin', userName: 'approver' } as AuthRequestUser
const peso = (value: string) => new Prisma.Decimal(value)

const starter = { id: 'tier-starter', code: 'STARTER', name: 'Starter' }
const gold = { id: 'tier-gold', code: 'GOLD', name: 'Gold' }

function upgradeRow(overrides: Record<string, unknown> = {}) {
    return {
        id: 'upg-1',
        companyId: 'co-1',
        profileId: 'profile-1',
        fromTierId: starter.id,
        toTierId: gold.id,
        fromTier: starter,
        toTier: gold,
        paidPackageAmount: peso('1488.00'),
        toPackageAmount: peso('4888.00'),
        amount: peso('3400.00'),
        shippingFee: peso('150.00'),
        paymentMethod: 'GCASH',
        paymentReference: 'GC-1',
        status: 'PENDING',
        verifiedBy: 'verifier',
        verifiedAt: new Date('2026-12-21T00:00:00Z'),
        salesOrder: null,
        ...overrides,
    }
}

function harness(options: { profileStatus?: string; upgrade?: ReturnType<typeof upgradeRow>; lastApproved?: string } = {}) {
    const prisma = {
        crmResellerRegistration: {
            findUnique: jest.fn().mockResolvedValue({
                id: 'reg-1',
                companyId: 'co-1',
                packageAmount: peso('1488.00'),
                profile: {
                    id: 'profile-1',
                    status: options.profileStatus ?? 'ACTIVE',
                    tierId: starter.id,
                    tier: { code: starter.code, name: starter.name },
                },
            }),
        },
        crmResellerUpgrade: {
            findFirst: jest.fn().mockImplementation(async (args: { where: { status?: string; id?: string } }) => {
                if (args.where.status === 'APPROVED') {
                    return options.lastApproved ? { toPackageAmount: peso(options.lastApproved) } : null
                }
                if (args.where.status === 'PENDING') return null
                return options.upgrade ?? upgradeRow()
            }),
            findUniqueOrThrow: jest.fn().mockImplementation(async () => options.upgrade ?? upgradeRow()),
            create: jest.fn().mockImplementation(async (args: { data: Record<string, unknown> }) =>
                upgradeRow({ ...args.data, verifiedBy: null, verifiedAt: null }),
            ),
            updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        },
        crmResellerProfile: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
        $transaction: jest.fn(),
    }
    prisma.$transaction.mockImplementation((fn: (tx: unknown) => unknown) => fn(prisma))
    const program = {
        resolveCurrentTier: jest.fn().mockResolvedValue({ ...gold, packageAmount: peso('4888.00') }),
    }
    const messages = { recordSystemOn: jest.fn().mockResolvedValue({ count: 1 }) }
    const packageOrders = {
        ensureForUpgrade: jest.fn().mockResolvedValue({
            salesOrderId: 'so-9',
            orderNumber: 'SO-000009',
            created: true,
            problem: null,
            fulfillmentWarning: null,
        }),
    }
    const service = new CrmResellerUpgradesService(
        prisma as unknown as PrismaService,
        { assertAccess: jest.fn() } as unknown as FicoCompanyAccessService,
        program as unknown as CrmResellerProgramService,
        messages as unknown as CrmMessagesService,
        packageOrders as unknown as CrmResellerPackageOrdersService,
    )
    return { prisma, program, messages, packageOrders, service }
}

const request = { toTierId: gold.id, paymentMethod: 'GCASH' as const, paymentReference: 'GC-1', shippingFee: '150.00' }

describe('CrmResellerUpgradesService.request', () => {
    it('charges the difference between the target package and the package already paid', async () => {
        const { service, prisma } = harness()
        await service.request('reg-1', request, verifier)
        expect(prisma.crmResellerUpgrade.create).toHaveBeenCalledWith(
            expect.objectContaining({
                data: expect.objectContaining({
                    fromTierId: starter.id,
                    toTierId: gold.id,
                    paidPackageAmount: peso('1488.00'),
                    toPackageAmount: peso('4888.00'),
                    amount: peso('3400.00'),
                    status: 'PENDING',
                }),
            }),
        )
    })

    it('uses the last approved upgrade as the package already paid', async () => {
        const { service, prisma } = harness({ lastApproved: '2888.00' })
        await service.request('reg-1', request, verifier)
        const data = prisma.crmResellerUpgrade.create.mock.calls[0][0].data
        expect(data.amount).toEqual(peso('2000.00'))
    })

    it('refuses a downgrade or a same-price tier', async () => {
        const { service, program, prisma } = harness()
        program.resolveCurrentTier.mockResolvedValue({ ...gold, packageAmount: peso('1488.00') })
        await expect(service.request('reg-1', request, verifier)).rejects.toBeInstanceOf(BadRequestException)
        expect(prisma.crmResellerUpgrade.create).not.toHaveBeenCalled()
    })

    it('refuses an upgrade to the current tier', async () => {
        const { service, program } = harness()
        program.resolveCurrentTier.mockResolvedValue({ ...starter, id: 'tier-starter-v2', packageAmount: peso('2000') })
        await expect(service.request('reg-1', request, verifier)).rejects.toThrow('already on this tier')
    })

    it('refuses an inactive reseller', async () => {
        const { service } = harness({ profileStatus: 'SUSPENDED' })
        await expect(service.request('reg-1', request, verifier)).rejects.toBeInstanceOf(ConflictException)
    })

    it('needs a payment reference unless paid in cash', async () => {
        const { service } = harness()
        await expect(
            service.request('reg-1', { ...request, paymentReference: '' }, verifier),
        ).rejects.toThrow('payment reference')
    })
})

describe('CrmResellerUpgradesService.approve', () => {
    it('refuses approval by the person who verified the payment', async () => {
        const { service, prisma } = harness()
        await expect(service.approve('reg-1', 'upg-1', verifier)).rejects.toBeInstanceOf(ForbiddenException)
        expect(prisma.crmResellerProfile.updateMany).not.toHaveBeenCalled()
    })

    it('refuses approval before the payment is verified', async () => {
        const { service } = harness({ upgrade: upgradeRow({ verifiedBy: null, verifiedAt: null }) })
        await expect(service.approve('reg-1', 'upg-1', approver)).rejects.toBeInstanceOf(BadRequestException)
    })

    it('moves the reseller to the new tier, then sells the upgrade through SD', async () => {
        const { service, prisma, packageOrders, messages } = harness()
        const result = await service.approve('reg-1', 'upg-1', approver)
        expect(prisma.crmResellerProfile.updateMany).toHaveBeenCalledWith({
            where: { id: 'profile-1', status: 'ACTIVE', tierId: starter.id },
            data: { tierId: gold.id },
        })
        expect(prisma.crmResellerUpgrade.updateMany).toHaveBeenCalledWith({
            where: { id: 'upg-1', status: 'PENDING', verifiedBy: { not: approver.id } },
            data: expect.objectContaining({ status: 'APPROVED', approvedBy: approver.id }),
        })
        expect(messages.recordSystemOn.mock.calls[0][2][0]).toEqual(
            expect.objectContaining({ field: 'tier', from: 'STARTER', to: 'GOLD' }),
        )
        expect(packageOrders.ensureForUpgrade).toHaveBeenCalledWith('upg-1', approver.id)
        expect(result.order.orderNumber).toBe('SO-000009')
    })

    it('refuses when the reseller left the starting tier or is no longer active', async () => {
        const { service, prisma, packageOrders } = harness()
        prisma.crmResellerProfile.updateMany.mockResolvedValue({ count: 0 })
        await expect(service.approve('reg-1', 'upg-1', approver)).rejects.toBeInstanceOf(ConflictException)
        expect(prisma.crmResellerUpgrade.updateMany).not.toHaveBeenCalled()
        expect(packageOrders.ensureForUpgrade).not.toHaveBeenCalled()
    })

    it('only retries the order when already approved', async () => {
        const { service, prisma, packageOrders } = harness({ upgrade: upgradeRow({ status: 'APPROVED' }) })
        const result = await service.approve('reg-1', 'upg-1', approver)
        expect(result.alreadyApproved).toBe(true)
        expect(prisma.crmResellerProfile.updateMany).not.toHaveBeenCalled()
        expect(packageOrders.ensureForUpgrade).toHaveBeenCalled()
    })
})

describe('CrmResellerPackageOrdersService', () => {
    function packageHarness(registration: Record<string, unknown>) {
        const prisma = {
            crmResellerRegistration: {
                findUnique: jest.fn().mockResolvedValue(registration),
                updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            },
            crmResellerTier: { findFirst: jest.fn().mockResolvedValue(null) },
            $transaction: jest.fn(),
        }
        prisma.$transaction.mockImplementation((fn: (tx: unknown) => unknown) => fn(prisma))
        const salesOrders = {
            createResellerPackageOrder: jest.fn().mockResolvedValue({
                salesOrderId: 'so-1',
                orderNumber: 'SO-000001',
                fulfillmentError: null,
            }),
        }
        const messages = { recordSystemOn: jest.fn().mockResolvedValue({ count: 1 }) }
        const service = new CrmResellerPackageOrdersService(
            prisma as unknown as PrismaService,
            salesOrders as unknown as SalesOrderService,
            messages as unknown as CrmMessagesService,
        )
        return { prisma, salesOrders, messages, service }
    }

    const approved = {
        id: 'reg-1',
        companyId: 'co-1',
        status: 'APPROVED',
        fullName: 'Ana Reyes',
        mobile: '09171234567',
        deliveryAddress: 'Cebu City',
        packageAmount: peso('1488.00'),
        shippingFee: peso('150.00'),
        paymentMethod: 'GCASH',
        paymentReference: 'GC-1',
        verifiedAt: new Date('2026-12-20T00:00:00Z'),
        profile: { customerId: 'cust-1' },
        packageSalesOrder: null,
        tier: { companyId: 'co-1', code: 'STARTER', name: 'Starter', packageProductId: 'prod-pkg', upgradeProductId: null },
    }

    it('sells the snapshotted package price as a paid SD order and links it once', async () => {
        const { service, salesOrders, prisma, messages } = packageHarness(approved)
        const outcome = await service.ensureForRegistration('reg-1', 'approver')
        expect(salesOrders.createResellerPackageOrder).toHaveBeenCalledWith(
            expect.objectContaining({
                idempotencyKey: 'reseller-package:reg-1',
                customerId: 'cust-1',
                productId: 'prod-pkg',
                unitPrice: peso('1488.00'),
                shippingAmount: peso('150.00'),
                payment: { method: 'GCASH', reference: 'GC-1', paidAt: approved.verifiedAt },
            }),
        )
        expect(prisma.crmResellerRegistration.updateMany).toHaveBeenCalledWith({
            where: { id: 'reg-1', packageSalesOrderId: null },
            data: { packageSalesOrderId: 'so-1' },
        })
        expect(messages.recordSystemOn).toHaveBeenCalled()
        expect(outcome).toEqual(expect.objectContaining({ orderNumber: 'SO-000001', created: true, problem: null }))
    })

    it('returns the linked order without selling again', async () => {
        const { service, salesOrders } = packageHarness({
            ...approved,
            packageSalesOrder: { id: 'so-1', orderNumber: 'SO-000001' },
        })
        const outcome = await service.ensureForRegistration('reg-1', 'approver')
        expect(salesOrders.createResellerPackageOrder).not.toHaveBeenCalled()
        expect(outcome.created).toBe(false)
    })

    it('reports a missing package product instead of failing', async () => {
        const { service, salesOrders } = packageHarness({
            ...approved,
            tier: { ...approved.tier, packageProductId: null },
        })
        const outcome = await service.ensureForRegistration('reg-1', 'approver')
        expect(salesOrders.createResellerPackageOrder).not.toHaveBeenCalled()
        expect(outcome.problem).toContain('has no package product')
    })

    it('reports an SD refusal instead of failing', async () => {
        const { service, salesOrders, prisma } = packageHarness(approved)
        salesOrders.createResellerPackageOrder.mockRejectedValue(new Error('Customer is blocked'))
        const outcome = await service.ensureForRegistration('reg-1', 'approver')
        expect(outcome.problem).toBe('Customer is blocked')
        expect(prisma.crmResellerRegistration.updateMany).not.toHaveBeenCalled()
    })

    it('refuses a registration that is not approved', async () => {
        const { service } = packageHarness({ ...approved, status: 'PENDING' })
        await expect(service.ensureForRegistration('reg-1', 'approver')).rejects.toBeInstanceOf(ConflictException)
    })
})
