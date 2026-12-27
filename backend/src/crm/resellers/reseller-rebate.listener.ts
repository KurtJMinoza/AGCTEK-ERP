import { Injectable, Logger } from '@nestjs/common'
import { OnEvent } from '@nestjs/event-emitter'
import { Decimal } from '@prisma/client/runtime/library'
import { unwrapSdEventPayload } from '../../sd/sd-event-envelope'
import {
    SD_EVENTS,
    type SdReturnRefundPaidPayload,
    type SdSalesInvoicePaidPayload,
} from '../../sd/sd-event.types'
import { CrmResellerRebateService } from './reseller-rebate.service'

type OrderEvent = { salesOrderId?: string; idempotencyKey?: string }
type RefundEvent = OrderEvent & {
    totalAmount?: string
    taxAmount?: string
    refundNumber?: string
}
type CreditEvent = OrderEvent & { salesReturnId?: string; creditAmount?: string }

/**
 * Paid orders earn a recruiter rebate. Voids, refunds and returns claw it back.
 * A failure is logged and does not fail the sale.
 */
@Injectable()
export class CrmResellerRebateListener {
    private readonly logger = new Logger(CrmResellerRebateListener.name)

    constructor(private readonly rebates: CrmResellerRebateService) {}

    @OnEvent(SD_EVENTS.SALES_INVOICE_PAID, { suppressErrors: false })
    async onInvoicePaid(raw: unknown) {
        const event = unwrapSdEventPayload<SdSalesInvoicePaidPayload>(raw)
        await this.accrue(event.salesOrderId, event.invoiceNumber)
    }

    @OnEvent(SD_EVENTS.POS_SALE_COMPLETED, { suppressErrors: false })
    async onPosSale(raw: unknown) {
        const event = unwrapSdEventPayload<OrderEvent>(raw)
        await this.accrue(event.salesOrderId, event.salesOrderId)
    }

    @OnEvent(SD_EVENTS.POS_COLLECTION_COMPLETED, { suppressErrors: false })
    async onPosCollection(raw: unknown) {
        const event = unwrapSdEventPayload<OrderEvent>(raw)
        await this.accrue(event.salesOrderId, event.salesOrderId)
    }

    @OnEvent(SD_EVENTS.POS_SALE_VOIDED, { suppressErrors: false })
    async onPosVoid(raw: unknown) {
        const event = unwrapSdEventPayload<OrderEvent>(raw)
        if (!event.salesOrderId) return
        await this.reverse(
            event.salesOrderId,
            null,
            'POS_VOID',
            `pos-void:${event.salesOrderId}`,
        )
    }

    @OnEvent(SD_EVENTS.POS_SALE_REFUNDED, { suppressErrors: false })
    async onPosRefund(raw: unknown) {
        const event = unwrapSdEventPayload<RefundEvent>(raw)
        if (!event.salesOrderId || !event.totalAmount) return
        const base = Decimal.max(
            new Decimal(event.totalAmount).minus(event.taxAmount ?? 0),
            0,
        )
        await this.reverse(
            event.salesOrderId,
            base,
            'POS_REFUND',
            event.idempotencyKey ?? `pos-refund:${event.refundNumber ?? event.salesOrderId}`,
        )
    }

    @OnEvent(SD_EVENTS.RETURN_REFUND_PAID, { suppressErrors: false })
    async onReturnRefund(raw: unknown) {
        const event = unwrapSdEventPayload<SdReturnRefundPaidPayload>(raw)
        const base = Decimal.max(
            new Decimal(event.totalAmount).minus(event.taxAmount ?? 0),
            0,
        )
        await this.reverse(event.salesOrderId, base, 'RETURN_REFUND', event.idempotencyKey)
    }

    @OnEvent(SD_EVENTS.SALES_RETURN_CREDIT_AUTHORIZED, { suppressErrors: false })
    async onReturnCredit(raw: unknown) {
        const event = unwrapSdEventPayload<CreditEvent>(raw)
        if (!event.salesOrderId || !event.creditAmount) return
        await this.reverse(
            event.salesOrderId,
            new Decimal(event.creditAmount),
            'RETURN_CREDIT',
            event.idempotencyKey ?? `sd-return-credit:${event.salesReturnId ?? event.salesOrderId}`,
        )
    }

    private async accrue(salesOrderId: string | undefined, label: string | undefined) {
        if (!salesOrderId) return
        try {
            await this.rebates.accrueForPaidOrder(salesOrderId)
        } catch (error) {
            this.logger.error(
                `Reseller rebate for ${label ?? salesOrderId} failed: ${
                    error instanceof Error ? error.message : String(error)
                }`,
            )
        }
    }

    private async reverse(
        salesOrderId: string,
        refundBase: Decimal | null,
        reason: string,
        idempotencyKey: string,
    ) {
        try {
            await this.rebates.reverse({ salesOrderId, refundBase, reason, idempotencyKey })
        } catch (error) {
            this.logger.error(
                `Reseller rebate reversal for ${salesOrderId} failed: ${
                    error instanceof Error ? error.message : String(error)
                }`,
            )
        }
    }
}
