import { Decimal } from '@prisma/client/runtime/library'

const MONEY_TOLERANCE = new Decimal('0.01')

function money(value: Decimal | number | string | null | undefined) {
    return new Decimal(value?.toString?.() ?? value ?? 0)
}

/** Lifecycle status from original vs remaining open amount. */
export function apOpenItemStatusFromBalance(
    originalAmount: Decimal | number | string,
    openAmount: Decimal | number | string,
    reversed = false,
): 'OPEN' | 'PARTIALLY_CLEARED' | 'CLEARED' | 'REVERSED' {
    if (reversed) return 'REVERSED'
    const original = money(originalAmount)
    const open = money(openAmount)
    if (open.abs().lte(MONEY_TOLERANCE)) return 'CLEARED'
    if (original.minus(open).abs().lte(MONEY_TOLERANCE)) return 'OPEN'
    return 'PARTIALLY_CLEARED'
}

/** Remaining open amount from original payable and active allocation totals. */
export function apDeriveOpenAmount(input: {
    originalAmount: Decimal | number | string
    allocatedPayments: Decimal | number | string
    allocatedClearings: Decimal | number | string
    /** Phase 13 residual transfers out of this open item. */
    residualTransferredOut?: Decimal | number | string
}): Decimal {
    return money(input.originalAmount)
        .minus(money(input.allocatedPayments))
        .minus(money(input.allocatedClearings))
        .minus(money(input.residualTransferredOut ?? 0))
        .toDecimalPlaces(4)
}

export type ApAllocationMode = 'FULL' | 'PARTIAL' | 'RESIDUAL_ITEM'

export function resolveApAllocationMode(
    mode: string | null | undefined,
    allocated: Decimal | number | string,
    openAmount: Decimal | number | string,
): { mode: ApAllocationMode; error?: string } {
    const requested = (mode ?? '').trim().toUpperCase()
    const amt = money(allocated)
    const open = money(openAmount)
    if (requested === 'RESIDUAL_ITEM') {
        if (!amt.gt(0) || amt.gte(open.minus(new Decimal('0.01')))) {
            return {
                mode: 'PARTIAL',
                error:
                    'RESIDUAL_ITEM requires a partial allocation strictly less than the remaining open amount.',
            }
        }
        return { mode: 'RESIDUAL_ITEM' }
    }
    if (amt.minus(open).abs().lte(new Decimal('0.01'))) return { mode: 'FULL' }
    if (requested === 'FULL') {
        return {
            mode: 'PARTIAL',
            error: 'FULL allocation requires the amount to equal the remaining open amount.',
        }
    }
    return { mode: 'PARTIAL' }
}

export function parseApOpenItemStatusFilter(
    raw?: string,
): { in: string[] } | string | undefined {
    if (!raw?.trim()) {
        return { in: ['OPEN', 'PARTIALLY_CLEARED'] }
    }
    const tokens = raw
        .split(',')
        .map((part) => part.trim().toUpperCase())
        .filter(Boolean)
    if (!tokens.length || tokens.includes('ALL')) return undefined
    if (tokens.length === 1) return tokens[0]
    return { in: tokens }
}
