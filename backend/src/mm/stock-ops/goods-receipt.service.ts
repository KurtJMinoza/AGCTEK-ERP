import {
    Injectable,
    BadRequestException,
    NotFoundException,
    Inject,
    forwardRef,
} from '@nestjs/common'
import { EventEmitter2 } from '@nestjs/event-emitter'
import { Prisma } from '@prisma/client'
import { PrismaService } from '../../prisma/prisma.service'
import { toStatusCounts } from '../common/status-summary.util'
import { InventoryPostingService } from '../inventory/inventory-posting.service'
import { postingKey } from '../common/idempotency.util'
import { MmDomainEventsService } from '../common/mm-domain-events.service'
import { MmPostingPeriodGuard } from '../integration/fico/mm-posting-period.guard'
import { QualityInspectionService } from '../inbound/quality-inspection.service'
import { InspectionLotService } from '../receiving/inspection-lot.service'
import { InspectionLotLifecycleService } from '../quality/inspection-lot-lifecycle.service'
import { InspectionRequirementService } from '../receiving/inspection-requirement.service'
import { CreateGoodsReceiptDto } from './dto/create-goods-receipt.dto'
import {
    SubmitGoodsReceiptDto,
    VerifyGoodsReceiptDto,
} from './dto/goods-receipt-workflow.dto'
import { StockOpsQueryDto } from './dto/stock-ops-query.dto'
import { GoodsReceiptGrIsoService } from './goods-receipt-gr-iso.service'
import { Decimal } from '@prisma/client/runtime/library'

@Injectable()
export class GoodsReceiptService {
    constructor(
        private prisma: PrismaService,
        private postingService: InventoryPostingService,
        private events: EventEmitter2,
        private domainEvents: MmDomainEventsService,
        @Inject(forwardRef(() => QualityInspectionService))
        private qualityService: QualityInspectionService,
        @Inject(forwardRef(() => InspectionLotService))
        private inspectionLotService: InspectionLotService,
        private lotLifecycle: InspectionLotLifecycleService,
        private inspectionRequirement: InspectionRequirementService,
        private periodGuard: MmPostingPeriodGuard,
        private grIso: GoodsReceiptGrIsoService,
    ) {}

    async submit(id: string, dto: SubmitGoodsReceiptDto) {
        const doc = await this.findOneOrFail(id)
        if (doc.status !== 'DRAFT') {
            throw new BadRequestException(`Cannot submit: document is ${doc.status}`)
        }
        const updated = await this.prisma.mmGoodsReceipt.update({
            where: { id },
            data: {
                status: 'SUBMITTED',
                submittedAt: new Date(),
                submittedBy: dto.submittedBy.trim(),
            },
            include: { lines: { include: { material: true, uom: true } }, warehouse: true, supplier: true },
        })
        await this.grIso.writeAudit(id, 'SUBMIT', dto.submittedBy, doc.companyId, {
            newValue: { status: 'SUBMITTED' },
        })
        return updated
    }

    async verify(id: string, dto: VerifyGoodsReceiptDto) {
        const doc = await this.findOneOrFail(id)
        if (doc.status !== 'SUBMITTED') {
            throw new BadRequestException(
                `Cannot verify: document must be SUBMITTED (current: ${doc.status})`,
            )
        }
        for (const line of doc.lines) {
            const material = line.material ?? (await this.prisma.mmMaterial.findUnique({
                where: { id: line.materialId },
            }))
            if (!material) throw new BadRequestException('Material not found on line')
            if (material.batchManaged && !line.batchId) {
                throw new BadRequestException(
                    `Batch required for material ${material.materialCode ?? line.materialId}`,
                )
            }
            if (material.serialManaged && !line.serialNumberId) {
                throw new BadRequestException(
                    `Serial required for material ${material.materialCode ?? line.materialId}`,
                )
            }
        }
        const updated = await this.prisma.mmGoodsReceipt.update({
            where: { id },
            data: {
                status: 'VERIFIED',
                verifiedAt: new Date(),
                verifiedBy: dto.verifiedBy.trim(),
                verificationNotes: dto.verificationNotes?.trim() ?? null,
            },
            include: { lines: { include: { material: true, uom: true } }, warehouse: true, supplier: true },
        })
        await this.grIso.writeAudit(id, 'VERIFY', dto.verifiedBy, doc.companyId, {
            previousValue: { status: 'SUBMITTED' },
            newValue: { status: 'VERIFIED', notes: dto.verificationNotes ?? null },
        })
        return updated
    }

    async create(dto: CreateGoodsReceiptDto) {
        this.assertProductionReceiptContract(dto)
        const docNumber = await this.generateDocNumber('GR')

        if (dto.purchaseOrderId) {
            const po = await this.prisma.mmPurchaseOrder.findUnique({
                where: { id: dto.purchaseOrderId },
            })
            if (!po) throw new BadRequestException('Purchase order not found')
            const receivable = ['SENT', 'PARTIALLY_RECEIVED', 'APPROVED']
            if (!receivable.includes(po.status)) {
                throw new BadRequestException(`Cannot receive against PO in status ${po.status}`)
            }
        }

        const lines = dto.lines.map((l) => {
            const unitCost = new Decimal(l.unitCost ?? 0)
            const totalCost = l.totalCost !== undefined
                ? new Decimal(l.totalCost)
                : unitCost.mul(l.quantity)
            return {
                materialId: l.materialId,
                quantity: new Decimal(l.quantity),
                expectedQuantity: l.expectedQuantity != null ? new Decimal(l.expectedQuantity) : null,
                shortageQuantity: new Decimal(l.shortageQuantity ?? 0),
                overageQuantity: new Decimal(l.overageQuantity ?? 0),
                damagedQuantity: new Decimal(l.damagedQuantity ?? 0),
                rejectedQuantity: new Decimal(l.rejectedQuantity ?? 0),
                uomId: l.uomId,
                storageBinId: l.storageBinId ?? null,
                batchId: l.batchId ?? null,
                serialNumberId: l.serialNumberId ?? null,
                unitCost,
                totalCost,
                stockStatus: l.stockStatus ?? null,
                remarks: l.remarks ?? null,
                purchaseOrderLineId: l.purchaseOrderLineId ?? null,
                expectedReceiptLineId: l.expectedReceiptLineId ?? null,
                discrepancyFlag: l.discrepancyFlag ?? null,
            }
        })

        return this.prisma.mmGoodsReceipt.create({
            data: {
                documentNumber: docNumber,
                companyId: dto.companyId,
                warehouseId: dto.warehouseId,
                purchaseOrderId: dto.purchaseOrderId ?? null,
                expectedReceiptId: dto.expectedReceiptId ?? null,
                asnId: dto.asnId ?? null,
                supplierId: dto.supplierId ?? null,
                receiverId: dto.receiverId ?? null,
                postingDate: new Date(dto.postingDate),
                documentDate: new Date(dto.documentDate),
                stockStatus: dto.stockStatus ?? 'UNRESTRICTED',
                remarks: dto.remarks ?? null,
                createdBy: dto.createdBy ?? null,
                sourceDocumentType: dto.sourceDocumentType ?? null,
                sourceDocumentId: dto.sourceDocumentId ?? null,
                receiptPurpose: dto.receiptPurpose ?? 'PROCUREMENT',
                status: 'DRAFT',
                lines: { create: lines },
            },
            include: {
                lines: { include: { material: true, uom: true } },
                warehouse: true,
                supplier: true,
            },
        })
    }

    async post(
        id: string,
        opts?: { productionOrderId?: string; outputId?: string },
    ) {
        const doc = await this.findOneOrFail(id)
        if (doc.status !== 'VERIFIED') {
            throw new BadRequestException(
                `Cannot post: goods receipt must be VERIFIED (current: ${doc.status}). Submit and verify receiving first.`,
            )
        }

        if (doc.purchaseOrderId) {
            await this.applyPoReceiptTolerances(doc)
        }

        await this.periodGuard.assertCanPost(doc.companyId, doc.postingDate)

        const lineTxnIds: string[] = []

        const qiLines: Array<{
            goodsReceiptLineId: string
            materialId: string
            quantity: number
            samplingOverride?: 'FULL' | 'FIXED' | 'PERCENTAGE'
        }> = []
        for (const line of doc.lines) {
            // Putaway is disabled by design: stock must be received straight
            // into a storage bin to stay pickable. A GR posted without a bin
            // lands in warehouse limbo — counted by ATP but invisible to
            // allocation, so orders fail at "start fulfillment". Fall back to
            // the warehouse's receiving bin so posted stock is always pickable.
            const effectiveBinId =
                line.storageBinId ??
                (await this.resolveReceivingBinId(doc.warehouseId))
            const inspection = await this.inspectionRequirement.resolveInspectionRequirement({
                companyId: doc.companyId,
                materialId: line.materialId,
                supplierId: doc.supplierId,
                warehouseId: doc.warehouseId,
                expectedReceiptId: doc.expectedReceiptId ?? undefined,
                purchaseOrderId: doc.purchaseOrderId ?? undefined,
            })

            const lineStatus =
                line.stockStatus ??
                (inspection.inspectionRequired ? 'QUALITY_INSPECTION' : doc.stockStatus)
            const samplingOverride = inspection.samplingOverride

            // Good qty posts to inventory; damaged/rejected excluded from unrestricted/QI stock
            const goodQty = Math.max(
                0,
                Number(line.quantity) -
                    Number(line.damagedQuantity ?? 0) -
                    Number(line.rejectedQuantity ?? 0),
            )
            const damagedQty = Number(line.damagedQuantity ?? 0)

            if (goodQty > 0) {
                const txn = await this.postingService.postTransaction({
                    companyId: doc.companyId,
                    warehouseId: doc.warehouseId,
                    storageBinId: effectiveBinId ?? undefined,
                    materialId: line.materialId,
                    batchId: line.batchId ?? undefined,
                    serialNumberId: line.serialNumberId ?? undefined,
                    stockStatus: lineStatus,
                    movementType: 'RECEIPT',
                    quantity: goodQty,
                    uomId: line.uomId,
                    unitCost: Number(line.unitCost),
                    totalCost: Number(line.unitCost) * goodQty,
                    postingDate: doc.postingDate.toISOString(),
                    documentDate: doc.documentDate.toISOString(),
                    sourceModule: 'STOCK_OPS',
                    sourceDocumentType: 'GOODS_RECEIPT',
                    sourceDocumentId: doc.id,
                    sourceDocumentLineId: line.id,
                    idempotencyKey: postingKey('gr', doc.id, line.id, 'good'),
                    createdBy: doc.createdBy ?? undefined,
                })
                if (txn?.id) lineTxnIds.push(txn.id)

                if (lineStatus === 'QUALITY_INSPECTION') {
                    qiLines.push({
                        goodsReceiptLineId: line.id,
                        materialId: line.materialId,
                        quantity: goodQty,
                        samplingOverride,
                    })
                }
            }

            if (damagedQty > 0) {
                await this.postingService.postTransaction({
                    companyId: doc.companyId,
                    warehouseId: doc.warehouseId,
                    storageBinId: effectiveBinId ?? undefined,
                    materialId: line.materialId,
                    batchId: line.batchId ?? undefined,
                    serialNumberId: line.serialNumberId ?? undefined,
                    stockStatus: 'BLOCKED',
                    movementType: 'RECEIPT',
                    quantity: damagedQty,
                    uomId: line.uomId,
                    unitCost: Number(line.unitCost),
                    totalCost: Number(line.unitCost) * damagedQty,
                    postingDate: doc.postingDate.toISOString(),
                    documentDate: doc.documentDate.toISOString(),
                    sourceModule: 'STOCK_OPS',
                    sourceDocumentType: 'GOODS_RECEIPT',
                    sourceDocumentId: doc.id,
                    sourceDocumentLineId: line.id,
                    reasonCode: 'DAMAGED',
                    idempotencyKey: postingKey('gr', doc.id, line.id, 'damaged'),
                    createdBy: doc.createdBy ?? undefined,
                })
            }
        }

        if (doc.purchaseOrderId) {
            await this.updatePoReceivedQuantities(doc)
        }

        if (doc.expectedReceiptId) {
            await this.updateExpectedReceiptQuantities(doc)
        }

        const updated = await this.prisma.mmGoodsReceipt.update({
            where: { id },
            data: { status: 'POSTED' },
            include: {
                lines: { include: { material: true, uom: true } },
                warehouse: true,
                supplier: true,
            },
        })

        if (qiLines.length) {
            await this.inspectionLotService.createFromGoodsReceipt(doc.id, qiLines)
        }

        await this.grIso.syncVariancesAndHoldsFromPostedGr({
            id: doc.id,
            companyId: doc.companyId,
            warehouseId: doc.warehouseId,
            supplierId: doc.supplierId,
            createdBy: doc.createdBy,
            lines: doc.lines.map((l) => ({
                id: l.id,
                materialId: l.materialId,
                uomId: l.uomId,
                quantity: l.quantity,
                expectedQuantity: l.expectedQuantity,
                shortageQuantity: l.shortageQuantity ?? new Decimal(0),
                overageQuantity: l.overageQuantity ?? new Decimal(0),
                damagedQuantity: l.damagedQuantity ?? new Decimal(0),
                purchaseOrderLineId: l.purchaseOrderLineId,
                material: {
                    materialCode: l.material?.materialCode,
                    batchManaged: l.material?.batchManaged ?? false,
                    serialManaged: l.material?.serialManaged ?? false,
                },
            })),
        })
        await this.grIso.writeAudit(id, 'POST', doc.createdBy ?? undefined, doc.companyId, {
            newValue: { status: 'POSTED' },
        })
        const productionOrderId =
            opts?.productionOrderId ??
            (doc.sourceDocumentType === 'PRODUCTION_ORDER'
                ? doc.sourceDocumentId ?? undefined
                : undefined)

        const payload = {
            sourceModule: 'STOCK_OPS',
            documentType: 'GOODS_RECEIPT',
            documentId: doc.id,
            companyId: doc.companyId,
            supplierId: doc.supplierId ?? undefined,
            postingDate: doc.postingDate.toISOString(),
            warehouseId: doc.warehouseId,
            receiptPurpose: doc.receiptPurpose,
            productionOrderId,
            outputId: opts?.outputId,
            lines: doc.lines.map((l) => ({
                materialId: l.materialId,
                warehouseId: doc.warehouseId,
                movementType: 'RECEIPT',
                quantity: Number(l.quantity),
                unitCost: Number(l.unitCost),
                totalCost: Number(l.totalCost),
            })),
        }
        this.events.emit('goods-receipt.posted', { goodsReceiptId: doc.id })
        await this.domainEvents.goodsReceiptPosted({
            companyId: doc.companyId,
            goodsReceiptId: doc.id,
            payload,
            plantId: doc.warehouse?.plantId ?? null,
            documentReferences:
                productionOrderId
                    ? [
                          {
                              entityType: 'PRODUCTION_ORDER',
                              entityId: productionOrderId,
                          },
                          {
                              entityType: 'GOODS_RECEIPT',
                              entityId: doc.id,
                          },
                          ...lineTxnIds.map((txnId) => ({
                              entityType: 'INVENTORY_TRANSACTION',
                              entityId: txnId,
                          })),
                      ]
                    : undefined,
        })

        return updated
    }

    async cancel(id: string) {
        const doc = await this.findOneOrFail(id)
        if (!['DRAFT', 'SUBMITTED'].includes(doc.status)) {
            throw new BadRequestException(`Cannot cancel: document is ${doc.status}`)
        }
        return this.prisma.mmGoodsReceipt.update({
            where: { id },
            data: { status: 'CANCELLED' },
            include: { lines: true },
        })
    }

    async reverse(id: string, createdBy?: string) {
        const doc = await this.findOneOrFail(id)
        if (doc.status !== 'POSTED') {
            throw new BadRequestException(`Cannot reverse: document is ${doc.status}`)
        }

        // A receipt that already has an invoice/match or a supplier return must be
        // corrected through the documented workflow, not blindly reversed.
        const grirItems = await this.prisma.ficoGrIrOpenItem.findMany({
            where: { goodsReceiptLineId: { in: doc.lines.map((line) => line.id) } },
            select: {
                status: true,
                invoiceValuation: true,
                invoicedQuantity: true,
                returnedQuantity: true,
            },
        })
        const blocked = grirItems.find(
            (item) =>
                item.status === 'CLEARED' ||
                item.status === 'PARTIALLY_CLEARED' ||
                Number(item.invoiceValuation ?? 0) > 0 ||
                Number(item.invoicedQuantity ?? 0) > 0 ||
                Number(item.returnedQuantity ?? 0) > 0,
        )
        if (blocked) {
            throw new BadRequestException(
                'This goods receipt is already invoiced, matched or returned. Use the corrective invoice/match workflow instead of reversing the receipt.',
            )
        }

        const ledgerTxns = await this.prisma.mmInventoryTransaction.findMany({
            where: { sourceDocumentId: id, sourceDocumentType: 'GOODS_RECEIPT' },
        })

        for (const txn of ledgerTxns) {
            const alreadyReversed = await this.prisma.mmInventoryTransaction.findFirst({
                where: { reversalOfId: txn.id },
            })
            if (alreadyReversed) continue
            await this.postingService.reverseTransaction(txn.id, {
                reasonCode: 'REVERSAL',
                remarks: `Reversal of goods receipt ${doc.documentNumber}`,
                createdBy,
            })
        }

        // Roll back PO received quantities
        if (doc.purchaseOrderId) {
            for (const line of doc.lines) {
                if (!line.purchaseOrderLineId) continue
                const poLine = await this.prisma.mmPurchaseOrderLine.findUnique({
                    where: { id: line.purchaseOrderLineId },
                })
                if (!poLine) continue
                const nextQty = new Decimal(poLine.receivedQuantity).minus(line.quantity)
                await this.prisma.mmPurchaseOrderLine.update({
                    where: { id: poLine.id },
                    data: {
                        receivedQuantity: nextQty.lt(0) ? new Decimal(0) : nextQty,
                    },
                })
            }
            const po = await this.prisma.mmPurchaseOrder.findUnique({
                where: { id: doc.purchaseOrderId },
                include: { lines: true },
            })
            if (po) {
                const any = po.lines.some((l) => Number(l.receivedQuantity) > 0)
                const all = po.lines.every((l) =>
                    new Decimal(l.receivedQuantity).gte(l.quantity),
                )
                const status = all ? 'FULLY_RECEIVED' : any ? 'PARTIALLY_RECEIVED' : 'SENT'
                await this.prisma.mmPurchaseOrder.update({
                    where: { id: po.id },
                    data: { status },
                })
            }
        }

        await this.lotLifecycle.cancelOpenLotsForGr(id, `GR ${doc.documentNumber} reversed`)

        // Cancel open putaway tasks for this GR
        await this.prisma.wmPutawayTask.updateMany({
            where: {
                goodsReceiptId: id,
                status: { in: ['PENDING', 'ASSIGNED', 'IN_PROGRESS'] },
            },
            data: { status: 'CANCELLED' },
        })

        // Roll back expected receipt quantities / status
        if (doc.expectedReceiptId) {
            for (const line of doc.lines) {
                if (!line.expectedReceiptLineId) continue
                const erLine = await this.prisma.mmExpectedReceiptLine.findUnique({
                    where: { id: line.expectedReceiptLineId },
                })
                if (!erLine) continue
                const nextRecv = new Decimal(erLine.receivedQuantity).minus(line.quantity)
                const nextDamaged = new Decimal(erLine.damagedQuantity).minus(
                    line.damagedQuantity ?? 0,
                )
                const nextRejected = new Decimal(erLine.rejectedQuantity ?? 0).minus(
                    line.rejectedQuantity ?? 0,
                )
                const received = nextRecv.lt(0) ? new Decimal(0) : nextRecv
                const damaged = nextDamaged.lt(0) ? new Decimal(0) : nextDamaged
                const rejected = nextRejected.lt(0) ? new Decimal(0) : nextRejected
                const expected = new Decimal(erLine.expectedQuantity)
                let status = 'PARTIAL'
                if (received.eq(0)) status = 'OPEN'
                else if (received.gte(expected))
                    status = received.gt(expected) ? 'OVER' : 'COMPLETE'
                else status = 'SHORT'
                await this.prisma.mmExpectedReceiptLine.update({
                    where: { id: erLine.id },
                    data: {
                        receivedQuantity: received,
                        damagedQuantity: damaged,
                        rejectedQuantity: rejected,
                        status,
                    },
                })
            }
            const refreshed = await this.prisma.mmExpectedReceipt.findUnique({
                where: { id: doc.expectedReceiptId },
                include: { lines: true },
            })
            if (refreshed) {
                const anyRecv = refreshed.lines.some((l) => Number(l.receivedQuantity) > 0)
                await this.prisma.mmExpectedReceipt.update({
                    where: { id: refreshed.id },
                    data: {
                        status: anyRecv ? 'IN_PROGRESS' : 'OPEN',
                    },
                })
            }
        }

        // Cancel open QI docs for this GR
        await this.prisma.mmQualityInspection.updateMany({
            where: {
                goodsReceiptId: id,
                status: 'PENDING',
            },
            data: { status: 'CANCELLED' },
        })

        await this.periodGuard.assertCanPost(doc.companyId, doc.postingDate)

        await this.domainEvents.goodsReceiptReversed({
            companyId: doc.companyId,
            goodsReceiptId: doc.id,
            plantId: doc.warehouse?.plantId ?? null,
            payload: {
                sourceModule: 'STOCK_OPS',
                documentType: 'GOODS_RECEIPT',
                documentId: doc.id,
                companyId: doc.companyId,
                supplierId: doc.supplierId ?? undefined,
                postingDate: doc.postingDate.toISOString(),
                warehouseId: doc.warehouseId,
                lines: doc.lines.map((l) => ({
                    materialId: l.materialId,
                    warehouseId: doc.warehouseId,
                    movementType: 'RECEIPT_REVERSAL',
                    quantity: Number(l.quantity),
                    unitCost: Number(l.unitCost),
                    totalCost: Number(l.totalCost),
                })),
            },
        })

        return this.prisma.mmGoodsReceipt.update({
            where: { id },
            data: { status: 'REVERSED' },
            include: { lines: true },
        })
    }

    async findAll(query: StockOpsQueryDto) {
        const where: Prisma.MmGoodsReceiptWhereInput = {}
        if (query.status) where.status = query.status
        if (query.warehouseId) where.warehouseId = query.warehouseId
        if (query.purchaseOrderId) where.purchaseOrderId = query.purchaseOrderId
        if (query.search) {
            where.documentNumber = { contains: query.search, mode: 'insensitive' }
        }
        const page = query.page ?? 1
        const pageSize = query.pageSize ?? 20
        const [data, total] = await Promise.all([
            this.prisma.mmGoodsReceipt.findMany({
                where,
                include: {
                    lines: { include: { material: true, uom: true } },
                    warehouse: true,
                    supplier: true,
                },
                orderBy: { createdAt: 'desc' },
                skip: (page - 1) * pageSize,
                take: pageSize,
            }),
            this.prisma.mmGoodsReceipt.count({ where }),
        ])
        const byStatus = await this.prisma.mmGoodsReceipt.groupBy({
            by: ['status'],
            where,
            _count: { _all: true },
        })
        const summary = toStatusCounts(byStatus)

        return { data, total, page, pageSize, summary: { byStatus: summary } }
    }

    async findOne(id: string) {
        return this.findOneOrFail(id)
    }

    private async applyPoReceiptTolerances(doc: {
        purchaseOrderId: string | null
        companyId: string
        lines: Array<{
            id: string
            quantity: Decimal
            purchaseOrderLineId: string | null
            unitCost: Decimal
        }>
    }) {
        const po = await this.prisma.mmPurchaseOrder.findUnique({
            where: { id: doc.purchaseOrderId! },
            include: { lines: true },
        })
        if (!po) throw new BadRequestException('Linked purchase order not found')
        const tol = await this.resolveTolerances(po)

        for (const line of doc.lines) {
            if (!line.purchaseOrderLineId) {
                throw new BadRequestException('PO-linked GR lines require purchaseOrderLineId')
            }
            const poLine = po.lines.find((l) => l.id === line.purchaseOrderLineId)
            if (!poLine) {
                throw new BadRequestException(`PO line ${line.purchaseOrderLineId} not found`)
            }
            const ordered = Number(poLine.quantity)
            const already = Number(poLine.receivedQuantity)
            const incoming = Number(line.quantity)
            const maxAllowed = ordered * (1 + tol.overDeliveryPct / 100)
            if (already + incoming > maxAllowed + 1e-9) {
                throw new BadRequestException(
                    `Over-delivery on PO line ${poLine.lineNumber}: exceeds tolerance`,
                )
            }
        }
    }

    private async updateExpectedReceiptQuantities(doc: {
        expectedReceiptId: string | null
        lines: Array<{
            quantity: Decimal
            damagedQuantity?: Decimal | null
            rejectedQuantity?: Decimal | null
            expectedReceiptLineId: string | null
        }>
    }) {
        const erId = doc.expectedReceiptId!
        for (const line of doc.lines) {
            if (!line.expectedReceiptLineId) continue
            const erLine = await this.prisma.mmExpectedReceiptLine.findUnique({
                where: { id: line.expectedReceiptLineId },
            })
            if (!erLine) continue
            const newReceived = new Decimal(erLine.receivedQuantity).plus(line.quantity)
            const newDamaged = new Decimal(erLine.damagedQuantity).plus(line.damagedQuantity ?? 0)
            const newRejected = new Decimal(erLine.rejectedQuantity ?? 0).plus(
                line.rejectedQuantity ?? 0,
            )
            const expected = new Decimal(erLine.expectedQuantity)
            let status = 'PARTIAL'
            if (newReceived.gte(expected)) status = newReceived.gt(expected) ? 'OVER' : 'COMPLETE'
            else if (newReceived.eq(0)) status = 'OPEN'
            else if (newReceived.lt(expected)) status = 'SHORT'
            await this.prisma.mmExpectedReceiptLine.update({
                where: { id: erLine.id },
                data: {
                    receivedQuantity: newReceived,
                    damagedQuantity: newDamaged,
                    rejectedQuantity: newRejected,
                    status,
                },
            })
        }
        const refreshed = await this.prisma.mmExpectedReceipt.findUnique({
            where: { id: erId },
            include: { lines: true },
        })
        if (!refreshed) return
        const allDone = refreshed.lines.every((l) => ['COMPLETE', 'OVER'].includes(l.status))
        const anyRecv = refreshed.lines.some((l) => Number(l.receivedQuantity) > 0)
        await this.prisma.mmExpectedReceipt.update({
            where: { id: erId },
            data: { status: allDone ? 'CLOSED' : anyRecv ? 'IN_PROGRESS' : 'OPEN' },
        })
    }

    private async updatePoReceivedQuantities(doc: {
        purchaseOrderId: string | null
        lines: Array<{ quantity: Decimal; purchaseOrderLineId: string | null }>
    }) {
        const poId = doc.purchaseOrderId!
        for (const line of doc.lines) {
            if (!line.purchaseOrderLineId) continue
            const poLine = await this.prisma.mmPurchaseOrderLine.findUnique({
                where: { id: line.purchaseOrderLineId },
            })
            if (!poLine) continue
            await this.prisma.mmPurchaseOrderLine.update({
                where: { id: poLine.id },
                data: {
                    receivedQuantity: new Decimal(poLine.receivedQuantity).plus(line.quantity),
                },
            })
        }

        const refreshed = await this.prisma.mmPurchaseOrder.findUnique({
            where: { id: poId },
            include: { lines: true },
        })
        if (!refreshed) return
        const tol = await this.resolveTolerances(refreshed)
        const allFully = refreshed.lines.every((l) => {
            const ordered = Number(l.quantity)
            const received = Number(l.receivedQuantity)
            return received + 1e-9 >= ordered * (1 - tol.underDeliveryPct / 100)
        })
        const anyReceived = refreshed.lines.some((l) => Number(l.receivedQuantity) > 0)
        let status = refreshed.status
        if (allFully) status = 'FULLY_RECEIVED'
        else if (anyReceived) status = 'PARTIALLY_RECEIVED'
        if (status !== refreshed.status) {
            await this.prisma.mmPurchaseOrder.update({
                where: { id: poId },
                data: { status },
            })
        }
    }

    private async resolveTolerances(po: {
        companyId: string
        overDeliveryPctOverride: Decimal | null
        underDeliveryPctOverride: Decimal | null
        priceTolerancePctOverride: Decimal | null
        quantityTolerancePctOverride: Decimal | null
    }) {
        const cfg = await this.prisma.mmPoToleranceConfig.findUnique({
            where: { companyId: po.companyId },
        })
        return {
            overDeliveryPct: po.overDeliveryPctOverride != null
                ? Number(po.overDeliveryPctOverride)
                : cfg ? Number(cfg.overDeliveryPct) : 0,
            underDeliveryPct: po.underDeliveryPctOverride != null
                ? Number(po.underDeliveryPctOverride)
                : cfg ? Number(cfg.underDeliveryPct) : 0,
            priceTolerancePct: po.priceTolerancePctOverride != null
                ? Number(po.priceTolerancePctOverride)
                : cfg ? Number(cfg.priceTolerancePct) : 0,
            quantityTolerancePct: po.quantityTolerancePctOverride != null
                ? Number(po.quantityTolerancePctOverride)
                : cfg ? Number(cfg.quantityTolerancePct) : 0,
        }
    }

    private assertProductionReceiptContract(dto: CreateGoodsReceiptDto) {
        const productionPath =
            dto.receiptPurpose === 'PRODUCTION_OUTPUT' ||
            dto.sourceDocumentType === 'PRODUCTION_ORDER'
        if (!productionPath) return
        if (dto.receiptPurpose !== 'PRODUCTION_OUTPUT') {
            throw new BadRequestException(
                'Production output receipt requires receiptPurpose=PRODUCTION_OUTPUT',
            )
        }
        if (
            dto.sourceDocumentType !== 'PRODUCTION_ORDER' ||
            !dto.sourceDocumentId
        ) {
            throw new BadRequestException(
                'Production output receipt requires sourceDocumentType=PRODUCTION_ORDER and sourceDocumentId',
            )
        }
    }

    private async findOneOrFail(id: string) {
        const doc = await this.prisma.mmGoodsReceipt.findUnique({
            where: { id },
            include: {
                lines: { include: { material: true, uom: true, storageBin: true } },
                company: {
                    select: {
                        id: true,
                        code: true,
                        name: true,
                        logoUrl: true,
                        address: true,
                        tin: true,
                    },
                },
                warehouse: true,
                supplier: true,
                purchaseOrder: { select: { id: true, poNumber: true, status: true } },
                expectedReceipt: { select: { id: true, documentNumber: true } },
                qualityInspections: true,
                putawayTasks: true,
            },
        })
        if (!doc) throw new NotFoundException('Goods receipt not found')
        return doc
    }

    /**
     * Storage bin a receipt line falls back to when none was scanned:
     * the warehouse's receiving-area bin (first ACTIVE one). Receiving-dock
     * stock is still pickable, so ATP and allocation stay consistent. Without
     * any bin the receipt would be invisible to picking — a clear error beats
     * silently un-fulfillable stock.
     */
    private async resolveReceivingBinId(warehouseId: string): Promise<string> {
        const receiving = await this.prisma.wmStorageBin.findFirst({
            where: {
                status: 'ACTIVE',
                storageSection: {
                    storageType: { warehouseId, receivingAllowed: true },
                },
            },
            orderBy: { code: 'asc' },
            select: { id: true },
        })
        if (receiving) return receiving.id

        const anyActive = await this.prisma.wmStorageBin.findFirst({
            where: {
                status: 'ACTIVE',
                storageSection: { storageType: { warehouseId } },
            },
            orderBy: { code: 'asc' },
            select: { id: true },
        })
        if (anyActive) return anyActive.id

        throw new BadRequestException(
            `No storage bin is configured for warehouse ${warehouseId}. ` +
                'Assign a receiving-area bin before posting a goods receipt — ' +
                'stock posted without a storage bin cannot be picked.',
        )
    }

    private async generateDocNumber(prefix: string): Promise<string> {
        const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, '')
        const pfx = `${prefix}-${dateStr}-`
        const last = await this.prisma.mmGoodsReceipt.findFirst({
            where: { documentNumber: { startsWith: pfx } },
            orderBy: { documentNumber: 'desc' },
        })
        let seq = 1
        if (last) {
            const lastSeq = parseInt(last.documentNumber.replace(pfx, ''), 10)
            if (!isNaN(lastSeq)) seq = lastSeq + 1
        }
        return `${pfx}${String(seq).padStart(5, '0')}`
    }
}
