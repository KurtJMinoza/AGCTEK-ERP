import {
    Injectable,
    BadRequestException,
    NotFoundException,
} from '@nestjs/common'
import { EventEmitter2 } from '@nestjs/event-emitter'
import { PrismaService } from '../../prisma/prisma.service'
import { MmAccountingEventService } from '../common/mm-accounting-event.service'
import { MM_ACCOUNTING_EFFECT_HINTS } from '../common/mm-accounting-event.types'
import { Decimal } from '@prisma/client/runtime/library'
import { MatchToleranceService } from './match-tolerance.service'
import { SupplierInvoiceService } from './supplier-invoice.service'
import { ApproveInvoiceDto } from './dto/three-way-match.dto'

type LineOutcome = {
    lineId: string
    matchStatus: string
    matchedQuantity: Decimal
    quantityVariance: Decimal
    priceVariance: Decimal
    taxVariance: Decimal
    exceptions: Array<{
        varianceType: string
        severity: string
        message: string
        poSnapshot: any
        grSnapshot: any
        invoiceSnapshot: any
    }>
}

@Injectable()
export class ThreeWayMatchService {
    constructor(
        private prisma: PrismaService,
        private tolerances: MatchToleranceService,
        private invoices: SupplierInvoiceService,
        private events: EventEmitter2,
        private accountingEvents: MmAccountingEventService,
    ) {}

    async matchPreview(invoiceId: string) {
        const inv = await this.invoices.findOne(invoiceId)
        const outcomes = await this.evaluate(inv)
        const comparison = await this.buildComparison(inv, outcomes)
        return {
            invoiceId,
            matchingMode: inv.matchingMode ?? 'THREE_WAY',
            headerStatus: this.rollUp(outcomes),
            matchingStatus: this.toMatchingStatus(this.rollUp(outcomes)),
            lines: outcomes,
            comparison,
            paymentBlockReason: inv.paymentBlocked
                ? 'Payment control status is PAYMENT_BLOCKED'
                : null,
            requiredActions: this.requiredActions(outcomes, inv),
        }
    }

    async runMatch(invoiceId: string) {
        const inv = await this.invoices.findOne(invoiceId)
        const lifecycleOk = ['SUBMITTED', 'UNDER_REVIEW'].includes(
            inv.lifecycleStatus ?? '',
        )
        const legacyOk = [
            'SUBMITTED',
            'VARIANCE',
            'BLOCKED',
            'PARTIALLY_MATCHED',
        ].includes(inv.status)
        if (!lifecycleOk && !legacyOk) {
            throw new BadRequestException(
                `Cannot run match from status ${inv.lifecycleStatus ?? inv.status}`,
            )
        }

        const outcomes = await this.evaluate(inv)
        const headerStatus = this.rollUp(outcomes)
        const matchingStatus = this.toMatchingStatus(headerStatus)

        // Clear prior open exceptions for re-run
        await this.prisma.mmMatchException.deleteMany({
            where: { invoiceId, status: { in: ['OPEN', 'ACKNOWLEDGED'] } },
        })

        for (const o of outcomes) {
            await this.prisma.mmSupplierInvoiceLine.update({
                where: { id: o.lineId },
                data: {
                    matchStatus: o.matchStatus,
                    matchedQuantity: o.matchedQuantity,
                    quantityVariance: o.quantityVariance,
                    priceVariance: o.priceVariance,
                    taxVariance: o.taxVariance,
                },
            })

            for (const ex of o.exceptions) {
                const created = await this.prisma.mmMatchException.create({
                    data: {
                        invoiceId,
                        invoiceLineId: o.lineId,
                        purchaseOrderId: inv.purchaseOrderId,
                        varianceType: ex.varianceType,
                        severity: ex.severity,
                        message: ex.message,
                        poSnapshot: ex.poSnapshot,
                        grSnapshot: ex.grSnapshot,
                        invoiceSnapshot: ex.invoiceSnapshot,
                        status: 'OPEN',
                        paymentBlocked: true,
                        notifiedAt: new Date(),
                    },
                })
                this.events.emit('match.exception.created', created)
            }
        }

        const paymentEligible =
            headerStatus === 'MATCHED' || headerStatus === 'PARTIALLY_MATCHED'
        const paymentBlocked = !paymentEligible || Boolean(inv.paymentBlocked)

        await this.prisma.mmSupplierInvoice.update({
            where: { id: invoiceId },
            data: {
                status: headerStatus,
                matchStatus: headerStatus,
                lifecycleStatus: 'UNDER_REVIEW',
                matchingStatus,
                paymentEligible,
                paymentBlocked,
                paymentControlStatus: paymentBlocked
                    ? 'PAYMENT_BLOCKED'
                    : 'UNBLOCKED',
                matchedAt: paymentEligible ? new Date() : null,
            },
        })

        if (paymentEligible && !inv.invoicedApplied) {
            await this.applyInvoicedQuantities(inv, outcomes)
            await this.prisma.mmSupplierInvoice.update({
                where: { id: invoiceId },
                data: { invoicedApplied: true },
            })
        }

        return this.invoices.findOne(invoiceId)
    }

    async approve(invoiceId: string, dto: ApproveInvoiceDto = {}) {
        const inv = await this.invoices.findOne(invoiceId)
        const matchOk =
            ['MATCHED', 'PARTIALLY_MATCHED'].includes(inv.status) ||
            ['MATCHED', 'PARTIALLY_MATCHED', 'EXCEPTION_APPROVED'].includes(
                inv.matchingStatus ?? '',
            )
        if (!matchOk) {
            throw new BadRequestException(
                'Only matched or exception-approved invoices can be approved',
            )
        }
        if (!inv.paymentEligible) {
            throw new BadRequestException('Invoice is not payment-eligible')
        }
        const openExceptions = (inv.exceptions ?? []).filter(
            (ex: any) =>
                ['OPEN', 'ACKNOWLEDGED'].includes(ex.status) &&
                ex.severity === 'BLOCKED',
        )
        if (openExceptions.length) {
            throw new BadRequestException(
                'Open blocked match exceptions must be resolved or waived before approval.',
            )
        }
        if (inv.postingStatus === 'POSTED' || inv.lifecycleStatus === 'POSTED') {
            throw new BadRequestException('Invoice has already been posted.')
        }
        const supplierInvoiceDocs = (inv.attachments ?? []).filter(
            (a: { documentType?: string }) => a.documentType === 'SUPPLIER_INVOICE',
        )
        if (!supplierInvoiceDocs.length) {
            throw new BadRequestException(
                'Upload a SUPPLIER_INVOICE supporting document before approval/posting.',
            )
        }

        // 1) Approve first (AP bridge requires approvedAt/By).
        // 2) Persist durable accounting event.
        // 3) Only then mark postingStatus=PENDING — never PENDING without an event.
        const approvedAt = new Date()
        const approved = await this.prisma.mmSupplierInvoice.update({
            where: { id: invoiceId },
            data: {
                approvedBy: dto.approvedBy ?? null,
                approvedAt,
                lifecycleStatus: 'APPROVED',
                status: inv.status,
            },
            include: {
                lines: true,
                exceptions: true,
                supplier: true,
                purchaseOrder: true,
                currency: true,
                attachments: { where: { deletedAt: null } },
            },
        })

        try {
            await this.emitAccountingEvent({ ...inv, ...approved })
        } catch (error) {
            await this.prisma.mmSupplierInvoice.update({
                where: { id: invoiceId },
                data: { postingStatus: 'FAILED' },
            })
            throw error
        }

        // If the in-process consumer already posted, do not downgrade POSTED → PENDING.
        await this.prisma.mmSupplierInvoice.updateMany({
            where: {
                id: invoiceId,
                postingStatus: { notIn: ['POSTED', 'FAILED', 'REVERSED'] },
            },
            data: { postingStatus: 'PENDING' },
        })
        return this.invoices.findOne(invoiceId)
    }

    private async evaluate(inv: any): Promise<LineOutcome[]> {
        const tol = await this.tolerances.resolveForPo(inv.purchaseOrderId)
        const matchingMode = inv.matchingMode ?? 'THREE_WAY'
        const po = await this.prisma.mmPurchaseOrder.findUnique({
            where: { id: inv.purchaseOrderId },
            include: { lines: true },
        })
        if (!po) throw new NotFoundException('Purchase order not found')

        const outcomes: LineOutcome[] = []

        // Header hard checks applied to all lines
        const headerExceptions: LineOutcome['exceptions'] = []
        if (inv.supplierId !== po.supplierId) {
            headerExceptions.push({
                varianceType: 'SUPPLIER',
                severity: 'BLOCKED',
                message: 'Invoice supplier does not match PO supplier',
                poSnapshot: { supplierId: po.supplierId, poNumber: po.poNumber },
                grSnapshot: null,
                invoiceSnapshot: {
                    supplierId: inv.supplierId,
                    invoiceNumber: inv.invoiceNumber,
                },
            })
        }
        const invCurrency = inv.currencyId ?? null
        const poCurrency = po.currencyId ?? null
        if (invCurrency && poCurrency && invCurrency !== poCurrency) {
            headerExceptions.push({
                varianceType: 'CURRENCY',
                severity: 'BLOCKED',
                message: 'Invoice currency does not match PO currency',
                poSnapshot: { currencyId: poCurrency, poNumber: po.poNumber },
                grSnapshot: null,
                invoiceSnapshot: {
                    currencyId: invCurrency,
                    invoiceNumber: inv.invoiceNumber,
                },
            })
        }

        for (const line of inv.lines) {
            const exceptions = [...headerExceptions]
            const poLine = po.lines.find(
                (l: any) => l.id === line.purchaseOrderLineId,
            )
            let matchStatus = 'MATCHED'
            let matchedQuantity = new Decimal(0)
            let quantityVariance = new Decimal(0)
            let priceVariance = new Decimal(0)
            let taxVariance = new Decimal(0)

            const invQty = new Decimal(line.invoicedQuantity)
            const invPrice = new Decimal(line.unitPrice)
            const invTax = new Decimal(line.taxAmount)

            if (!poLine) {
                exceptions.push({
                    varianceType: 'MATERIAL',
                    severity: 'BLOCKED',
                    message: 'PO line missing for invoice line',
                    poSnapshot: { purchaseOrderLineId: line.purchaseOrderLineId },
                    grSnapshot: null,
                    invoiceSnapshot: { lineId: line.id },
                })
                outcomes.push({
                    lineId: line.id,
                    matchStatus: 'BLOCKED',
                    matchedQuantity: new Decimal(0),
                    quantityVariance: invQty,
                    priceVariance: new Decimal(0),
                    taxVariance: new Decimal(0),
                    exceptions,
                })
                continue
            }

            if (poLine.materialId !== line.materialId) {
                exceptions.push({
                    varianceType: 'MATERIAL',
                    severity: 'BLOCKED',
                    message: 'Invoice material does not match PO line material',
                    poSnapshot: {
                        materialId: poLine.materialId,
                        lineNumber: poLine.lineNumber,
                    },
                    grSnapshot: null,
                    invoiceSnapshot: {
                        materialId: line.materialId,
                        lineNumber: line.lineNumber,
                    },
                })
            }

            const poQty = new Decimal(poLine.quantity)
            let previouslyInvoiced = new Decimal(poLine.invoicedQuantity ?? 0)
            // Draft / cancelled / reversed never consume; if this invoice already
            // applied matched qty, exclude it so re-match does not double-count.
            if (inv.invoicedApplied) {
                previouslyInvoiced = Decimal.max(
                    previouslyInvoiced.minus(line.matchedQuantity ?? line.invoicedQuantity),
                    0,
                )
            }
            const remainingInvoiceable = Decimal.max(poQty.minus(previouslyInvoiced), 0)
            const allocatedGr = (line.receipts ?? []).reduce(
                (s: Decimal, r: any) => s.plus(r.allocatedQuantity),
                new Decimal(0),
            )
            const grLines = (line.receipts ?? []).map((r: any) => ({
                goodsReceiptLineId: r.goodsReceiptLineId,
                documentNumber: r.goodsReceiptLine?.receipt?.documentNumber,
                allocatedQuantity: Number(r.allocatedQuantity),
                grQuantity: Number(r.goodsReceiptLine?.quantity ?? 0),
            }))

            // Concurrent invoices must not over-allocate the same GR quantity.
            for (const r of line.receipts ?? []) {
                const grQty = new Decimal(r.goodsReceiptLine?.quantity ?? 0)
                const usedElsewhere =
                    await this.prisma.mmSupplierInvoiceLineReceipt.aggregate({
                        where: {
                            goodsReceiptLineId: r.goodsReceiptLineId,
                            invoiceLineId: { not: line.id },
                            invoiceLine: {
                                invoice: {
                                    lifecycleStatus: {
                                        notIn: ['CANCELLED', 'REVERSED'],
                                    },
                                },
                            },
                        },
                        _sum: { allocatedQuantity: true },
                    })
                const alreadyUsed = new Decimal(usedElsewhere._sum.allocatedQuantity ?? 0)
                const remainingGr = Decimal.max(grQty.minus(alreadyUsed), 0)
                if (new Decimal(r.allocatedQuantity).gt(remainingGr)) {
                    exceptions.push({
                        varianceType: 'QUANTITY',
                        severity: 'BLOCKED',
                        message: `GR allocation ${r.allocatedQuantity} exceeds remaining receivable ${remainingGr} on goods receipt line (already allocated ${alreadyUsed})`,
                        poSnapshot: { poLineId: poLine.id },
                        grSnapshot: {
                            goodsReceiptLineId: r.goodsReceiptLineId,
                            grQuantity: Number(grQty),
                            alreadyAllocated: Number(alreadyUsed),
                            remaining: Number(remainingGr),
                        },
                        invoiceSnapshot: {
                            allocatedQuantity: Number(r.allocatedQuantity),
                            lineNumber: line.lineNumber,
                        },
                    })
                }
            }

            // Quantity vs remaining PO invoiceable (both modes)
            if (invQty.gt(remainingInvoiceable)) {
                const overTol = remainingInvoiceable
                    .mul(tol.overDeliveryPct)
                    .div(100)
                const over = invQty.minus(remainingInvoiceable)
                if (over.gt(overTol)) {
                    quantityVariance = over
                    exceptions.push({
                        varianceType: 'QUANTITY',
                        severity: 'BLOCKED',
                        message: `Invoiced qty ${invQty} exceeds remaining invoiceable ${remainingInvoiceable} beyond over-delivery tolerance`,
                        poSnapshot: {
                            poLineId: poLine.id,
                            poQty: Number(poQty),
                            previouslyInvoiced: Number(previouslyInvoiced),
                            remainingInvoiceable: Number(remainingInvoiceable),
                        },
                        grSnapshot: null,
                        invoiceSnapshot: {
                            invoicedQuantity: Number(invQty),
                            lineNumber: line.lineNumber,
                        },
                    })
                }
            }

            let qtyDiffOverGr = new Decimal(0)
            let qtyTolAbs = new Decimal(0)
            if (matchingMode === 'THREE_WAY') {
                // Quantity: invoice vs allocated GR
                qtyTolAbs = allocatedGr.mul(tol.quantityTolerancePct).div(100)
                qtyDiffOverGr = invQty.minus(allocatedGr)
                if (qtyDiffOverGr.gt(qtyTolAbs)) {
                    quantityVariance = qtyDiffOverGr
                    exceptions.push({
                        varianceType: 'QUANTITY',
                        severity: 'BLOCKED',
                        message: `Invoiced qty ${invQty} exceeds received qty ${allocatedGr} beyond tolerance (unmatched ${qtyDiffOverGr})`,
                        poSnapshot: {
                            poLineId: poLine.id,
                            poQty: Number(poLine.quantity),
                            receivedQuantity: Number(poLine.receivedQuantity),
                            invoicedQuantity: Number(poLine.invoicedQuantity),
                        },
                        grSnapshot: {
                            allocatedGr: Number(allocatedGr),
                            unmatchedQuantity: Number(qtyDiffOverGr),
                            lines: grLines,
                        },
                        invoiceSnapshot: {
                            invoicedQuantity: Number(invQty),
                            lineNumber: line.lineNumber,
                        },
                    })
                }
            }

            // Price
            const poPrice = new Decimal(poLine.unitPrice)
            const priceDiff = invPrice.minus(poPrice).abs()
            const priceTol = Decimal.max(
                poPrice.mul(tol.priceTolerancePct).div(100),
                tol.absoluteToleranceAmount,
            )
            if (priceDiff.gt(priceTol)) {
                priceVariance = invPrice.minus(poPrice)
                exceptions.push({
                    varianceType: 'PRICE',
                    severity: 'BLOCKED',
                    message: `Invoice unit price ${invPrice} vs PO ${poPrice} exceeds tolerance`,
                    poSnapshot: { unitPrice: Number(poPrice) },
                    grSnapshot: null,
                    invoiceSnapshot: { unitPrice: Number(invPrice) },
                })
            }

            // Tax — expected proportional to PO line tax * (invQty / poQty)
            const expectedTax = poQty.gt(0)
                ? new Decimal(poLine.tax).mul(invQty).div(poQty)
                : new Decimal(0)
            taxVariance = invTax.minus(expectedTax)
            const taxTol = Decimal.max(
                expectedTax.mul(tol.taxTolerancePct).div(100),
                Decimal.max(tol.absoluteToleranceAmount, tol.roundingToleranceAmount),
            )
            if (taxVariance.abs().gt(taxTol)) {
                exceptions.push({
                    varianceType: 'TAX',
                    severity: 'BLOCKED',
                    message: `Invoice tax ${invTax} vs expected ${expectedTax} exceeds tolerance`,
                    poSnapshot: {
                        poTax: Number(poLine.tax),
                        expectedTax: Number(expectedTax),
                    },
                    grSnapshot: null,
                    invoiceSnapshot: { taxAmount: Number(invTax) },
                })
            }

            const hasBlocked = exceptions.some((e) => e.severity === 'BLOCKED')
            const hasVariance = exceptions.length > 0

            if (hasBlocked) {
                matchStatus = 'BLOCKED'
                matchedQuantity = new Decimal(0)
            } else if (hasVariance) {
                matchStatus = 'VARIANCE'
                matchedQuantity = new Decimal(0)
            } else {
                matchedQuantity = invQty
                if (matchingMode === 'THREE_WAY') {
                    const remainingReceivable = new Decimal(
                        poLine.receivedQuantity,
                    ).minus(poLine.invoicedQuantity)
                    if (
                        remainingReceivable.gt(0) &&
                        invQty.lt(remainingReceivable) &&
                        !qtyDiffOverGr.gt(qtyTolAbs)
                    ) {
                        matchStatus = 'PARTIALLY_MATCHED'
                    } else {
                        matchStatus = 'MATCHED'
                    }
                } else if (invQty.lt(remainingInvoiceable)) {
                    matchStatus = 'PARTIALLY_MATCHED'
                } else {
                    matchStatus = 'MATCHED'
                }
            }

            outcomes.push({
                lineId: line.id,
                matchStatus,
                matchedQuantity,
                quantityVariance,
                priceVariance,
                taxVariance,
                exceptions,
            })
        }

        return outcomes
    }

    private rollUp(outcomes: LineOutcome[]): string {
        if (outcomes.some((o) => o.matchStatus === 'BLOCKED')) return 'BLOCKED'
        if (outcomes.some((o) => o.matchStatus === 'VARIANCE')) return 'VARIANCE'
        if (outcomes.some((o) => o.matchStatus === 'PARTIALLY_MATCHED')) {
            return 'PARTIALLY_MATCHED'
        }
        return 'MATCHED'
    }

    private toMatchingStatus(headerStatus: string) {
        if (headerStatus === 'MATCHED') return 'MATCHED'
        if (headerStatus === 'PARTIALLY_MATCHED') return 'PARTIALLY_MATCHED'
        if (headerStatus === 'VARIANCE' || headerStatus === 'BLOCKED') {
            return 'VARIANCE_DETECTED'
        }
        return 'PENDING'
    }

    private requiredActions(outcomes: LineOutcome[], inv: any) {
        const actions: string[] = []
        if (outcomes.some((o) => o.matchStatus === 'BLOCKED')) {
            actions.push('Resolve blocked quantity/price/tax exceptions or waive within policy')
        }
        if (outcomes.some((o) => o.matchStatus === 'VARIANCE')) {
            actions.push('Review variance exceptions before approval')
        }
        if (inv.paymentBlocked) {
            actions.push('Clear payment block before settlement')
        }
        const hasSupplierInvoiceDoc = (inv.attachments ?? []).some(
            (a: { documentType?: string }) => a.documentType === 'SUPPLIER_INVOICE',
        )
        if (!hasSupplierInvoiceDoc) {
            actions.push('Upload SUPPLIER_INVOICE supporting document before approval')
        }
        if (
            hasSupplierInvoiceDoc &&
            !actions.length &&
            ['MATCHED', 'PARTIALLY_MATCHED'].includes(this.rollUp(outcomes))
        ) {
            actions.push('Approve invoice to release AP posting')
        }
        return actions
    }

    private async buildComparison(inv: any, outcomes: LineOutcome[]) {
        const po = await this.prisma.mmPurchaseOrder.findUnique({
            where: { id: inv.purchaseOrderId },
            include: { lines: true },
        })
        const quantityRows = (inv.lines ?? []).map((line: any) => {
            const poLine = po?.lines.find((l: any) => l.id === line.purchaseOrderLineId)
            const outcome = outcomes.find((o) => o.lineId === line.id)
            const poQty = Number(poLine?.quantity ?? 0)
            const received = Number(poLine?.receivedQuantity ?? 0)
            const previouslyInvoiced = Number(poLine?.invoicedQuantity ?? 0)
            const current = Number(line.invoicedQuantity ?? 0)
            const remaining = Math.max(poQty - previouslyInvoiced, 0)
            return {
                lineId: line.id,
                lineNumber: line.lineNumber,
                materialId: line.materialId,
                materialCode: line.material?.materialCode ?? null,
                materialName: line.material?.name ?? null,
                poQuantity: poQty,
                receivedQuantity: received,
                previouslyInvoiced,
                currentInvoiceQuantity: current,
                remainingInvoiceable: remaining,
                quantityVariance: Number(outcome?.quantityVariance ?? 0),
                matchStatus: outcome?.matchStatus ?? line.matchStatus,
            }
        })
        const amountRows = (inv.lines ?? []).map((line: any) => {
            const poLine = po?.lines.find((l: any) => l.id === line.purchaseOrderLineId)
            const outcome = outcomes.find((o) => o.lineId === line.id)
            const poPrice = Number(poLine?.unitPrice ?? 0)
            const invPrice = Number(line.unitPrice ?? 0)
            const qty = Number(line.invoicedQuantity ?? 0)
            const allocatedGr = (line.receipts ?? []).reduce(
                (sum: number, r: any) => sum + Number(r.allocatedQuantity ?? 0),
                0,
            )
            return {
                lineId: line.id,
                lineNumber: line.lineNumber,
                poUnitPrice: poPrice,
                invoiceUnitPrice: invPrice,
                grValuation: allocatedGr * poPrice,
                invoiceNet: qty * invPrice,
                priceVariance: Number(outcome?.priceVariance ?? invPrice - poPrice),
                taxVariance: Number(outcome?.taxVariance ?? 0),
                lineTotal: Number(line.lineTotal ?? 0),
            }
        })
        return { quantityRows, amountRows }
    }

    private async applyInvoicedQuantities(inv: any, outcomes: LineOutcome[]) {
        for (const o of outcomes) {
            if (!['MATCHED', 'PARTIALLY_MATCHED'].includes(o.matchStatus)) {
                continue
            }
            const line = inv.lines.find((l: any) => l.id === o.lineId)
            if (!line) continue
            const qty = o.matchedQuantity
            await this.prisma.mmPurchaseOrderLine.update({
                where: { id: line.purchaseOrderLineId },
                data: { invoicedQuantity: { increment: qty } },
            })
        }
    }

    private async emitAccountingEvent(inv: any) {
        const payload = {
            sourceModule: 'THREE_WAY_MATCH',
            documentType: 'SUPPLIER_INVOICE',
            documentId: inv.id,
            companyId: inv.companyId,
            supplierId: inv.supplierId,
            purchaseOrderId: inv.purchaseOrderId,
            paymentEligible: true,
            paymentBlocked: Boolean(inv.paymentBlocked),
            invoiceNumber: inv.invoiceNumber,
            invoiceDate: inv.invoiceDate,
            postingDate: inv.postingDate ?? inv.invoiceDate,
            baselineDate: inv.baselineDate ?? inv.invoiceDate,
            dueDate: inv.dueDate ?? null,
            taxCodeId: inv.taxCodeId ?? null,
            withholdingTaxCodeId: inv.withholdingTaxCodeId ?? null,
            taxAmount: Number(inv.taxAmount ?? 0),
            totalAmount: Number(inv.totalAmount ?? 0),
            eventHint: 'AP_INVOICE_MATCHED',
            lines: (inv.lines ?? []).map((l: any) => ({
                materialId: l.materialId,
                purchaseOrderLineId: l.purchaseOrderLineId,
                quantity: Number(l.invoicedQuantity),
                unitPrice: Number(l.unitPrice),
                taxAmount: Number(l.taxAmount),
                lineTotal: Number(l.lineTotal),
            })),
        }

        const record = await this.accountingEvents.recordStandalone(this.prisma, {
            eventType: 'SupplierInvoiceMatched',
            sourceModule: 'THREE_WAY_MATCH',
            documentType: 'SUPPLIER_INVOICE',
            documentId: inv.id,
            companyId: inv.companyId,
            postingDate: inv.postingDate ?? inv.invoiceDate ?? new Date(),
            currencyCode:
                inv.currency?.code ?? inv.purchaseOrder?.currency?.code ?? 'PHP',
            accountingEffects: [],
            lines: (inv.lines ?? []).map((l: any) => ({
                materialId: l.materialId,
                movementType: 'INVOICE_MATCH',
                quantity: Number(l.invoicedQuantity),
                unitCost: Number(l.unitPrice),
                totalCost: Number(l.lineTotal),
            })),
            extraPayload: payload,
            financiallyRelevant: true,
        })
        const dispatch = this.accountingEvents.toDispatchPayload(record)
        if (dispatch) {
            this.events.emit('accounting.entry.requested', dispatch)
        }
    }
}
