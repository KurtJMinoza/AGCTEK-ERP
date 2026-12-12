import { MM_DOMAIN_EVENTS } from '../mm/common/mm-domain-events.types'
import type { MmIntegrationEventEnvelope } from '../mm/common/mm-integration-event.types'

import { SdMmEventConsumer } from './sd-mm-event.consumer'

const envelope = (
    overrides: Partial<MmIntegrationEventEnvelope> = {},
): MmIntegrationEventEnvelope => ({
    eventId: 'evt-1',
    eventType: MM_DOMAIN_EVENTS.RESERVATION_CREATED,
    eventVersion: 'v1',
    occurredAt: '2026-12-03T09:00:00Z',
    companyId: 'co-1',
    sourceModule: 'SD',
    sourceEntityType: 'SALES_ORDER',
    sourceEntityId: 'so-1',
    correlationId: 'corr-1',
    payload: {
        sourceDocumentType: 'SALES_ORDER',
        sourceDocumentId: 'so-1',
        lines: [],
    },
    ...overrides,
})

describe('SdMmEventConsumer', () => {
    const consumer = {
        handleIdempotent: jest.fn(
            async ({ handler }: { handler: () => Promise<void> }) => handler(),
        ),
    }
    const salesOrders = {
        applyReservationCreated: jest.fn().mockResolvedValue(undefined),
        applyReservationReleased: jest.fn().mockResolvedValue(undefined),
    }

    beforeEach(() => jest.clearAllMocks())

    it('processes sales order reservation events', async () => {
        const service = new SdMmEventConsumer(
            consumer as never,
            salesOrders as never,
        )

        await service.handleMmIntegrationEvent(envelope())

        expect(consumer.handleIdempotent).toHaveBeenCalledTimes(1)
        expect(salesOrders.applyReservationCreated).toHaveBeenCalledTimes(1)
    })

    it('ignores external platform reservation events', async () => {
        const service = new SdMmEventConsumer(
            consumer as never,
            salesOrders as never,
        )

        await service.handleMmIntegrationEvent(
            envelope({
                sourceEntityType: 'EXT_PLATFORM_SALE',
                sourceEntityId: 'tx-1',
                payload: {
                    sourceDocumentType: 'EXT_PLATFORM_SALE',
                    sourceDocumentId: 'tx-1',
                    lines: [],
                },
            }),
        )

        expect(consumer.handleIdempotent).not.toHaveBeenCalled()
        expect(salesOrders.applyReservationCreated).not.toHaveBeenCalled()
    })
})
