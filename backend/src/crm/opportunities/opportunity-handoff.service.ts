import {
    BadRequestException,
    ConflictException,
    HttpException,
    Injectable,
    NotFoundException,
} from '@nestjs/common'
import { Prisma, type CrmOpportunity } from '@prisma/client'
import { PrismaService } from '../../prisma/prisma.service'
import { PermissionsService } from '../../permissions/permissions.service'
import { QuotationService } from '../../sd/quotation.service'
import { SalesOrderService } from '../../sd/sales-order.service'
import { SalesInvoiceService } from '../../sd/sales-invoice.service'
import { CreateOpportunitySalesOrderDto, WinOpportunityDto } from './dto/opportunity.dto'
import { CrmMessagesService } from '../messages/crm-messages.service'
import {
    activeQuotationBlocks,
    CrmOpportunitiesService,
    lockOpportunity,
    wonUpdateData,
} from './opportunities.service'

type SdOrder = Awaited<ReturnType<SalesOrderService['findOne']>>

type SdOrderLike = {
    id: string
    orderNumber: string
    status: string
    channel: string
    source: string
    currency: string
    totalAmount: { toFixed(dp: number): string } | null
    lines: unknown[]
    createdAt: Date
    companyId?: string | null
    company?: {
        id: string
        code?: string | null
        name: string
        logoUrl?: string | null
    } | null
    branchId?: string | null
    branch?: { id: string; code?: string | null; name: string } | null
}

type HandoffUser = { id: string; role: string }

type HandoffLine = { productId: string; quantity: number }

type HandoffSourceInput = { lines?: HandoffLine[]; quotationId?: string; notes?: string }

const MAX_HANDOFF_ATTEMPTS = 3

/** The opportunity row no longer matches what the handoff read; checked again after rollback. */
class LinkConflict extends ConflictException {
    constructor() {
        super('Opportunity changed concurrently, reload and retry')
    }
}

type OrderSignalSource = {
    paymentMethod: string | null
    paymentStatus: string | null
    shippedAt: Date | null
    deliveredAt: Date | null
    proofOfDeliveryUrl: string | null
    courierName: string | null
    trackingNumber: string | null
}

/** Read-only order-to-cash signals for the opportunity page (links only; SD / SCM / FICO own them). */
export function orderSignals(
    order: OrderSignalSource,
    invoice: Awaited<ReturnType<SalesInvoiceService['statusForSalesOrder']>>,
) {
    return {
        payment: { method: order.paymentMethod, status: order.paymentStatus },
        delivery: {
            shippedAt: order.shippedAt,
            deliveredAt: order.deliveredAt,
            proofOfDelivery: Boolean(order.proofOfDeliveryUrl),
            courierName: order.courierName,
            trackingNumber: order.trackingNumber,
        },
        invoice,
        // No credit check runs in SD or FICO yet; CRM shows that instead of guessing.
        credit: { status: 'NOT_CHECKED' as const },
    }
}

/** The message SD gave for a refused handoff (Nest HTTP errors carry it in the response body). */
export function handoffErrorMessage(error: unknown): string {
    if (error instanceof HttpException) {
        const body = error.getResponse()
        const message =
            typeof body === 'string' ? body : (body as { message?: string | string[] }).message
        if (Array.isArray(message)) return message.join('; ')
        if (message) return message
    }
    return error instanceof Error && error.message ? error.message : 'unexpected error'
}

/** Read-only view of the SD order shown in CRM; SD stays the owner of the document. */
export function salesOrderSummary(order: SdOrderLike) {
    return {
        id: order.id,
        orderNumber: order.orderNumber,
        status: order.status,
        channel: order.channel,
        source: order.source,
        currency: order.currency,
        totalAmount: order.totalAmount === null ? null : order.totalAmount.toFixed(2),
        lineCount: order.lines.length,
        createdAt: order.createdAt,
        companyId: order.companyId ?? order.company?.id ?? null,
        companyName: order.company?.name ?? null,
        company: order.company
            ? {
                  id: order.company.id,
                  code: order.company.code ?? null,
                  name: order.company.name,
                  logoUrl: order.company.logoUrl ?? null,
              }
            : null,
        branchId: order.branchId ?? order.branch?.id ?? null,
        branchName: order.branch?.name ?? null,
        branch: order.branch
            ? {
                  id: order.branch.id,
                  code: order.branch.code ?? null,
                  name: order.branch.name,
              }
            : null,
    }
}

/**
 * Closed Won → SD handoff. Winning creates the SD order (ECOMMERCE / CRM) and commits
 * CLOSED_WON in one transaction, so an opportunity is never won by a failed handoff.
 * `sdSalesOrderId` is written once and never overwritten or cleared by CRM.
 */
@Injectable()
export class CrmOpportunityHandoffService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly opportunities: CrmOpportunitiesService,
        private readonly salesOrders: SalesOrderService,
        private readonly permissions: PermissionsService,
        private readonly quotations: QuotationService,
        private readonly messages: CrmMessagesService,
        private readonly invoices: SalesInvoiceService,
    ) {}

    /**
     * The linked SD order plus read-only O2C signals (payment, delivery / POD, invoice, credit)
     * read live from SD; CRM never writes any of them.
     */
    async salesOrder(id: string) {
        const opp = await this.findRow(id)
        if (!opp.sdSalesOrderId) {
            throw new NotFoundException('No SD sales order is linked to this opportunity')
        }
        const order = await this.salesOrders.findOne(opp.sdSalesOrderId)
        const invoice = await this.invoices.statusForSalesOrder(order.id)
        return { ...salesOrderSummary(order), signals: orderSignals(order, invoice) }
    }

    /** POST :id/win — idempotent: a won opportunity returns its linked order (`created: false`). */
    async win(id: string, dto: WinOpportunityDto, user: HandoffUser) {
        const current = await this.findRow(id)
        if (current.stage === 'CLOSED_WON') {
            if (current.sdSalesOrderId) return this.linkedResult(id, current.sdSalesOrderId)
            throw new ConflictException(
                'This opportunity is already Closed Won without an SD sales order; use Retry ERP handoff',
            )
        }
        await this.opportunities.assertCanWin(current)

        const guard = { id, stage: current.stage, updatedAt: current.updatedAt }
        if (current.sdSalesOrderId) {
            // Re-winning after a reopen keeps the order created the first time.
            const won = await this.prisma.$transaction(async (tx) => {
                const result = await tx.crmOpportunity.updateMany({
                    where: { ...guard, sdSalesOrderId: current.sdSalesOrderId },
                    data: wonUpdateData(user.id),
                })
                if (result.count > 0) {
                    await this.messages.recordSystem(tx, id, [
                        { field: 'stage', from: current.stage, to: 'CLOSED_WON' },
                    ], user.id)
                }
                return result
            })
            if (won.count === 0) throw new LinkConflict()
            return this.linkedResult(id, current.sdSalesOrderId)
        }

        return this.handoff(
            current,
            dto,
            user,
            (tx, salesOrderId) =>
                tx.crmOpportunity.updateMany({
                    where: { ...guard, sdSalesOrderId: null },
                    data: { ...wonUpdateData(user.id), sdSalesOrderId: salesOrderId },
                }),
            (fresh) => fresh.stage === 'CLOSED_WON' && !!fresh.sdSalesOrderId,
        )
    }

    /** Retry ERP handoff: Closed Won without an SD order (e.g. won before the handoff existed). */
    async createSalesOrder(id: string, dto: CreateOpportunitySalesOrderDto, user: HandoffUser) {
        const current = await this.findRow(id)
        if (current.sdSalesOrderId) return this.linkedResult(id, current.sdSalesOrderId)
        if (current.stage !== 'CLOSED_WON') {
            throw new ConflictException(
                'Close the opportunity as won (POST /crm/opportunities/:id/win) to create its SD sales order',
            )
        }
        return this.handoff(
            current,
            dto,
            user,
            (tx, salesOrderId) =>
                tx.crmOpportunity.updateMany({
                    where: { id, stage: 'CLOSED_WON', sdSalesOrderId: null },
                    data: { sdSalesOrderId: salesOrderId, updatedBy: user.id },
                }),
            (fresh) => !!fresh.sdSalesOrderId,
        )
    }

    /**
     * Creates (or finds) the SD order and runs `link` in one transaction. A unique-key
     * collision or stale row rolls everything back; the opportunity is then re-read and
     * either already `done` (concurrent / earlier handoff won) or the transaction retried.
     */
    private async handoff(
        current: CrmOpportunity,
        dto: HandoffSourceInput,
        user: HandoffUser,
        link: (tx: Prisma.TransactionClient, salesOrderId: string) => Promise<{ count: number }>,
        done: (fresh: CrmOpportunity) => boolean,
    ) {
        if (dto.quotationId && dto.lines?.length) {
            throw new BadRequestException('Send either a quotation or lines, not both')
        }
        await this.permissions.assertPermission({ role: user.role }, 'sd.sales-orders', 'create')
        let source: Awaited<ReturnType<typeof this.commercialSource>>
        try {
            source = await this.commercialSource(current.id, dto)
        } catch (error) {
            // A concurrent handoff may have just converted the quotation this request relied on.
            const fresh = await this.findRow(current.id)
            if (done(fresh)) return this.linkedResult(current.id, fresh.sdSalesOrderId!)
            throw error
        }

        const input = {
            crmOpportunityId: current.id,
            customerId: current.customerId,
            ...source,
            notes: this.handoffNotes(current, dto.notes),
            salesOwnerId: current.assignedTo ?? user.id,
            createdBy: user.id,
        }

        for (let attempt = 0; attempt < MAX_HANDOFF_ATTEMPTS; attempt++) {
            try {
                const result = await this.prisma.$transaction(async (tx) => {
                    await lockOpportunity(tx, current.id)
                    if (source.lines) {
                        const active = await this.quotations.findActiveForOpportunity(tx, current.id)
                        if (active) throw this.quotationNotUsed(active)
                    }
                    const order = await this.salesOrders.createFromCrmOpportunity(input, {
                        tx,
                        attempt,
                    })
                    if (order.customerId !== current.customerId) {
                        throw new ConflictException(
                            `SD order ${order.orderNumber} was already created for this opportunity with a different customer; resolve it in SD`,
                        )
                    }
                    const linked = await link(tx, order.salesOrderId)
                    if (linked.count === 0) throw new LinkConflict()
                    if (current.stage !== 'CLOSED_WON') {
                        await this.messages.recordSystem(tx, current.id, [
                            { field: 'stage', from: current.stage, to: 'CLOSED_WON' },
                        ], user.id)
                    }
                    return order
                })
                return this.result(
                    current.id,
                    await this.salesOrders.findOne(result.salesOrderId),
                    result.created,
                )
            } catch (error) {
                const retryable = this.salesOrders.isRetryableCrmHandoffConflict(error)
                if (!retryable && !(error instanceof LinkConflict)) {
                    await this.recordHandoffFailure(current, error, user.id)
                    throw error
                }
                const fresh = await this.findRow(current.id)
                if (done(fresh)) return this.linkedResult(current.id, fresh.sdSalesOrderId!)
                if (!retryable) throw error
            }
        }
        throw new ConflictException('Could not create the SD sales order; retry')
    }

    /**
     * SD refused the order (e.g. customer not active, not billable in PHP): the win rolled back, so
     * the reason is kept on the opportunity feed for the rep. Never masks the original error.
     */
    private async recordHandoffFailure(current: CrmOpportunity, error: unknown, userId: string) {
        if (!(error instanceof HttpException) || error.getStatus() >= 500) return
        const reason = handoffErrorMessage(error)
        try {
            await this.messages.recordSystem(
                this.prisma,
                current.id,
                [
                    {
                        field: 'handoff',
                        from: current.stage,
                        to: 'FAILED',
                        summary: `Closed Won hand-off to SD failed: ${reason}`,
                    },
                ],
                userId,
            )
        } catch {
            // The rep still gets the original SD error from the request.
        }
    }

    /**
     * Where the order's lines come from. Overdue quotations are expired first (own statement, so
     * the expiry persists even when this returns 409). A DRAFT blocks the win; a SENT / ACCEPTED
     * quotation must be used (explicitly or by default) and cannot be bypassed with lines.
     */
    private async commercialSource(
        opportunityId: string,
        dto: HandoffSourceInput,
    ): Promise<{ quotationId: string; lines?: undefined } | { lines: HandoffLine[]; quotationId?: undefined }> {
        await this.quotations.expireOverdue(this.prisma, opportunityId)
        if (dto.quotationId) {
            const quote = await this.quotations.findOne(dto.quotationId)
            if (quote.status === 'EXPIRED') {
                throw new ConflictException({
                    code: 'QUOTATION_EXPIRED',
                    message: `Quotation ${quote.quotationNumber} rev ${quote.revision} has expired; revise it or close the opportunity with product lines`,
                    quotationId: quote.id,
                })
            }
            return { quotationId: quote.id }
        }
        const active = await this.quotations.findActiveForOpportunity(this.prisma, opportunityId)
        if (active?.status === 'DRAFT') {
            throw new ConflictException({
                code: 'QUOTATION_DRAFT_PENDING',
                message: `Quotation ${active.quotationNumber} rev ${active.revision} is still a DRAFT; send or cancel the draft quotation first`,
                quotationId: active.id,
            })
        }
        if (active) {
            if (dto.lines?.length) throw this.quotationNotUsed(active)
            return { quotationId: active.id }
        }
        if (!dto.lines?.length) {
            throw new BadRequestException(
                'At least one SD product line is required to create the sales order',
            )
        }
        return { lines: dto.lines.map((l) => ({ productId: l.productId, quantity: l.quantity })) }
    }

    private quotationNotUsed(active: { id: string; quotationNumber: string; revision: number; status: string }) {
        return activeQuotationBlocks(
            active,
            active.status === 'DRAFT'
                ? 'send or cancel the draft quotation first'
                : 'close the opportunity from the quotation or cancel it first',
        )
    }

    private async linkedResult(id: string, salesOrderId: string) {
        return this.result(id, await this.salesOrders.findOne(salesOrderId), false)
    }

    private async result(id: string, order: SdOrder, created: boolean) {
        return {
            opportunity: await this.opportunities.findOne(id),
            salesOrder: salesOrderSummary(order),
            created,
        }
    }

    private handoffNotes(
        opp: { id: string; name: string; currency: string; amount: { toFixed(dp: number): string } | null },
        notes?: string,
    ) {
        const parts = [`CRM opportunity "${opp.name}" (${opp.id})`]
        if (opp.amount !== null) {
            parts.push(`Estimated amount (CRM): ${opp.currency} ${opp.amount.toFixed(2)}`)
        }
        const extra = notes?.trim()
        if (extra) parts.push(extra)
        return parts.join('\n')
    }

    private async findRow(id: string) {
        const row = await this.prisma.crmOpportunity.findUnique({ where: { id } })
        if (!row) throw new NotFoundException('Opportunity not found')
        return row
    }
}
