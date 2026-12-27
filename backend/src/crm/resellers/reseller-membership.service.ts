import { Injectable, Logger } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { PrismaService } from '../../prisma/prisma.service'
import { resolveCommercialCustomerIds } from '../../sd/customer-master'
import { RESELLER_PACKAGE_ORDER_SOURCE } from '../../sd/reseller-package-order.types'
import { CrmMessagesService } from '../messages/crm-messages.service'
import {
    DEFAULT_MEMBERSHIP_POLICY,
    graceEnd,
    membershipDecision,
    termEnd,
    type MembershipMode,
    type MembershipPolicy,
} from './membership-engine'

type Client = PrismaService | Prisma.TransactionClient

const PAGE_SIZE = 200
const MAX_PER_RUN = 2000

const peso = (value: Prisma.Decimal) => `PHP ${value.toFixed(2)}`

/**
 * Membership terms. With the default VOLUME_RENEWAL a term renews when the
 * reseller bought at least the minimum; otherwise the reseller expires after
 * the grace period. Expired works like suspended: no discount, no new rebates,
 * held rebates stay held. Reactivating starts a new term.
 */
@Injectable()
export class CrmResellerMembershipService {
    private readonly logger = new Logger(CrmResellerMembershipService.name)

    constructor(
        private readonly prisma: PrismaService,
        private readonly messages: CrmMessagesService,
    ) {}

    async policy(companyId: string, client: Client = this.prisma): Promise<MembershipPolicy> {
        const settings = await client.crmResellerProgramSettings.findUnique({
            where: { companyId },
            select: {
                membershipMode: true,
                membershipTermMonths: true,
                renewalMinPurchase: true,
                renewalGraceDays: true,
            },
        })
        if (!settings) return DEFAULT_MEMBERSHIP_POLICY
        return {
            mode: settings.membershipMode as MembershipMode,
            termMonths: settings.membershipTermMonths,
            minPurchase: new Prisma.Decimal(settings.renewalMinPurchase),
            graceDays: settings.renewalGraceDays,
        }
    }

    /** A new term starting now: on approval and on reactivation. */
    async newTerm(client: Client, companyId: string, start: Date) {
        return { termStartedAt: start, termEndsAt: termEnd(await this.policy(companyId, client), start) }
    }

    /**
     * Net product purchases (subtotal less discount) by the reseller's own
     * customer accounts at this company, paid, not cancelled or voided.
     * Package and upgrade orders do not count. Returns after payment are not
     * deducted.
     */
    async purchasesBetween(companyId: string, customerId: string, from: Date, to: Date) {
        const ids = await resolveCommercialCustomerIds(this.prisma, customerId)
        const orders = await this.prisma.sdSalesOrder.findMany({
            where: {
                companyId,
                customerId: { in: ids?.orderCustomerIds ?? [customerId] },
                createdAt: { gte: from, lt: to },
                status: { not: 'CANCELLED' },
                voidedAt: null,
                source: { not: RESELLER_PACKAGE_ORDER_SOURCE },
                OR: [{ paymentStatus: 'Paid' }, { invoices: { some: { status: 'PAID' } } }],
            },
            select: { subtotal: true, discountAmount: true },
        })
        return orders.reduce(
            (total, order) =>
                total.plus(new Prisma.Decimal(order.subtotal ?? 0)).minus(new Prisma.Decimal(order.discountAmount ?? 0)),
            new Prisma.Decimal(0),
        )
    }

    /** For the reseller page: where the current term stands. */
    async summary(
        companyId: string,
        profile: { customerId: string; activatedAt: Date; termStartedAt: Date | null; termEndsAt: Date | null },
        now = new Date(),
    ) {
        const policy = await this.policy(companyId)
        const start = profile.termStartedAt ?? profile.activatedAt
        const purchased = await this.purchasesBetween(companyId, profile.customerId, start, now)
        return {
            mode: policy.mode,
            termStartedAt: start,
            termEndsAt: profile.termEndsAt,
            graceEndsAt: profile.termEndsAt ? graceEnd(policy, profile.termEndsAt) : null,
            minimumPurchase: policy.minPurchase.toFixed(2),
            purchased: purchased.toFixed(2),
            remaining: Prisma.Decimal.max(policy.minPurchase.minus(purchased), 0).toFixed(2),
        }
    }

    /** Ended terms of active resellers. Runs hourly; each profile changes once per decision. */
    async evaluateDue(now = new Date()) {
        const policies = new Map<string, MembershipPolicy>()
        const policyFor = async (companyId: string) => {
            if (!policies.has(companyId)) policies.set(companyId, await this.policy(companyId))
            return policies.get(companyId)!
        }
        const counts = { renewed: 0, expired: 0, waiting: 0 }
        let cursor: string | undefined
        for (let seen = 0; seen < MAX_PER_RUN; ) {
            const due = await this.prisma.crmResellerProfile.findMany({
                where: {
                    status: 'ACTIVE',
                    termEndsAt: { lte: now },
                    ...(cursor ? { id: { gt: cursor } } : {}),
                },
                orderBy: { id: 'asc' },
                take: PAGE_SIZE,
                select: {
                    id: true,
                    companyId: true,
                    customerId: true,
                    resellerCode: true,
                    registrationId: true,
                    activatedAt: true,
                    termStartedAt: true,
                    termEndsAt: true,
                },
            })
            if (!due.length) break
            cursor = due[due.length - 1].id
            seen += due.length
            for (const row of due) {
                try {
                    const outcome = await this.evaluate(row as typeof row & { termEndsAt: Date }, await policyFor(row.companyId), now)
                    if (outcome === 'RENEW') counts.renewed += 1
                    else if (outcome === 'EXPIRE') counts.expired += 1
                    else if (outcome === 'WAIT') counts.waiting += 1
                } catch (error) {
                    this.logger.error(
                        `Membership check for ${row.resellerCode} failed: ${error instanceof Error ? error.message : String(error)}`,
                    )
                }
            }
            if (due.length < PAGE_SIZE) break
        }
        return counts
    }

    private async evaluate(
        row: {
            id: string
            companyId: string
            customerId: string
            resellerCode: string
            registrationId: string
            activatedAt: Date
            termStartedAt: Date | null
            termEndsAt: Date
        },
        policy: MembershipPolicy,
        now: Date,
    ) {
        const start = row.termStartedAt ?? row.activatedAt
        const windowEnd = new Date(Math.min(now.getTime(), graceEnd(policy, row.termEndsAt).getTime()))
        const purchased = await this.purchasesBetween(row.companyId, row.customerId, start, windowEnd)
        const decision = membershipDecision({ policy, termEndsAt: row.termEndsAt, purchased, now })
        if (decision === 'WAIT') return decision

        const guard = { id: row.id, status: 'ACTIVE', termEndsAt: row.termEndsAt }
        await this.prisma.$transaction(async (tx) => {
            let data: Prisma.CrmResellerProfileUpdateManyMutationInput
            let change: { field: string; from: unknown; to: unknown; summary: string }
            if (decision === 'LIFETIME') {
                data = { termEndsAt: null }
                change = { field: 'membership', from: row.termEndsAt, to: null, summary: 'Membership is now lifetime' }
            } else if (decision === 'RENEW') {
                const nextEnd = termEnd(policy, row.termEndsAt)
                data = { termStartedAt: row.termEndsAt, termEndsAt: nextEnd }
                change = {
                    field: 'membership',
                    from: row.termEndsAt,
                    to: nextEnd,
                    summary: `Membership renewed to ${nextEnd?.toISOString().slice(0, 10)}: ${peso(purchased)} bought, minimum ${peso(policy.minPurchase)}`,
                }
            } else {
                const reason =
                    policy.mode === 'FIXED_TERM'
                        ? 'Membership term ended'
                        : `Membership expired: ${peso(purchased)} bought, minimum ${peso(policy.minPurchase)}`
                data = { status: 'EXPIRED', statusReason: reason, statusChangedBy: null, statusChangedAt: now }
                change = { field: 'resellerStatus', from: 'ACTIVE', to: 'EXPIRED', summary: `${reason} (${row.resellerCode})` }
            }
            const result = await tx.crmResellerProfile.updateMany({ where: guard, data })
            if (result.count === 0) return
            await this.messages.recordSystemOn(tx, { resellerRegistrationId: row.registrationId }, [change], null)
        })
        return decision
    }
}
