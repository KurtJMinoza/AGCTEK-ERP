import {
    BadRequestException,
    ConflictException,
    ForbiddenException,
    Injectable,
    NotFoundException,
} from '@nestjs/common'
import { Prisma } from '@prisma/client'
import type { AuthRequestUser } from '../../auth/auth.decorator'
import { FicoCompanyAccessService } from '../../fico/fico-company-access.service'
import { PrismaService } from '../../prisma/prisma.service'
import { CrmMessagesService } from '../messages/crm-messages.service'
import type { RequestResellerUpgradeDto } from './dto/reseller.dto'
import { CrmResellerPackageOrdersService } from './reseller-package-orders.service'
import { CrmResellerProgramService } from './reseller-program.service'

const upgradeInclude = {
    fromTier: { select: { id: true, code: true, name: true } },
    toTier: { select: { id: true, code: true, name: true } },
    salesOrder: { select: { id: true, orderNumber: true, status: true, paymentStatus: true } },
} satisfies Prisma.CrmResellerUpgradeInclude

type UpgradeRow = Prisma.CrmResellerUpgradeGetPayload<{ include: typeof upgradeInclude }>

function presentUpgrade(row: UpgradeRow) {
    return {
        ...row,
        paidPackageAmount: row.paidPackageAmount.toFixed(2),
        toPackageAmount: row.toPackageAmount.toFixed(2),
        amount: row.amount.toFixed(2),
        shippingFee: row.shippingFee.toFixed(2),
        paymentVerified: Boolean(row.verifiedAt),
    }
}

/**
 * Paid tier upgrades. The reseller pays the difference between the target package
 * and the package already paid for. One person verifies the payment and a different
 * person approves; approval moves the profile to the new tier and sells the upgrade
 * through SD.
 */
@Injectable()
export class CrmResellerUpgradesService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly access: FicoCompanyAccessService,
        private readonly program: CrmResellerProgramService,
        private readonly messages: CrmMessagesService,
        private readonly packageOrders: CrmResellerPackageOrdersService,
    ) {}

    async list(registrationId: string, user: AuthRequestUser) {
        const { profile } = await this.loadProfile(registrationId, user)
        if (!profile) return []
        const rows = await this.prisma.crmResellerUpgrade.findMany({
            where: { profileId: profile.id },
            include: upgradeInclude,
            orderBy: { createdAt: 'desc' },
        })
        return rows.map(presentUpgrade)
    }

    async request(registrationId: string, dto: RequestResellerUpgradeDto, user: AuthRequestUser) {
        const { registration, profile } = await this.loadProfile(registrationId, user)
        if (!profile) throw new ConflictException('Only an approved reseller can upgrade')
        if (profile.status !== 'ACTIVE') {
            throw new ConflictException('Only an active reseller can upgrade')
        }
        const target = await this.program.resolveCurrentTier(registration.companyId, dto.toTierId)
        if (target.code === profile.tier.code) {
            throw new BadRequestException('The reseller is already on this tier')
        }
        if (dto.paymentMethod !== 'CASH' && !dto.paymentReference?.trim()) {
            throw new BadRequestException('A payment reference is required unless the method is cash')
        }
        const shippingFee = new Prisma.Decimal(dto.shippingFee)
        const paid = await this.paidPackageAmount(profile.id, registration.packageAmount)
        const amount = target.packageAmount.minus(paid)
        if (amount.lte(0)) {
            throw new BadRequestException(
                `Choose a tier whose package costs more than the PHP ${paid.toFixed(2)} already paid`,
            )
        }
        const pending = await this.prisma.crmResellerUpgrade.findFirst({
            where: { profileId: profile.id, status: 'PENDING' },
            select: { id: true },
        })
        if (pending) throw new ConflictException('This reseller already has a pending upgrade')

        try {
            const created = await this.prisma.$transaction(async (tx) => {
                const row = await tx.crmResellerUpgrade.create({
                    data: {
                        companyId: registration.companyId,
                        profileId: profile.id,
                        fromTierId: profile.tierId,
                        toTierId: target.id,
                        paidPackageAmount: paid,
                        toPackageAmount: target.packageAmount,
                        amount,
                        shippingFee,
                        paymentMethod: dto.paymentMethod,
                        paymentReference:
                            dto.paymentMethod === 'CASH'
                                ? dto.paymentReference?.trim() || null
                                : dto.paymentReference!.trim(),
                        status: 'PENDING',
                        createdBy: user.id,
                    },
                    include: upgradeInclude,
                })
                await this.audit(
                    tx,
                    registrationId,
                    'PENDING',
                    `Upgrade to ${target.name} requested (PHP ${amount.toFixed(2)} difference)`,
                    user.id,
                )
                return row
            })
            return presentUpgrade(created)
        } catch (error) {
            if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
                throw new ConflictException('This reseller already has a pending upgrade')
            }
            throw error
        }
    }

    async verifyPayment(registrationId: string, upgradeId: string, user: AuthRequestUser) {
        const upgrade = await this.loadUpgrade(registrationId, upgradeId, user)
        if (upgrade.status !== 'PENDING') {
            throw new ConflictException('Only a pending upgrade can have its payment verified')
        }
        if (upgrade.verifiedAt) return presentUpgrade(upgrade)
        await this.prisma.$transaction(async (tx) => {
            const result = await tx.crmResellerUpgrade.updateMany({
                where: { id: upgradeId, status: 'PENDING', verifiedAt: null },
                data: { verifiedBy: user.id, verifiedAt: new Date() },
            })
            if (result.count === 0) return
            await this.audit(tx, registrationId, 'PENDING', `Upgrade payment verified for ${upgrade.toTier.name}`, user.id)
        })
        return this.presentOne(upgradeId)
    }

    async approve(registrationId: string, upgradeId: string, user: AuthRequestUser) {
        const upgrade = await this.loadUpgrade(registrationId, upgradeId, user)
        if (upgrade.status === 'APPROVED') {
            const order = await this.packageOrders.ensureForUpgrade(upgradeId, user.id)
            return { upgrade: await this.presentOne(upgradeId), order, alreadyApproved: true }
        }
        if (upgrade.status !== 'PENDING') {
            throw new ConflictException('Only a pending upgrade can be approved')
        }
        if (!upgrade.verifiedAt || !upgrade.verifiedBy) {
            throw new BadRequestException('Payment must be verified before approval')
        }
        if (upgrade.verifiedBy === user.id) {
            throw new ForbiddenException('The person who verified payment cannot approve the upgrade')
        }

        await this.prisma.$transaction(async (tx) => {
            const moved = await tx.crmResellerProfile.updateMany({
                where: { id: upgrade.profileId, status: 'ACTIVE', tierId: upgrade.fromTierId },
                data: { tierId: upgrade.toTierId },
            })
            if (moved.count === 0) {
                throw new ConflictException('The reseller is no longer active on the tier this upgrade started from')
            }
            const stamped = await tx.crmResellerUpgrade.updateMany({
                where: { id: upgradeId, status: 'PENDING', verifiedBy: { not: user.id } },
                data: { status: 'APPROVED', approvedBy: user.id, approvedAt: new Date() },
            })
            if (stamped.count === 0) {
                throw new ConflictException('Upgrade changed concurrently, reload and retry')
            }
            await this.audit(
                tx,
                registrationId,
                'APPROVED',
                `Upgraded from ${upgrade.fromTier.name} to ${upgrade.toTier.name}`,
                user.id,
                { field: 'tier', from: upgrade.fromTier.code, to: upgrade.toTier.code },
            )
        })
        const order = await this.packageOrders.ensureForUpgrade(upgradeId, user.id)
        return { upgrade: await this.presentOne(upgradeId), order, alreadyApproved: false }
    }

    async reject(registrationId: string, upgradeId: string, reason: string, user: AuthRequestUser) {
        return this.close(registrationId, upgradeId, 'REJECTED', reason, user)
    }

    async cancel(registrationId: string, upgradeId: string, reason: string, user: AuthRequestUser) {
        return this.close(registrationId, upgradeId, 'CANCELLED', reason, user)
    }

    /** Creates the upgrade order when approval could not (no product yet, SD refused). */
    async createOrder(registrationId: string, upgradeId: string, user: AuthRequestUser) {
        const upgrade = await this.loadUpgrade(registrationId, upgradeId, user)
        if (upgrade.status !== 'APPROVED') {
            throw new ConflictException('Only an approved upgrade has an order')
        }
        const order = await this.packageOrders.ensureForUpgrade(upgradeId, user.id)
        return { upgrade: await this.presentOne(upgradeId), order }
    }

    private async close(
        registrationId: string,
        upgradeId: string,
        to: 'REJECTED' | 'CANCELLED',
        reason: string,
        user: AuthRequestUser,
    ) {
        const upgrade = await this.loadUpgrade(registrationId, upgradeId, user)
        if (upgrade.status !== 'PENDING') {
            throw new ConflictException(`Only a pending upgrade can be ${to.toLowerCase()}`)
        }
        await this.prisma.$transaction(async (tx) => {
            const result = await tx.crmResellerUpgrade.updateMany({
                where: { id: upgradeId, status: 'PENDING' },
                data: { status: to, rejectedReason: reason },
            })
            if (result.count === 0) throw new ConflictException('Upgrade changed concurrently, reload and retry')
            const verb = to === 'REJECTED' ? 'rejected' : 'cancelled'
            await this.audit(tx, registrationId, to, `Upgrade to ${upgrade.toTier.name} ${verb}: ${reason}`, user.id)
        })
        return this.presentOne(upgradeId)
    }

    /** The package price already paid: the last approved upgrade's target, else the original package. */
    private async paidPackageAmount(profileId: string, originalPackage: Prisma.Decimal) {
        const last = await this.prisma.crmResellerUpgrade.findFirst({
            where: { profileId, status: 'APPROVED' },
            orderBy: { approvedAt: 'desc' },
            select: { toPackageAmount: true },
        })
        return last?.toPackageAmount ?? originalPackage
    }

    private async loadProfile(registrationId: string, user: AuthRequestUser) {
        const registration = await this.prisma.crmResellerRegistration.findUnique({
            where: { id: registrationId },
            select: {
                id: true,
                companyId: true,
                packageAmount: true,
                profile: {
                    select: {
                        id: true,
                        status: true,
                        tierId: true,
                        tier: { select: { code: true, name: true } },
                    },
                },
            },
        })
        if (!registration) throw new NotFoundException('Registration not found')
        await this.access.assertAccess(user, registration.companyId)
        return { registration, profile: registration.profile }
    }

    private async loadUpgrade(registrationId: string, upgradeId: string, user: AuthRequestUser) {
        const { profile } = await this.loadProfile(registrationId, user)
        const upgrade = profile
            ? await this.prisma.crmResellerUpgrade.findFirst({
                  where: { id: upgradeId, profileId: profile.id },
                  include: upgradeInclude,
              })
            : null
        if (!upgrade) throw new NotFoundException('Upgrade not found')
        return upgrade
    }

    private async presentOne(upgradeId: string) {
        const row = await this.prisma.crmResellerUpgrade.findUniqueOrThrow({
            where: { id: upgradeId },
            include: upgradeInclude,
        })
        return presentUpgrade(row)
    }

    private audit(
        tx: Prisma.TransactionClient,
        registrationId: string,
        status: string,
        summary: string,
        userId: string,
        change: { field: string; from: unknown; to: unknown } = { field: 'upgrade', from: null, to: status },
    ) {
        return this.messages.recordSystemOn(
            tx,
            { resellerRegistrationId: registrationId },
            [{ ...change, summary }],
            userId,
        )
    }
}
