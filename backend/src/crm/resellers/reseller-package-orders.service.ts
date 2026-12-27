import { ConflictException, Injectable, Logger } from '@nestjs/common'
import type { Prisma } from '@prisma/client'
import { PrismaService } from '../../prisma/prisma.service'
import type {
    ResellerPackageOrderInput,
    ResellerPackageOrderResult,
    ResellerPackagePaymentMethod,
} from '../../sd/reseller-package-order.types'
import { SalesOrderService } from '../../sd/sales-order.service'
import { CrmMessagesService } from '../messages/crm-messages.service'

export type PackageOrderOutcome = {
    salesOrderId: string | null
    orderNumber: string | null
    created: boolean
    /** Why no order exists yet (no product on the tier, SD refused it). */
    problem: string | null
    /** The order exists but stock could not be reserved yet. */
    fulfillmentWarning: string | null
}

type TierProducts = {
    companyId: string
    code: string
    name: string
    packageProductId: string | null
    upgradeProductId: string | null
}

/**
 * Sells the reseller package and tier upgrades through SD. CRM never writes SD
 * tables; it asks SalesOrderService for an idempotent order and links it.
 */
@Injectable()
export class CrmResellerPackageOrdersService {
    private readonly logger = new Logger(CrmResellerPackageOrdersService.name)

    constructor(
        private readonly prisma: PrismaService,
        private readonly salesOrders: SalesOrderService,
        private readonly messages: CrmMessagesService,
    ) {}

    async ensureForRegistration(registrationId: string, userId: string): Promise<PackageOrderOutcome> {
        const registration = await this.prisma.crmResellerRegistration.findUnique({
            where: { id: registrationId },
            include: {
                tier: { select: { companyId: true, code: true, name: true, packageProductId: true, upgradeProductId: true } },
                profile: { select: { customerId: true } },
                packageSalesOrder: { select: { id: true, orderNumber: true } },
            },
        })
        if (!registration || registration.status !== 'APPROVED' || !registration.profile) {
            throw new ConflictException('Only an approved registration has a package order')
        }
        if (registration.packageSalesOrder) {
            return linked(registration.packageSalesOrder)
        }
        const productId = await this.productFor(registration.tier, 'package')
        if (!productId) {
            return missing(`Tier ${registration.tier.name} has no package product. Set one in Reseller Settings, then create the order.`)
        }
        return this.sell(
            {
                idempotencyKey: `reseller-package:${registration.id}`,
                companyId: registration.companyId,
                customerId: registration.profile.customerId,
                productId,
                description: `Reseller package: ${registration.tier.name}`,
                unitPrice: registration.packageAmount,
                shippingAmount: registration.shippingFee,
                shipTo: {
                    fullName: registration.fullName,
                    phone: registration.mobile,
                    addressLine1: registration.deliveryAddress,
                },
                payment: {
                    method: registration.paymentMethod as ResellerPackagePaymentMethod,
                    reference: registration.paymentReference,
                    paidAt: registration.verifiedAt ?? new Date(),
                },
                createdBy: userId,
            },
            async (tx, salesOrderId) =>
                (
                    await tx.crmResellerRegistration.updateMany({
                        where: { id: registration.id, packageSalesOrderId: null },
                        data: { packageSalesOrderId: salesOrderId },
                    })
                ).count > 0,
            registration.id,
            'Package order',
            userId,
        )
    }

    async ensureForUpgrade(upgradeId: string, userId: string): Promise<PackageOrderOutcome> {
        const upgrade = await this.prisma.crmResellerUpgrade.findUnique({
            where: { id: upgradeId },
            include: {
                toTier: { select: { companyId: true, code: true, name: true, packageProductId: true, upgradeProductId: true } },
                profile: {
                    select: {
                        customerId: true,
                        registration: { select: { id: true, fullName: true, mobile: true, deliveryAddress: true } },
                    },
                },
                salesOrder: { select: { id: true, orderNumber: true } },
            },
        })
        if (!upgrade || upgrade.status !== 'APPROVED') {
            throw new ConflictException('Only an approved upgrade has an order')
        }
        if (upgrade.salesOrder) return linked(upgrade.salesOrder)
        const productId = await this.productFor(upgrade.toTier, 'upgrade')
        if (!productId) {
            return missing(`Tier ${upgrade.toTier.name} has no upgrade or package product. Set one in Reseller Settings, then create the order.`)
        }
        const registration = upgrade.profile.registration
        return this.sell(
            {
                idempotencyKey: `reseller-upgrade:${upgrade.id}`,
                companyId: upgrade.companyId,
                customerId: upgrade.profile.customerId,
                productId,
                description: `Reseller upgrade to ${upgrade.toTier.name}`,
                unitPrice: upgrade.amount,
                shippingAmount: upgrade.shippingFee,
                shipTo: {
                    fullName: registration.fullName,
                    phone: registration.mobile,
                    addressLine1: registration.deliveryAddress,
                },
                payment: {
                    method: upgrade.paymentMethod as ResellerPackagePaymentMethod,
                    reference: upgrade.paymentReference,
                    paidAt: upgrade.verifiedAt ?? new Date(),
                },
                createdBy: userId,
            },
            async (tx, salesOrderId) =>
                (
                    await tx.crmResellerUpgrade.updateMany({
                        where: { id: upgrade.id, salesOrderId: null },
                        data: { salesOrderId },
                    })
                ).count > 0,
            registration.id,
            'Upgrade order',
            userId,
        )
    }

    private async sell(
        input: ResellerPackageOrderInput,
        link: (tx: Prisma.TransactionClient, salesOrderId: string) => Promise<boolean>,
        registrationId: string,
        label: string,
        userId: string,
    ): Promise<PackageOrderOutcome> {
        let result: ResellerPackageOrderResult
        try {
            result = await this.salesOrders.createResellerPackageOrder(input)
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error)
            this.logger.warn(`${label} for ${input.idempotencyKey} was not created: ${message}`)
            return missing(message)
        }
        await this.prisma.$transaction(async (tx) => {
            if (!(await link(tx, result.salesOrderId))) return
            await this.messages.recordSystemOn(
                tx,
                { resellerRegistrationId: registrationId },
                [
                    {
                        field: 'salesOrder',
                        from: null,
                        to: result.orderNumber,
                        summary: `${label} ${result.orderNumber} created`,
                    },
                ],
                userId,
            )
        })
        return {
            salesOrderId: result.salesOrderId,
            orderNumber: result.orderNumber,
            created: true,
            problem: null,
            fulfillmentWarning: result.fulfillmentError,
        }
    }

    /**
     * The product on the version the reseller bought, else the tier's current version.
     * Products are linked after a tier version is already in use, so both are checked.
     */
    private async productFor(tier: TierProducts, kind: 'package' | 'upgrade') {
        const pick = (row: Pick<TierProducts, 'packageProductId' | 'upgradeProductId'>) =>
            kind === 'upgrade'
                ? (row.upgradeProductId ?? row.packageProductId)
                : row.packageProductId
        const own = pick(tier)
        if (own) return own
        const latest = await this.prisma.crmResellerTier.findFirst({
            where: {
                companyId: tier.companyId,
                code: tier.code,
                OR: [{ packageProductId: { not: null } }, { upgradeProductId: { not: null } }],
            },
            orderBy: { effectiveFrom: 'desc' },
            select: { packageProductId: true, upgradeProductId: true },
        })
        return latest ? pick(latest) : null
    }
}

function linked(order: { id: string; orderNumber: string }): PackageOrderOutcome {
    return {
        salesOrderId: order.id,
        orderNumber: order.orderNumber,
        created: false,
        problem: null,
        fulfillmentWarning: null,
    }
}

function missing(problem: string): PackageOrderOutcome {
    return { salesOrderId: null, orderNumber: null, created: false, problem, fulfillmentWarning: null }
}
