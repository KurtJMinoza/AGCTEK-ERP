import { extPlatformAccountingStatus, extPlatformSettlementPostingStatus } from './ext-platform-accounting-status'

describe('external platform accounting status', () => {
    it('does not report posted accounting while FICO events have no journals', () => {
        expect(extPlatformAccountingStatus('FULLY_POSTED', [
            { eventType: 'GoodsIssuePosted', status: 'DEAD_LETTER', journalEntryId: null },
            { eventType: 'ExtPlatformSaleApproved', status: 'RETRY_SCHEDULED', journalEntryId: null },
        ], { revenue: true, cogs: true })).toBe('POSTING_FAILED')
    })

    it('reflects both independently posted journals', () => {
        const events = [
            { eventType: 'GoodsIssuePosted', status: 'CONSUMED', journalEntryId: 'cogs-1', journalStatus: 'POSTED' },
            { eventType: 'ExtPlatformSaleApproved', status: 'PENDING', journalEntryId: null },
        ]
        expect(extPlatformAccountingStatus('FULLY_POSTED', events, { revenue: true, cogs: true })).toBe('PARTIALLY_POSTED')
        events[1] = { eventType: 'ExtPlatformSaleApproved', status: 'CONSUMED', journalEntryId: 'revenue-1', journalStatus: 'POSTED' }
        expect(extPlatformAccountingStatus('NOT_POSTED', events, { revenue: true, cogs: true })).toBe('FULLY_POSTED')
    })

    it('does not treat a consumed event with an unposted journal as posted', () => {
        expect(extPlatformAccountingStatus('FULLY_POSTED', [
            { eventType: 'ExtPlatformSaleApproved', status: 'CONSUMED', journalEntryId: 'je-1', journalStatus: 'DRAFT' },
        ], { revenue: true, cogs: false })).toBe('NOT_POSTED')
    })

    it('requires incurred platform fees before marking the transaction fully posted', () => {
        const revenue = { eventType: 'ExtPlatformSaleApproved', status: 'CONSUMED', journalEntryId: 'revenue-1', journalStatus: 'POSTED' }
        const gi = { eventType: 'GoodsIssuePosted', status: 'CONSUMED', journalEntryId: 'gi-1', journalStatus: 'POSTED' }
        expect(extPlatformAccountingStatus('FULLY_POSTED', [revenue, gi], { revenue: true, cogs: true, fees: true })).toBe('PARTIALLY_POSTED')
        const fees = { eventType: 'ExtPlatformFeesIncurred', status: 'CONSUMED', journalEntryId: 'fees-1', journalStatus: 'POSTED' }
        expect(extPlatformAccountingStatus('NOT_POSTED', [revenue, gi, fees], { revenue: true, cogs: true, fees: true })).toBe('FULLY_POSTED')
    })

    it('reports a posting failure even when another required journal already posted', () => {
        expect(extPlatformAccountingStatus('FULLY_POSTED', [
            { eventType: 'ExtPlatformSaleApproved', status: 'FAILED', journalEntryId: 'PS-2026-000020', journalStatus: 'POSTED' },
            { eventType: 'GoodsIssuePosted', status: 'CONSUMED', journalEntryId: 'GI-2026-000004', journalStatus: 'POSTED' },
        ], { revenue: true, cogs: true })).toBe('POSTING_FAILED')
    })

    it('keeps completed revenue and inventory partial while marketplace payout is pending', () => {
        const events = [
            { eventType: 'ExtPlatformSaleApproved', status: 'CONSUMED', journalEntryId: 'revenue-1', journalStatus: 'POSTED' },
            { eventType: 'GoodsIssuePosted', status: 'CONSUMED', journalEntryId: 'gi-1', journalStatus: 'POSTED' },
            { eventType: 'ExtPlatformMarketplaceSettlement', status: 'PENDING', journalEntryId: null, journalStatus: null },
        ]
        expect(extPlatformAccountingStatus('FULLY_POSTED', events, { revenue: true, cogs: true, settlement: true })).toBe('PARTIALLY_POSTED')
        events[2] = { eventType: 'ExtPlatformMarketplaceSettlement', status: 'CONSUMED', journalEntryId: 'settlement-1', journalStatus: 'POSTED' }
        expect(extPlatformAccountingStatus('PARTIALLY_POSTED', events, { revenue: true, cogs: true, settlement: true })).toBe('FULLY_POSTED')
    })

    it('reports awaiting settlement when revenue and inventory are posted and settlement is deferred', () => {
        expect(extPlatformAccountingStatus('PARTIALLY_POSTED', [
            { eventType: 'ExtPlatformSaleApproved', status: 'CONSUMED', journalEntryId: 'revenue-1', journalStatus: 'POSTED' },
            { eventType: 'GoodsIssuePosted', status: 'CONSUMED', journalEntryId: 'gi-1', journalStatus: 'POSTED' },
            { eventType: 'ExtPlatformMarketplaceSettlement', status: 'PENDING', journalEntryId: null, journalStatus: null },
        ], { revenue: true, cogs: true, settlement: false, awaitingSettlement: true })).toBe('AWAITING_SETTLEMENT')
    })

    it('keeps a partial payout open while settlement clearing is still required', () => {
        expect(extPlatformAccountingStatus('AWAITING_SETTLEMENT', [
            { eventType: 'ExtPlatformSaleApproved', status: 'CONSUMED', journalEntryId: 'revenue-1', journalStatus: 'POSTED' },
            { eventType: 'GoodsIssuePosted', status: 'CONSUMED', journalEntryId: 'gi-1', journalStatus: 'POSTED' },
            { eventType: 'ExtPlatformMarketplaceSettlement', status: 'PENDING', journalEntryId: null, journalStatus: null },
        ], { revenue: true, cogs: true, settlement: true })).toBe('PARTIALLY_POSTED')
    })

    it('uses a posted linked journal even when the event consumer status is stale', () => {
        expect(extPlatformAccountingStatus('NOT_POSTED', [
            { eventType: 'ExtPlatformSaleApproved', status: 'PENDING', journalEntryId: 'revenue-1', journalStatus: 'POSTED' },
        ], { revenue: true, cogs: false })).toBe('FULLY_POSTED')
    })

    it('reports an active posting as POSTING', () => {
        expect(extPlatformAccountingStatus('NOT_POSTED', [
            { eventType: 'ExtPlatformSaleApproved', status: 'PROCESSING', journalEntryId: null },
        ], { revenue: true, cogs: false })).toBe('POSTING')
    })

    it('preserves a reversal as the terminal accounting lifecycle state', () => {
        expect(extPlatformAccountingStatus('FULLY_POSTED', [], {
            revenue: true,
            cogs: true,
            reversed: true,
        })).toBe('REVERSED')
    })
})

describe('external platform settlement posting status', () => {
    const base = {
        required: true,
        transactionStatus: 'COMPLETED',
        transactionSettlementStatus: 'PENDING',
        hasMarketplaceReceivable: true,
        receivableOriginalAmount: '20000',
        receivableOpenAmount: '20000',
        settlements: [] as Array<{ status: string; journalStatus?: string | null; reversalJournalStatus?: string | null }>,
    }

    it('does not mark a required, not-yet-recorded marketplace payout NOT_REQUIRED', () => {
        expect(extPlatformSettlementPostingStatus(base)).toBe('AWAITING_SETTLEMENT')
        expect(extPlatformSettlementPostingStatus({ ...base, required: false })).toBe('NOT_REQUIRED')
    })

    it('reports partial reconciliation while marketplace AR remains open', () => {
        expect(extPlatformSettlementPostingStatus({
            ...base,
            transactionSettlementStatus: 'PARTIAL',
            receivableOpenAmount: '5000',
            settlements: [{ status: 'POSTED', journalStatus: 'POSTED' }],
        })).toBe('PARTIALLY_SETTLED')
    })

    it('reports settlement processing for a recorded but not posted payout', () => {
        expect(extPlatformSettlementPostingStatus({ ...base, settlements: [{ status: 'MATCHED' }] })).toBe('POSTING')
    })

    it('reports POSTED only after posted journals fully clear marketplace AR', () => {
        expect(extPlatformSettlementPostingStatus({
            ...base,
            transactionSettlementStatus: 'SETTLED',
            receivableOpenAmount: '0',
            settlements: [{ status: 'POSTED', journalStatus: 'POSTED' }],
        })).toBe('POSTED')
    })

    it('reports actual posting failures and posted reversals', () => {
        expect(extPlatformSettlementPostingStatus({ ...base, settlements: [{ status: 'EXCEPTION' }] })).toBe('POSTING_FAILED')
        expect(extPlatformSettlementPostingStatus({
            ...base,
            settlements: [{ status: 'REVERSED', reversalJournalStatus: 'POSTED' }],
        })).toBe('REVERSED')
    })
})
