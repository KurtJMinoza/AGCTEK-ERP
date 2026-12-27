import { Injectable, Logger } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { Decimal } from '@prisma/client/runtime/library'
import { findCustomerMasterId } from '../../sd/customer-master'
import { RESELLER_PACKAGE_ORDER_SOURCE } from '../../sd/reseller-package-order.types'
import { PrismaService } from '../../prisma/prisma.service'
import { FicoCompanyAccessService } from '../../fico/fico-company-access.service'
import type { AuthRequestUser } from '../../auth/auth.decorator'
import {
    holdStartsAt,
    initialRebateStatus,
    payableAt,
    purchaseEligible,
    rebateAmount,
    rebateBaseAmount,
    reversalAmount,
    type RebatePolicy,
} from './rebate-engine'

const DEFAULT_POLICY: RebatePolicy = {
    rebateBase: 'NET_PRODUCT',
    packageEarnsRebate: false,
    rebateHoldDays: 7,
    rebateMaxMonths: null,
    rebateMaxOrders: null,
}

const DAY_MS = 24 * 60 * 60 * 1000

const DELIVERY_SELECT = {
    channel: true,
    shippedAt: true,
    deliveredAt: true,
    shipToAddressLine1: true,
} as const

type RebateRow = {
    id: string
    companyId: string
    salesOrderId: string
    orderNumber: string | null
    buyerCustomerId: string
    rebatePct: Decimal
    baseKind: string
    baseAmount: Decimal
    amount: Decimal
    reversedAmount: Decimal
    status: string
    currency: string
    purchasedAt: Date
    earnedAt: Date
    payableAt: Date
    approvedAt: Date | null
}

function present(row: RebateRow, awaitingDelivery = false) {
    const open = new Decimal(row.amount).minus(row.reversedAmount)
    return {
        awaitingDelivery: awaitingDelivery && row.status === 'PENDING',
        id: row.id,
        salesOrderId: row.salesOrderId,
        orderNumber: row.orderNumber,
        buyerCustomerId: row.buyerCustomerId,
        rebatePct: new Decimal(row.rebatePct).toFixed(2),
        baseKind: row.baseKind,
        baseAmount: new Decimal(row.baseAmount).toFixed(2),
        amount: new Decimal(row.amount).toFixed(2),
        reversedAmount: new Decimal(row.reversedAmount).toFixed(2),
        openAmount: (open.gt(0) ? open : new Decimal(0)).toFixed(2),
        status: row.status,
        currency: row.currency,
        purchasedAt: row.purchasedAt.toISOString(),
        earnedAt: row.earnedAt.toISOString(),
        payableAt: row.payableAt.toISOString(),
        approvedAt: row.approvedAt?.toISOString() ?? null,
    }
}

@Injectable()
export class CrmResellerRebateService {
    private readonly logger = new Logger(CrmResellerRebateService.name)

    constructor(
        private readonly prisma: PrismaService,
        private readonly access: FicoCompanyAccessService,
    ) {}

    /**
     * Accrue once when the order is fully paid. A referral captured later does
     * not reach back. A suspended recruiter earns nothing new.
     */
    async accrueForPaidOrder(salesOrderId: string) {
        const order = await this.prisma.sdSalesOrder.findUnique({
            where: { id: salesOrderId },
            select: {
                id: true,
                companyId: true,
                customerId: true,
                currency: true,
                status: true,
                paymentStatus: true,
                voidedAt: true,
                subtotal: true,
                discountAmount: true,
                totalAmount: true,
                orderNumber: true,
                createdAt: true,
                transactionDate: true,
                source: true,
                ...DELIVERY_SELECT,
                lines: { select: { lineTotal: true } },
            },
        })
        if (!order?.companyId || order.currency !== 'PHP') return null
        if (order.voidedAt || order.status === 'CANCELLED') return null

        const invoice = await this.prisma.sdSalesInvoice.findUnique({
            where: { salesOrderId },
            select: { id: true, status: true },
        })
        const paid = order.paymentStatus === 'Paid' || invoice?.status === 'PAID'
        if (!paid) return null

        const existing = await this.prisma.crmResellerRebate.findUnique({
            where: { salesOrderId },
        })
        if (existing) return present(existing, holdStartsAt(order, existing.earnedAt) == null)

        const buyerCustomerId = await findCustomerMasterId(this.prisma, order.customerId)
        if (!buyerCustomerId) return null

        const referral = await this.prisma.crmCustomerReferral.findUnique({
            where: {
                companyId_customerId: { companyId: order.companyId, customerId: buyerCustomerId },
            },
            include: {
                recruiterProfile: { include: { tier: { select: { rebatePct: true } } } },
            },
        })
        if (!referral || referral.recruiterProfile.status !== 'ACTIVE') return null
        if (referral.recruiterProfile.companyId !== order.companyId) return null
        if (referral.recruiterProfile.customerId === buyerCustomerId) return null

        const settings = await this.prisma.crmResellerProgramSettings.findUnique({
            where: { companyId: order.companyId },
        })
        const policy = settings
            ? {
                  rebateBase:
                      settings.rebateBase === 'INVOICE_TOTAL'
                          ? ('INVOICE_TOTAL' as const)
                          : ('NET_PRODUCT' as const),
                  packageEarnsRebate: settings.packageEarnsRebate,
                  rebateHoldDays: settings.rebateHoldDays,
                  rebateMaxMonths: settings.rebateMaxMonths,
                  rebateMaxOrders: settings.rebateMaxOrders,
              }
            : DEFAULT_POLICY

        const purchasedAt = order.transactionDate ?? order.createdAt
        const packagePurchase = order.source === RESELLER_PACKAGE_ORDER_SOURCE
        const priorOrderCount = await this.prisma.crmResellerRebate.count({
            where: { referralId: referral.id, salesOrderId: { not: salesOrderId } },
        })
        // POS transactionDate is the business day stamped at noon UTC, so the
        // referral is compared with the moment the order was actually taken.
        const eligible = purchaseEligible({
            purchasedAt: order.createdAt,
            capturedAt: referral.capturedAt,
            priorOrderCount,
            packagePurchase,
            policy,
        })
        if (!eligible.ok) return null

        const base = rebateBaseAmount(policy, {
            purchasedAt,
            subtotal: order.subtotal,
            discountAmount: new Decimal(order.discountAmount ?? 0),
            totalAmount: new Decimal(order.totalAmount ?? 0),
            lineTotals: order.lines.map((line) => new Decimal(line.lineTotal ?? 0)),
            packagePurchase,
        })
        const pct = new Decimal(referral.recruiterProfile.tier.rebatePct)
        const amount = rebateAmount(base, pct)
        if (amount.lte(0)) return null

        const earnedAt = new Date()
        const holdStart = holdStartsAt(order, earnedAt)
        const awaitingDelivery = holdStart == null
        const due = payableAt(holdStart ?? earnedAt, policy.rebateHoldDays)
        const status = initialRebateStatus(policy.rebateHoldDays, awaitingDelivery)
        try {
            const created = await this.prisma.crmResellerRebate.create({
                data: {
                    companyId: order.companyId,
                    salesOrderId,
                    salesInvoiceId: invoice?.id ?? null,
                    referralId: referral.id,
                    recruiterProfileId: referral.recruiterProfileId,
                    buyerCustomerId,
                    rebatePct: pct,
                    baseKind: policy.rebateBase,
                    baseAmount: base,
                    amount,
                    status,
                    orderNumber: order.orderNumber,
                    currency: 'PHP',
                    purchasedAt,
                    earnedAt,
                    payableAt: due,
                    approvedAt: status === 'APPROVED' ? earnedAt : null,
                },
            })
            return present(created, awaitingDelivery)
        } catch (error) {
            if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
                const raced = await this.prisma.crmResellerRebate.findUnique({ where: { salesOrderId } })
                return raced ? present(raced, awaitingDelivery) : null
            }
            throw error
        }
    }

    /**
     * Reduce the open rebate. A full void passes a null base. Repeating the
     * same idempotency key does not reverse twice.
     */
    async reverse(input: {
        salesOrderId: string
        refundBase: Decimal | null
        reason: string
        idempotencyKey: string
    }) {
        const rebate = await this.prisma.crmResellerRebate.findUnique({
            where: { salesOrderId: input.salesOrderId },
        })
        if (!rebate) return null

        const updated = await this.prisma.$transaction(async (tx) => {
            const again = await tx.crmResellerRebateReversal.findUnique({
                where: { idempotencyKey: input.idempotencyKey },
            })
            const current = await tx.crmResellerRebate.findUnique({ where: { id: rebate.id } })
            if (!current || again) return current
            const open = new Decimal(current.amount).minus(current.reversedAmount)
            const take = reversalAmount(open, input.refundBase, new Decimal(current.rebatePct))
            if (take.lte(0)) return current
            await tx.crmResellerRebateReversal.create({
                data: {
                    rebateId: current.id,
                    amount: take,
                    reason: input.reason,
                    idempotencyKey: input.idempotencyKey,
                },
            })
            const reversedAmount = new Decimal(current.reversedAmount).plus(take)
            const fullyReversed = reversedAmount.gte(current.amount)
            return tx.crmResellerRebate.update({
                where: { id: current.id },
                data: {
                    reversedAmount,
                    status:
                        fullyReversed && current.status !== 'PAID' ? 'REVERSED' : current.status,
                },
            })
        })
        return updated ? present(updated) : null
    }

    /**
     * Move held rebates to payable once the hold has elapsed. A suspended or
     * terminated recruiter's rebates stay held. A shipped order waits for
     * delivery, then the hold runs from the delivery date.
     */
    async releaseDue(now = new Date()) {
        const due = await this.prisma.crmResellerRebate.findMany({
            where: {
                status: 'PENDING',
                payableAt: { lte: now },
                recruiterProfile: { status: 'ACTIVE' },
            },
            orderBy: { payableAt: 'asc' },
            take: 200,
            select: {
                id: true,
                companyId: true,
                amount: true,
                reversedAmount: true,
                earnedAt: true,
                salesOrder: { select: DELIVERY_SELECT },
            },
        })
        const holdDays = new Map<string, number>()
        const holdFor = async (companyId: string) => {
            if (!holdDays.has(companyId)) {
                const settings = await this.prisma.crmResellerProgramSettings.findUnique({
                    where: { companyId },
                    select: { rebateHoldDays: true },
                })
                holdDays.set(companyId, settings?.rebateHoldDays ?? DEFAULT_POLICY.rebateHoldDays)
            }
            return holdDays.get(companyId)!
        }
        let released = 0
        for (const row of due) {
            const fullyReversed = new Decimal(row.reversedAmount).gte(row.amount)
            if (!fullyReversed) {
                const start = holdStartsAt(row.salesOrder, row.earnedAt)
                // Not delivered yet: look again tomorrow.
                const nextCheck = start
                    ? payableAt(start, await holdFor(row.companyId))
                    : new Date(now.getTime() + DAY_MS)
                if (nextCheck.getTime() > now.getTime()) {
                    await this.prisma.crmResellerRebate.update({
                        where: { id: row.id },
                        data: { payableAt: nextCheck },
                    })
                    continue
                }
            }
            await this.prisma.crmResellerRebate.update({
                where: { id: row.id },
                data: fullyReversed
                    ? { status: 'REVERSED' }
                    : { status: 'APPROVED', approvedAt: now },
            })
            released += 1
        }
        if (released > 0) {
            this.logger.log(`Released ${released} reseller rebate${released === 1 ? '' : 's'}`)
        }
        return released
    }

    /**
     * Termination cancels every rebate not yet paid, inside the caller's
     * transaction. Paid rebates stay as they are.
     */
    async cancelUnpaidForRecruiter(tx: Prisma.TransactionClient, recruiterProfileId: string) {
        const open = await tx.crmResellerRebate.findMany({
            where: { recruiterProfileId, status: { in: ['PENDING', 'APPROVED'] } },
            select: { id: true, amount: true, reversedAmount: true },
        })
        let cancelled = new Decimal(0)
        for (const rebate of open) {
            const take = new Decimal(rebate.amount).minus(rebate.reversedAmount)
            if (take.gt(0)) {
                await tx.crmResellerRebateReversal.create({
                    data: {
                        rebateId: rebate.id,
                        amount: take,
                        reason: 'RESELLER_TERMINATED',
                        idempotencyKey: `reseller-terminated:${rebate.id}`,
                    },
                })
                cancelled = cancelled.plus(take)
            }
            await tx.crmResellerRebate.update({
                where: { id: rebate.id },
                data: { reversedAmount: rebate.amount, status: 'REVERSED' },
            })
        }
        return { count: open.length, amount: cancelled.toFixed(2) }
    }

    async listForRegistration(registrationId: string, user: AuthRequestUser) {
        const registration = await this.prisma.crmResellerRegistration.findUnique({
            where: { id: registrationId },
            select: { companyId: true, profile: { select: { id: true } } },
        })
        if (!registration) return []
        await this.access.assertAccess(user, registration.companyId)
        if (!registration.profile) return []
        await this.releaseDue()
        const rows = await this.prisma.crmResellerRebate.findMany({
            where: { recruiterProfileId: registration.profile.id },
            orderBy: { earnedAt: 'desc' },
            take: 100,
            include: { salesOrder: { select: DELIVERY_SELECT } },
        })
        return rows.map(({ salesOrder, ...row }) =>
            present(row, holdStartsAt(salesOrder, row.earnedAt) == null),
        )
    }
}
