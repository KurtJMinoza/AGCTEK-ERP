/** Accounting status is a projection of required events and posted FICO journals. */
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
        settlement?: boolean
        /** Fee/payout accounting is intentionally deferred until marketplace payout. */
        awaitingSettlement?: boolean
        reversed?: boolean
    },
) {
    const posted = (eventType: string) => events.some((event) =>
        event.eventType === eventType &&
        Boolean(event.journalEntryId) &&
        event.journalStatus === 'POSTED',
    )
    if (required.reversed) return 'REVERSED'
    const hasFailure = events.some((event) =>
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
    const settlement = !required.settlement || posted('ExtPlatformMarketplaceSettlement')
    const coreComplete = revenue && cogs && fees
    const postedRequiredCount =
        (required.revenue && posted('ExtPlatformSaleApproved') ? 1 : 0) +
        (required.cogs && posted('GoodsIssuePosted') ? 1 : 0) +
        (required.fees && fees ? 1 : 0)
    const requiredCount = Number(required.revenue) + Number(required.cogs) + Number(Boolean(required.fees)) + Number(Boolean(required.settlement))

    if (required.awaitingSettlement && coreComplete) return 'AWAITING_SETTLEMENT'
    if (hasFailure) return 'POSTING_FAILED'
    if (requiredCount > 0 && revenue && cogs && fees && settlement) return 'FULLY_POSTED'
    if (!postedRequiredCount) {
        const pending = events.some((event) => ['PROCESSING', 'PENDING', 'RETRY_SCHEDULED'].includes(event.status))
        return pending ? 'POSTING' : 'NOT_POSTED'
    }
    if (requiredCount > 1) return 'PARTIALLY_POSTED'
    return 'PARTIALLY_POSTED'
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
    if (state.transactionStatus === 'REVERSED' || state.transactionSettlementStatus === 'REVERSED') return 'REVERSED'

    const settlements = state.settlements
    const active = settlements.filter((item) => item.status !== 'REVERSED')
    const reversed = settlements.filter((item) => item.status === 'REVERSED')
    if (active.length === 0 && reversed.length > 0 && reversed.every((item) => item.reversalJournalStatus === 'POSTED')) {
        return 'REVERSED'
    }
    if (active.some((item) => item.status === 'EXCEPTION' || (item.status === 'POSTED' && item.journalStatus !== 'POSTED'))) {
        return 'POSTING_FAILED'
    }
    if (state.transactionSettlementStatus === 'EXCEPTION') return 'POSTING_FAILED'

    const hasOpenAmount = state.receivableOpenAmount !== undefined && state.receivableOpenAmount !== null
    const openAmount = Number(state.receivableOpenAmount ?? 0)
    const originalAmount = Number(state.receivableOriginalAmount ?? 0)
    const hasAppliedSettlement = active.some((item) => item.status === 'POSTED' && item.journalStatus === 'POSTED')
    if (hasAppliedSettlement && openAmount > 0 && openAmount < originalAmount) {
        return 'PARTIALLY_SETTLED'
    }
    if (state.transactionSettlementStatus === 'PARTIAL') {
        return hasAppliedSettlement && openAmount >= originalAmount ? 'POSTING_FAILED' : 'POSTING'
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
