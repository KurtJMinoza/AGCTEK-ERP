import type { MmAccountingDispatchPayload } from '../mm/common/mm-accounting-event.types'
import { FicoAccountingEventProcessorService } from './fico-accounting-event-processor.service'

describe('FicoAccountingEventProcessorService', () => {
    it('syncs a posted external-platform revenue reversal to AR without creating a collection', async () => {
        const createFromAccountingEvent = jest.fn().mockResolvedValue({
            created: true,
            duplicate: false,
            journalEntryId: 'sr-journal-26',
        })
        const reconcileExternalPlatformSalesReversal = jest.fn().mockResolvedValue({
            created: true,
            reasonCode: 'SALES_REVERSAL',
        })
        const postMarketplaceSettlementCollection = jest.fn()
        const accountsReceivable = {
            supportsAccountingPayload: jest.fn().mockReturnValue(false),
            reconcileExternalPlatformSalesReversal,
            postMarketplaceSettlementCollection,
        }
        const processor = new FicoAccountingEventProcessorService(
            {} as never,
            { createFromAccountingEvent } as never,
            { emit: jest.fn() } as never,
            accountsReceivable as never,
        )

        await processor.processDispatch({
            schemaVersion: 'v2',
            eventType: 'ExtPlatformSaleVoided',
            documentType: 'EXT_PLATFORM_VOID',
            documentId: 'ept-26',
            transactionId: 'ept-26',
            companyId: 'company-1',
            sourceModule: 'SD',
            transactionDate: '2026-12-09',
            postingDate: '2026-12-09',
            currencyCode: 'PHP',
            accountingEffects: [],
            lines: [],
            financiallyRelevant: true,
            reversalReason: 'Payment problem',
            reversalOfJournalId: 'ps-journal-26',
        } as MmAccountingDispatchPayload)

        expect(createFromAccountingEvent).toHaveBeenCalledTimes(1)
        expect(reconcileExternalPlatformSalesReversal).toHaveBeenCalledWith({
            companyId: 'company-1',
            transactionId: 'ept-26',
            reversalJournalEntryId: 'sr-journal-26',
            reason: 'Payment problem',
        })
        expect(postMarketplaceSettlementCollection).not.toHaveBeenCalled()
    })
})
