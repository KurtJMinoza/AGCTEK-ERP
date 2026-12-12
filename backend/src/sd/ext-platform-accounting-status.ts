/** Sales accounting status is a projection of currently required FICO journals.
 * Marketplace settlement and payout journals are intentionally outside this lifecycle.
 */
export function extPlatformAccountingStatus(
    _fallback: string,
    events: Array<{
        eventType: string
        status: string
        journalEntryId: string | null
        journalStatus?: string | null
    }>,
    required: {
        revenue: boolean
        cogs: boolean
        fees?: boolean
        reversed?: boolean
    },
) {
    const posted = (eventType: string) => events.some((event) =>
        event.eventType === eventType &&
        Boolean(event.journalEntryId) &&
        event.journalStatus === 'POSTED',
    )
    if (required.reversed) return 'REVERSED'
    const requiredEventTypes = new Set<string>()
    if (required.revenue) requiredEventTypes.add('ExtPlatformSaleApproved')
    if (required.cogs) requiredEventTypes.add('GoodsIssuePosted')
    if (required.fees) {
        requiredEventTypes.add('ExtPlatformFeesIncurred')
        requiredEventTypes.add('ExtPlatformFeeAccrued')
    }
    const requiredEvents = events.filter((event) => requiredEventTypes.has(event.eventType))
    const reversedJournal = requiredEvents.some((event) =>
        Boolean(event.journalEntryId) && event.journalStatus === 'REVERSED',
    )
    if (required.reversed || reversedJournal) return 'REVERSED'
    const hasFailure = requiredEvents.some((event) =>
        ['FAILED', 'DEAD_LETTER'].includes(event.status),
    )
    const revenue = !required.revenue || posted('ExtPlatformSaleApproved')
    const cogs = !required.cogs || posted('GoodsIssuePosted')
    const feeEvents = events.filter((event) =>
        ['ExtPlatformFeesIncurred', 'ExtPlatformFeeAccrued'].includes(event.eventType),
    )
    const fees = !required.fees || (feeEvents.length > 0 && feeEvents.every((event) =>
        event.status === 'CONSUMED' && Boolean(event.journalEntryId) && event.journalStatus === 'POSTED',
    ))
    const postedRequiredCount =
        (required.revenue && posted('ExtPlatformSaleApproved') ? 1 : 0) +
        (required.cogs && posted('GoodsIssuePosted') ? 1 : 0) +
        (required.fees && fees ? 1 : 0)
    const requiredCount = Number(required.revenue) + Number(required.cogs) + Number(Boolean(required.fees))

    if (hasFailure) return 'FAILED'
    if (requiredCount > 0 && revenue && cogs && fees) return 'POSTED'
    if (!postedRequiredCount) {
        const pending = requiredEvents.some((event) => ['PROCESSING', 'PENDING', 'RETRY_SCHEDULED'].includes(event.status))
        return pending ? 'POSTING' : 'NOT_POSTED'
    }
    return 'PARTIALLY_POSTED'
}

/** Canonical settlement lifecycle status, independent of sales journal posting. */
export function extPlatformFinancialSettlementStatus(state: {
    required: boolean
    transactionStatus?: string | null
    transactionSettlementStatus?: string | null
    hasMarketplaceReceivable: boolean
    receivableOpenAmount?: number | string | null
    settlements: Array<{ status: string; journalStatus?: string | null; reversalJournalStatus?: string | null }>
}) {
    if (!state.required) return 'NOT_REQUIRED'
    const posted = state.settlements.filter((item) => item.status !== 'REVERSED' && item.status === 'POSTED' && item.journalStatus === 'POSTED')
    const reversed = state.settlements.filter((item) => item.status === 'REVERSED')
    const open = state.receivableOpenAmount == null ? null : Number(state.receivableOpenAmount)
    if (posted.length && state.hasMarketplaceReceivable && open !== null && open <= 0.01) return 'SETTLED'
    if (posted.length && state.hasMarketplaceReceivable && open !== null && open > 0.01) return 'PARTIALLY_SETTLED'
    if (!posted.length && reversed.length && reversed.every((item) => item.reversalJournalStatus === 'POSTED')) return 'REVERSED'
    return 'PENDING'
}

export function extPlatformFeeRecognitionStatus(fees: Array<{
    estimatedAmount: { lte(value: number): boolean }
    recognitionPolicy: string
    postingStatus: string
}>): string {
    if (!fees.length) return 'NOT_REQUIRED'
    if (fees.every((fee) => fee.estimatedAmount.lte(0))) return 'NOT_REQUIRED'
    if (fees.some((fee) => fee.postingStatus === 'FAILED')) return 'POSTING_FAILED'
    if (fees.some((fee) => fee.postingStatus === 'PARTIALLY_POSTED')) return 'PARTIALLY_POSTED'
    if (fees.every((fee) => fee.estimatedAmount.lte(0) || fee.postingStatus === 'POSTED')) return 'POSTED'
    if (fees.every((fee) => fee.estimatedAmount.lte(0) || fee.recognitionPolicy === 'AT_SETTLEMENT')) return 'PENDING_RECOGNITION'
    if (fees.some((fee) => fee.postingStatus === 'PENDING')) return 'POSTING'
    return 'PENDING_RECOGNITION'
}

type MarketplaceSettlementState = {
    required: boolean
    transactionStatus?: string | null
    transactionSettlementStatus?: string | null
    hasMarketplaceReceivable: boolean
    receivableOpenAmount?: number | string | null
    receivableOriginalAmount?: number | string | null
    settlements: Array<{
        status: string
        journalStatus?: string | null
        reversalJournalStatus?: string | null
    }>
}

/** Resolve settlement independently from the revenue/inventory accounting lifecycle. */
export function extPlatformSettlementPostingStatus(state: MarketplaceSettlementState) {
    if (!state.required) return 'NOT_REQUIRED'
    const settlements = state.settlements
    const active = settlements.filter((item) => item.status !== 'REVERSED')
    const reversed = settlements.filter((item) => item.status === 'REVERSED')
    if (active.length === 0 && reversed.length > 0 && reversed.every((item) => item.reversalJournalStatus === 'POSTED')) {
        return 'REVERSED'
    }
    if (reversed.length > 0 && reversed.some((item) => item.reversalJournalStatus !== 'POSTED')) return 'POSTING_FAILED'
    if (active.some((item) => item.status === 'EXCEPTION' || (item.status === 'POSTED' && item.journalStatus !== 'POSTED'))) {
        return 'POSTING_FAILED'
    }

    const hasOpenAmount = state.receivableOpenAmount !== undefined && state.receivableOpenAmount !== null
    const openAmount = Number(state.receivableOpenAmount ?? 0)
    const originalAmount = Number(state.receivableOriginalAmount ?? 0)
    const hasAppliedSettlement = active.some((item) => item.status === 'POSTED' && item.journalStatus === 'POSTED')
    if (hasAppliedSettlement && openAmount > 0 && openAmount < originalAmount) {
        return 'PARTIALLY_SETTLED'
    }
    if (active.some((item) => ['DRAFT', 'UNMATCHED', 'MATCHED', 'ALLOCATED', 'PROCESSING'].includes(item.status)) ||
        active.some((item) => item.journalStatus && item.journalStatus !== 'POSTED')) {
        return 'POSTING'
    }

    if (active.length > 0 && active.every((item) => item.status === 'POSTED' && item.journalStatus === 'POSTED')) {
        if (state.hasMarketplaceReceivable && hasOpenAmount && openAmount <= 0.01) return 'POSTED'
        if (state.transactionSettlementStatus === 'SETTLED') return 'POSTING_FAILED'
    }

    // A required payout that has not started (or has no matched statement yet) is expected,
    // not a missing accounting posting.
    return 'AWAITING_SETTLEMENT'
}
