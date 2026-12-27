import { Prisma } from '@prisma/client'
import { addUtcMonths } from './rebate-engine'

export const MEMBERSHIP_MODES = ['VOLUME_RENEWAL', 'FIXED_TERM', 'LIFETIME'] as const
export type MembershipMode = (typeof MEMBERSHIP_MODES)[number]

export type MembershipPolicy = {
    mode: MembershipMode
    termMonths: number
    minPurchase: Prisma.Decimal
    graceDays: number
}

export const DEFAULT_MEMBERSHIP_POLICY: MembershipPolicy = {
    mode: 'VOLUME_RENEWAL',
    termMonths: 12,
    minPurchase: new Prisma.Decimal(0),
    graceDays: 30,
}

const DAY_MS = 24 * 60 * 60 * 1000

/** End of a term that starts at `start`. Lifetime membership has none. */
export function termEnd(policy: MembershipPolicy, start: Date): Date | null {
    return policy.mode === 'LIFETIME' ? null : addUtcMonths(start, policy.termMonths)
}

export function graceEnd(policy: MembershipPolicy, termEndsAt: Date): Date {
    return new Date(termEndsAt.getTime() + policy.graceDays * DAY_MS)
}

export type MembershipDecision = 'RENEW' | 'WAIT' | 'EXPIRE' | 'LIFETIME'

/**
 * What to do with a term that has ended. Purchases made during the grace
 * period still count toward the ended term.
 */
export function membershipDecision(input: {
    policy: MembershipPolicy
    termEndsAt: Date
    purchased: Prisma.Decimal
    now: Date
}): MembershipDecision {
    const { policy } = input
    if (policy.mode === 'LIFETIME') return 'LIFETIME'
    if (policy.mode === 'VOLUME_RENEWAL' && input.purchased.gte(policy.minPurchase)) return 'RENEW'
    if (input.now.getTime() < graceEnd(policy, input.termEndsAt).getTime()) return 'WAIT'
    return 'EXPIRE'
}
