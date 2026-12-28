import {
    Injectable,
    BadRequestException,
    NotFoundException,
} from '@nestjs/common'
import { EventEmitter2 } from '@nestjs/event-emitter'
import { Prisma } from '@prisma/client'
import { PrismaService } from '../../prisma/prisma.service'
import { toStatusCounts } from '../common/status-summary.util'
import { InventoryPostingService } from '../inventory/inventory-posting.service'
import { ReservationService } from '../outbound/reservation.service'
import { AllocationEngineService } from '../inventory/reservation-allocation/allocation-engine.service'
import { ReservationEngineService } from '../inventory/reservation-allocation/reservation-engine.service'
import { CreateGoodsIssueDto } from './dto/create-goods-issue.dto'
import { VerifyGoodsIssueSupervisorDto } from './dto/verify-goods-issue.dto'
import { StockOpsQueryDto } from './dto/stock-ops-query.dto'
import { Decimal } from '@prisma/client/runtime/library'
import { postingKey } from '../common/idempotency.util'
import { MmDomainEventsService } from '../common/mm-domain-events.service'
import { MmPostingPeriodGuard } from '../integration/fico/mm-posting-period.guard'
import { MmAccountingEventService } from '../common/mm-accounting-event.service'
import { MaterialValuationService } from '../valuation/material-valuation.service'

/**
 * Goods Issue is the hard inventory deduction:
 * Picking → Packing → Goods Issue → Inventory Ledger (+ COGS/expense accounting event)
 */
@Injectable()
export class GoodsIssueService {
    constructor(
        private prisma: PrismaService,
        private postingService: InventoryPostingService,
        private reservations: ReservationService,
        private allocationEngine: AllocationEngineService,
        private reservationEngine: ReservationEngineService,
        private events: EventEmitter2,
        private domainEvents: MmDomainEventsService,
        private periodGuard: MmPostingPeriodGuard,
        private accountingEvents: MmAccountingEventService,
        private materialValuation: MaterialValuationService,
    ) {}

    async create(dto: CreateGoodsIssueDto) {
        this.assertSalesIssueContract(dto)
        this.assertProductionIssueContract(dto)

        if (dto.packageId) {
            await this.validatePackageForIssue(dto.packageId)
        }
        if (dto.reservationId) {
            await this.validateReservation(dto.reservationId)
        }
        if (dto.reservationHeaderId) {
            await this.validateReservationHeader(dto.reservationHeaderId)
        }

        const resolvedLines = await this.resolveLinesFromReservationHeader(dto)
        const isPosSale = await this.isPosSalesOrder(
            dto.sourceDocumentType,
            dto.sourceDocumentId,
            dto.companyId,
        )
        const allowUnbatchedBatch =
            isPosSale || this.allowsUnbatchedBatchManagedSalesIssue(dto)

        for (const line of resolvedLines) {
            await this.validateLinePreconditions(
                dto,
                line,
                allowUnbatchedBatch,
            )
        }

        const docNumber = await this.generateDocNumber('GI')

        const costByMaterial = await this.resolveIssueUnitCosts(
            dto.companyId,
            dto.warehouseId,
            resolvedLines.map((l) => l.materialId),
        )

        const lines = resolvedLines.map((l) => {
            const provided = new Decimal(l.unitCost ?? 0)
            const unitCost = provided.gt(0)
                ? provided
                : new Decimal(costByMaterial.get(l.materialId) ?? 0)
            const totalCost =
                l.totalCost !== undefined && new Decimal(l.totalCost).gt(0)
                    ? new Decimal(l.totalCost)
                    : unitCost.mul(l.quantity)
            return {
                materialId: l.materialId,
                quantity: new Decimal(l.quantity),
                uomId: l.uomId,
                storageBinId: l.storageBinId ?? null,
                batchId: l.batchId ?? null,
                serialNumberId: l.serialNumberId ?? null,
                reservationId: l.reservationId ?? dto.reservationId ?? null,
                pickingTaskId: l.pickingTaskId ?? null,
                unitCost,
                totalCost,
                remarks: l.remarks ?? null,
            }
        })

        return this.prisma.mmGoodsIssue.create({
            data: {
                documentNumber: docNumber,
                companyId: dto.companyId,
                warehouseId: dto.warehouseId,
                reservationId: dto.reservationId ?? null,
                reservationHeaderId: dto.reservationHeaderId ?? null,
                packageId: dto.packageId ?? null,
                sourceDocumentType: dto.sourceDocumentType ?? null,
                sourceDocumentId: dto.sourceDocumentId ?? null,
                postingDate: new Date(dto.postingDate),
                documentDate: new Date(dto.documentDate),
                issuePurpose: dto.issuePurpose ?? 'INTERNAL',
                remarks: dto.remarks ?? null,
                createdBy: dto.createdBy ?? null,
                status: 'DRAFT',
                lines: { create: lines },
            },
            include: { lines: true },
        })
    }

    /**
     * Create + post GI from package for SCM trip start (idempotent).
     * Returns existing posted GI for the package when already issued.
     */
    async issueAndPostFromPackage(
        packageId: string,
        opts?: { createdBy?: string },
    ) {
        const posted = await this.prisma.mmGoodsIssue.findFirst({
            where: { packageId, status: 'POSTED' },
            include: { lines: true },
        })
        if (posted) return posted

        const draft = await this.prisma.mmGoodsIssue.findFirst({
            where: { packageId, status: 'DRAFT' },
            include: { lines: true },
        })
        if (draft) {
            return this.post(draft.id)
        }

        const pkg = await this.prisma.wmPackage.findUnique({
            where: { id: packageId },
            include: { warehouse: true },
        })
        if (!pkg) throw new NotFoundException('Package not found')

        const today = new Date().toISOString().slice(0, 10)
        const created = await this.createFromPackage(packageId, {
            companyId: pkg.warehouse.companyId,
            postingDate: today,
            documentDate: today,
            issuePurpose: 'SALES',
            createdBy: opts?.createdBy,
        })
        return this.post(created.id)
    }

    async createFromPackage(packageId: string, opts: {
        companyId: string
        postingDate: string
        documentDate: string
        issuePurpose?: string
        createdBy?: string
        unitCostByMaterial?: Record<string, number>
    }) {
        const pkg = await this.validatePackageForIssue(packageId)
        const lines = pkg.items.map((item) => ({
            materialId: item.materialId,
            quantity: Number(item.scannedQty),
            uomId: '', // filled below
            storageBinId: pkg.pickingTask?.sourceBinId,
            batchId: item.batchId ?? undefined,
            serialNumberId: item.serialId ?? undefined,
            reservationId: pkg.reservationId ?? undefined,
            pickingTaskId: pkg.pickingTaskId ?? undefined,
            unitCost: opts.unitCostByMaterial?.[item.materialId] ?? 0,
        }))

        for (const line of lines) {
            const mat = await this.prisma.mmMaterial.findUnique({
                where: { id: line.materialId },
            })
            if (!mat) throw new BadRequestException(`Material ${line.materialId} not found`)
            line.uomId = mat.baseUomId
            if (!line.batchId && line.storageBinId) {
                line.batchId = await this.resolveBatchIdFromBinBalance(
                    opts.companyId,
                    pkg.warehouseId,
                    line.materialId,
                    line.storageBinId,
                )
            }
        }

        return this.create({
            companyId: opts.companyId,
            warehouseId: pkg.warehouseId,
            packageId,
            reservationId: pkg.reservationId ?? undefined,
            postingDate: opts.postingDate,
            documentDate: opts.documentDate,
            issuePurpose: opts.issuePurpose ?? 'SALES',
            createdBy: opts.createdBy,
            sourceDocumentType: 'PACKAGE',
            sourceDocumentId: packageId,
            lines,
        })
    }

    /** Attach an already posted source GI to its verified warehouse package. */
    async linkPostedSourceToPackage(sourceDocumentType: string, sourceDocumentId: string, packageId: string) {
        const pkg = await this.prisma.wmPackage.findUnique({
            where: { id: packageId },
            select: { id: true, companyId: true, warehouseId: true, status: true },
        })
        if (!pkg || !['VERIFIED', 'SEALED', 'READY_FOR_DISPATCH', 'DISPATCHED'].includes(pkg.status)) {
            throw new BadRequestException('A verified MM package is required to link the Goods Issue')
        }
        const issues = await this.prisma.mmGoodsIssue.findMany({
            where: { sourceDocumentType, sourceDocumentId, status: 'POSTED' },
            select: { id: true, companyId: true, warehouseId: true, packageId: true },
        })
        if (!issues.length) throw new BadRequestException('No posted Goods Issue exists for this source')
        for (const issue of issues) {
            if (issue.companyId !== pkg.companyId || issue.warehouseId !== pkg.warehouseId) {
                throw new BadRequestException('Goods Issue and package must belong to the same company and warehouse')
            }
            if (issue.packageId && issue.packageId !== packageId) {
                throw new BadRequestException('Goods Issue is already linked to another package')
            }
        }
        await this.prisma.mmGoodsIssue.updateMany({
            where: { id: { in: issues.map((issue) => issue.id) }, packageId: null },
            data: { packageId },
        })
        return issues.length
    }

    async verifySupervisor(id: string, dto: VerifyGoodsIssueSupervisorDto) {
        const doc = await this.findOneOrFail(id)
        if (doc.status !== 'DRAFT') {
            throw new BadRequestException(
                `Cannot verify: document is ${doc.status}`,
            )
        }
        const expected = await this.resolveExpectedSourceReference(doc)
        const provided = dto.sourceDocumentReference.trim()
        if (expected) {
            const norm = (s: string) => s.trim().toLowerCase()
            if (norm(provided) !== norm(expected)) {
                throw new BadRequestException(
                    `Source reference mismatch. Expected "${expected}", received "${provided}"`,
                )
            }
        }

        return this.prisma.mmGoodsIssue.update({
            where: { id },
            data: {
                supervisorVerifiedAt: new Date(),
                supervisorVerifiedBy: dto.verifiedBy.trim(),
                verifiedSourceReference: provided,
                supervisorVerificationNotes: dto.verificationNotes?.trim() ?? null,
            },
            include: {
                lines: {
                    include: {
                        material: true,
                        uom: true,
                        storageBin: true,
                    },
                },
                warehouse: true,
                package: true,
            },
        })
    }

    async post(id: string) {
        const doc = await this.findOneOrFail(id)
        if (doc.status !== 'DRAFT') {
            throw new BadRequestException(`Cannot post: document is ${doc.status}`)
        }

        let validatedPackage: Awaited<
            ReturnType<typeof this.validatePackageForIssue>
        > | null = null
        if (doc.packageId) {
            validatedPackage = await this.validatePackageForIssue(doc.packageId)
        }

        await this.ensureSupervisorVerified(doc, validatedPackage)

        await this.periodGuard.assertCanPost(doc.companyId, doc.postingDate)
        const isPosSale = await this.isPosSalesOrder(
            doc.sourceDocumentType,
            doc.sourceDocumentId,
            doc.companyId,
        )
        const allowUnbatchedBatch =
            isPosSale ||
            this.allowsUnbatchedBatchManagedSalesIssue({
                sourceDocumentType: doc.sourceDocumentType,
                packageId: doc.packageId,
            })

        const lineTxnIds: string[] = []

        for (const line of doc.lines) {
            if (!line.storageBinId) {
                throw new BadRequestException(
                    `Line ${line.id}: source bin is required for goods issue`,
                )
            }

            const material = await this.prisma.mmMaterial.findUnique({
                where: { id: line.materialId },
            })
            if (!material) throw new BadRequestException('Material not found')
            if (
                material.batchManaged &&
                !line.batchId &&
                !allowUnbatchedBatch
            ) {
                throw new BadRequestException('Batch is required for batch-managed material')
            }
            if (material.serialManaged && !line.serialNumberId) {
                throw new BadRequestException('Serial is required for serial-managed material')
            }

            if (line.pickingTaskId) {
                const task = await this.prisma.wmPickingTask.findUnique({
                    where: { id: line.pickingTaskId },
                })
                if (!task) throw new BadRequestException('Picking task not found')
                if (new Decimal(task.pickedQty).lt(line.quantity)) {
                    throw new BadRequestException(
                        `Picked quantity insufficient for issue. Picked: ${task.pickedQty}, Issue: ${line.quantity}`,
                    )
                }
                if (task.sourceBinId !== line.storageBinId) {
                    throw new BadRequestException('Issue bin does not match picking source bin')
                }
            }

            const reservationId = line.reservationId ?? doc.reservationId
            const consumeReserved = !!(reservationId || doc.reservationHeaderId)

            await this.materialValuation.ensureForPosting(
                doc.companyId,
                line.materialId,
                doc.warehouseId,
            )

            const txn = await this.postingService.postTransaction({
                companyId: doc.companyId,
                warehouseId: doc.warehouseId,
                storageBinId: line.storageBinId,
                materialId: line.materialId,
                batchId: line.batchId ?? undefined,
                serialNumberId: line.serialNumberId ?? undefined,
                stockStatus: 'UNRESTRICTED',
                movementType: 'ISSUE',
                quantity: Number(line.quantity),
                uomId: line.uomId,
                unitCost: Number(line.unitCost),
                totalCost: Number(line.totalCost),
                postingDate: doc.postingDate.toISOString(),
                documentDate: doc.documentDate.toISOString(),
                sourceModule: 'STOCK_OPS',
                sourceDocumentType: 'GOODS_ISSUE',
                sourceDocumentId: doc.id,
                sourceDocumentLineId: line.id,
                createdBy: doc.createdBy ?? undefined,
                stockCheckMode: consumeReserved ? 'ON_HAND' : 'AVAILABLE',
                releaseReservedQuantity: consumeReserved && !isPosSale
                    ? Number(line.quantity)
                    : undefined,
                ...(allowUnbatchedBatch && !line.batchId
                    ? { allowUnbatchedBatchManaged: true }
                    : {}),
                idempotencyKey: postingKey('gi', doc.id, line.id),
            })

            if (txn) {
                const valuedUnit = new Decimal(txn.unitCost ?? 0)
                const valuedTotal = new Decimal(txn.totalCost ?? 0)
                if (
                    !valuedUnit.eq(line.unitCost) ||
                    !valuedTotal.eq(line.totalCost)
                ) {
                    await this.prisma.mmGoodsIssueLine.update({
                        where: { id: line.id },
                        data: {
                            unitCost: valuedUnit,
                            totalCost: valuedTotal,
                        },
                    })
                    line.unitCost = valuedUnit
                    line.totalCost = valuedTotal
                }
            }

            if (line.pickingTaskId) {
                const pickTask = await this.prisma.wmPickingTask.findUnique({
                    where: { id: line.pickingTaskId },
                })
                if (pickTask?.allocationLineId) {
                    await this.allocationEngine.recordIssue(
                        pickTask.allocationLineId,
                        new Decimal(line.quantity),
                    )
                } else if (reservationId) {
                    await this.reservations.fulfill(reservationId, line.quantity)
                }
            } else if (doc.reservationHeaderId) {
                const allocationLine = await this.findAllocationLineForIssue(
                    doc.reservationHeaderId,
                    line,
                )
                if (allocationLine) {
                    await this.allocationEngine.recordIssue(
                        allocationLine.id,
                        new Decimal(line.quantity),
                    )
                } else {
                    const rLine = await this.findReservationLineForIssue(
                        doc.reservationHeaderId,
                        line.materialId,
                    )
                    if (rLine) {
                        await this.reservationEngine.recordIssue(
                            rLine.id,
                            new Decimal(line.quantity),
                        )
                    }
                }
            } else if (reservationId) {
                await this.reservations.fulfill(reservationId, line.quantity)
            }

            if (txn?.id) lineTxnIds.push(txn.id)
        }

        const updated = await this.prisma.mmGoodsIssue.update({
            where: { id },
            data: { status: 'POSTED' },
            include: { lines: true },
        })

        const sdLines = await this.buildSdIssueLines(doc)
        const integrationLines = sdLines.length
            ? sdLines
            : await this.buildProductionIssueLines(doc)
        let enrichedLines = integrationLines.length
            ? integrationLines
            : doc.lines.map((l) => ({
                  materialId: l.materialId,
                  quantity: Number(l.quantity),
                  unitCost: Number(l.unitCost),
                  totalCost: Number(l.totalCost),
              }))

        // Heal zero-valued lines so automatic COGS/expense posting can resolve.
        if (enrichedLines.some((l) => !(Number(l.totalCost) > 0))) {
            const costByMaterial = await this.resolveIssueUnitCosts(
                doc.companyId,
                doc.warehouseId,
                enrichedLines.map((l) => l.materialId),
            )
            enrichedLines = enrichedLines.map((l) => {
                const qty = Number(l.quantity)
                let unitCost = Number(l.unitCost)
                let totalCost = Number(l.totalCost)
                if (!(totalCost > 0)) {
                    unitCost =
                        unitCost > 0
                            ? unitCost
                            : Number(costByMaterial.get(l.materialId) ?? 0)
                    totalCost = unitCost * qty
                }
                return { ...l, unitCost, totalCost }
            })
        }

        // FICO: emit COGS/expense accounting event — do not hardcode GL accounts
        const payload = {
            sourceModule: 'STOCK_OPS',
            documentType: 'GOODS_ISSUE',
            documentId: doc.id,
            companyId: doc.companyId,
            postingDate: doc.postingDate.toISOString(),
            warehouseId: doc.warehouseId,
            issuePurpose: doc.issuePurpose,
            salesOrderId:
                doc.sourceDocumentType === 'SALES_ORDER'
                    ? doc.sourceDocumentId
                    : undefined,
            productionOrderId:
                doc.sourceDocumentType === 'PRODUCTION_ORDER'
                    ? doc.sourceDocumentId
                    : undefined,
            reservationHeaderId: doc.reservationHeaderId ?? undefined,
            lines: enrichedLines,
        }
        this.events.emit('goods-issue.posted', { goodsIssueId: doc.id })
        void this.domainEvents.goodsIssuePosted({
            companyId: doc.companyId,
            goodsIssueId: doc.id,
            payload: {
                ...payload,
                lines: enrichedLines.map((l) => ({
                    ...l,
                    warehouseId: doc.warehouseId,
                    movementType: 'ISSUE',
                })),
            },
            plantId: doc.warehouse?.plantId ?? null,
            documentReferences: this.buildIssueDocumentReferences(
                doc,
                lineTxnIds,
            ),
        })

        return updated
    }

    async cancel(id: string) {
        const doc = await this.findOneOrFail(id)
        if (doc.status !== 'DRAFT') {
            throw new BadRequestException(`Cannot cancel: document is ${doc.status}`)
        }

        return this.prisma.mmGoodsIssue.update({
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

        const ledgerTxns = await this.prisma.mmInventoryTransaction.findMany({
            where: {
                sourceDocumentId: id,
                sourceDocumentType: 'GOODS_ISSUE',
                reversalOfId: null,
                quantity: { gt: 0 },
            },
        })

        for (const txn of ledgerTxns) {
            await this.postingService.reverseTransaction(txn.id, {
                reasonCode: 'REVERSAL',
                remarks: `Reversal of goods issue ${doc.documentNumber}`,
                createdBy,
            })
        }

        for (const line of doc.lines) {
            const reservationId = line.reservationId ?? doc.reservationId
            if (reservationId) {
                await this.reservations.restoreAfterReversal(reservationId, line.quantity)
            }
        }

        await this.periodGuard.assertCanPost(doc.companyId, doc.postingDate)

        await this.domainEvents.goodsIssueReversed({
            companyId: doc.companyId,
            goodsIssueId: doc.id,
            plantId: doc.warehouse?.plantId ?? null,
            payload: {
                sourceModule: 'STOCK_OPS',
                documentType: 'GOODS_ISSUE',
                documentId: doc.id,
                companyId: doc.companyId,
                postingDate: doc.postingDate.toISOString(),
                warehouseId: doc.warehouseId,
                issuePurpose: doc.issuePurpose,
                lines: doc.lines.map((l) => ({
                    materialId: l.materialId,
                    warehouseId: doc.warehouseId,
                    movementType: 'ISSUE_REVERSAL',
                    quantity: Number(l.quantity),
                    unitCost: Number(l.unitCost),
                    totalCost: Number(l.totalCost),
                })),
            },
        })

        return this.prisma.mmGoodsIssue.update({
            where: { id },
            data: { status: 'REVERSED' },
            include: { lines: true },
        })
    }

    async findAll(query: StockOpsQueryDto) {
        const where: Prisma.MmGoodsIssueWhereInput = {}
        if (query.status) where.status = query.status
        if (query.warehouseId) where.warehouseId = query.warehouseId
        if (query.search) {
            where.documentNumber = { contains: query.search, mode: 'insensitive' }
        }

        const page = query.page ?? 1
        const pageSize = query.pageSize ?? 20

        const [data, total] = await Promise.all([
            this.prisma.mmGoodsIssue.findMany({
                where,
                include: {
                    lines: { include: { material: true, uom: true } },
                    warehouse: true,
                    reservation: true,
                    package: true,
                },
                orderBy: { createdAt: 'desc' },
                skip: (page - 1) * pageSize,
                take: pageSize,
            }),
            this.prisma.mmGoodsIssue.count({ where }),
        ])

        const byStatus = await this.prisma.mmGoodsIssue.groupBy({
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

    /**
     * Read-only FICO journals + accounting events for this goods issue.
     * COGS / inventory effect lives here — not on the sales order Accounting card.
     */
    async findAccounting(id: string) {
        const doc = await this.findOneOrFail(id)

        const [directJournals, events] = await Promise.all([
            this.prisma.ficoJournalEntry.findMany({
                where: {
                    OR: [
                        { sourceDocumentId: doc.id },
                        {
                            idempotencyKey: {
                                contains: doc.id,
                            },
                        },
                    ],
                },
                include: {
                    lines: {
                        orderBy: { lineNumber: 'asc' },
                        include: {
                            glAccount: {
                                select: {
                                    id: true,
                                    accountCode: true,
                                    accountName: true,
                                },
                            },
                        },
                    },
                },
                orderBy: [{ postingDate: 'asc' }, { createdAt: 'asc' }],
            }),
            this.prisma.mmAccountingEvent.findMany({
                where: {
                    OR: [
                        { documentId: doc.id },
                        { documentType: 'GOODS_ISSUE', documentId: doc.id },
                    ],
                },
                orderBy: { createdAt: 'asc' },
                select: {
                    id: true,
                    eventType: true,
                    sourceModule: true,
                    documentType: true,
                    documentId: true,
                    status: true,
                    lastError: true,
                    journalEntryId: true,
                    createdAt: true,
                    consumedAt: true,
                },
            }),
        ])

        const missingJournalIds = events
            .map((event) => event.journalEntryId)
            .filter(
                (journalId): journalId is string =>
                    Boolean(journalId) &&
                    !directJournals.some((journal) => journal.id === journalId),
            )

        const eventJournals =
            missingJournalIds.length > 0
                ? await this.prisma.ficoJournalEntry.findMany({
                      where: { id: { in: missingJournalIds } },
                      include: {
                          lines: {
                              orderBy: { lineNumber: 'asc' },
                              include: {
                                  glAccount: {
                                      select: {
                                          id: true,
                                          accountCode: true,
                                          accountName: true,
                                      },
                                  },
                              },
                          },
                      },
                  })
                : []

        const journalsById = new Map(
            [...directJournals, ...eventJournals].map((journal) => [
                journal.id,
                journal,
            ]),
        )

        return {
            goodsIssueId: doc.id,
            documentNumber: doc.documentNumber,
            journals: Array.from(journalsById.values()).map((journal) => ({
                id: journal.id,
                documentNumber: journal.documentNumber,
                status: journal.status,
                documentType: journal.documentType,
                documentTypeCode: journal.documentType ?? null,
                documentTypeName: null,
                postingDate: journal.postingDate,
                currencyCode: journal.currencyCode,
                sourceModule: journal.sourceModule,
                sourceDocumentType: journal.sourceDocumentType,
                sourceDocumentId: journal.sourceDocumentId,
                mmAccountingEventId: journal.mmAccountingEventId,
                headerText: journal.description,
                lines: journal.lines.map((line) => ({
                    lineNumber: line.lineNumber,
                    glAccountId: line.glAccountId,
                    accountCode: line.glAccount?.accountCode ?? null,
                    accountName: line.glAccount?.accountName ?? null,
                    debit: Number(line.debitAmount),
                    credit: Number(line.creditAmount),
                    description: line.description,
                })),
            })),
            events: events.map((event) => ({
                id: event.id,
                eventType: event.eventType,
                sourceModule: event.sourceModule,
                documentType: event.documentType,
                documentId: event.documentId,
                status: event.status,
                lastError: event.lastError,
                journalEntryId: event.journalEntryId,
                createdAt: event.createdAt,
                consumedAt: event.consumedAt,
            })),
        }
    }

    private async validatePackageForIssue(packageId: string) {
        const pkg = await this.prisma.wmPackage.findUnique({
            where: { id: packageId },
            include: {
                items: true,
                pickingTask: true,
            },
        })
        if (!pkg) throw new NotFoundException('Package not found')
        // DISPATCHED is accepted for legacy packages released by the former
        // External Platform flow. New third-party courier hand-offs remain
        // READY_FOR_DISPATCH until SCM pickup, but this compatibility path lets
        // an already-dispatched package finish its single pending Goods Issue.
        if (
            pkg.status !== 'READY_FOR_DISPATCH' &&
            pkg.status !== 'SEALED' &&
            pkg.status !== 'DISPATCHED'
        ) {
            throw new BadRequestException(
                `Package must be READY_FOR_DISPATCH (or SEALED/DISPATCHED). Current: ${pkg.status}`,
            )
        }
        if (!pkg.packingListNumber?.trim()) {
            throw new BadRequestException(
                'Package must have a formal packing list before goods issue',
            )
        }
        const mismatch = pkg.items.some(
            (item) => !new Decimal(item.scannedQty).eq(item.expectedQty),
        )
        if (mismatch) {
            throw new BadRequestException(
                'Package contents do not match expected order — cannot goods-issue',
            )
        }
        if (pkg.pickingTaskId && pkg.pickingTask) {
            if (pkg.pickingTask.status !== 'COMPLETED') {
                throw new BadRequestException(
                    'Linked picking task must be COMPLETED before goods issue',
                )
            }
        }
        return pkg
    }

    private async ensureSupervisorVerified(
        doc: Awaited<ReturnType<typeof this.findOneOrFail>>,
        validatedPackage: Awaited<
            ReturnType<typeof this.validatePackageForIssue>
        > | null,
    ) {
        if (doc.supervisorVerifiedAt) return

        if (validatedPackage) {
            const ref =
                validatedPackage.orderNumber?.trim() ??
                (await this.resolveExpectedSourceReference(doc))
            await this.prisma.mmGoodsIssue.update({
                where: { id: doc.id },
                data: {
                    supervisorVerifiedAt: new Date(),
                    supervisorVerifiedBy:
                        doc.createdBy?.trim() || 'SYSTEM_PACKAGE_VERIFIED',
                    verifiedSourceReference: ref ?? validatedPackage.packageNumber,
                    supervisorVerificationNotes:
                        'Auto-verified: package READY_FOR_DISPATCH with scan-complete packing list',
                },
            })
            return
        }

        throw new BadRequestException(
            'Supervisor verification required before posting goods issue',
        )
    }

    private async resolveExpectedSourceReference(
        doc: Awaited<ReturnType<typeof this.findOneOrFail>>,
    ): Promise<string | null> {
        if (doc.sourceDocumentType === 'SALES_ORDER' && doc.sourceDocumentId) {
            const order = await this.prisma.sdSalesOrder.findUnique({
                where: { id: doc.sourceDocumentId },
                select: { orderNumber: true },
            })
            return order?.orderNumber ?? null
        }
        if (doc.sourceDocumentType === 'EXT_PLATFORM_SALE' && doc.sourceDocumentId) {
            const sale = await this.prisma.sdExtPlatformTransaction.findUnique({
                where: { id: doc.sourceDocumentId },
                select: { transactionNumber: true },
            })
            return sale?.transactionNumber ?? null
        }
        if (doc.sourceDocumentType === 'PRODUCTION_ORDER' && doc.sourceDocumentId) {
            const order = await this.prisma.ppProductionOrder.findUnique({
                where: { id: doc.sourceDocumentId },
                select: { orderNumber: true },
            })
            return order?.orderNumber ?? null
        }
        if (doc.packageId && doc.package) {
            return (
                doc.package.orderNumber?.trim() ??
                doc.package.packingListNumber?.trim() ??
                doc.package.packageNumber
            )
        }
        if (doc.issuePurpose === 'INTERNAL') {
            return doc.documentNumber
        }
        return null
    }

    private assertSalesIssueContract(dto: CreateGoodsIssueDto) {
        const salesPath =
            dto.issuePurpose === 'SALES' || dto.sourceDocumentType === 'SALES_ORDER'
        if (!salesPath) return
        if (dto.issuePurpose !== 'SALES') {
            throw new BadRequestException(
                'Sales goods issue requires issuePurpose=SALES',
            )
        }
        // Sales issues originate from a sales order (SD), a released package
        // (warehouse / SCM trip start) or an approved external platform sale
        // (SD, company-owned stock). All must carry a traceable source id.
        const salesSources = ['SALES_ORDER', 'PACKAGE', 'EXT_PLATFORM_SALE']
        if (
            !dto.sourceDocumentType ||
            !salesSources.includes(dto.sourceDocumentType) ||
            !dto.sourceDocumentId
        ) {
            throw new BadRequestException(
                'Sales goods issue requires sourceDocumentType=SALES_ORDER, PACKAGE or EXT_PLATFORM_SALE, and sourceDocumentId',
            )
        }
    }

    private async isPosSalesOrder(
        sourceDocumentType: string | null | undefined,
        sourceDocumentId: string | null | undefined,
        companyId: string,
    ) {
        if (sourceDocumentType !== 'SALES_ORDER' || !sourceDocumentId) return false
        const order = await this.prisma.sdSalesOrder.findUnique({
            where: { id: sourceDocumentId },
            select: { channel: true, companyId: true },
        })
        return order?.channel === 'POS' && order.companyId === companyId
    }

    /**
     * External-platform and verified package sales may issue batch-managed
     * materials from legacy unbatched on-hand (picked bin, no MM batch row).
     */
    private allowsUnbatchedBatchManagedSalesIssue(doc: {
        sourceDocumentType?: string | null
        packageId?: string | null
    }): boolean {
        if (doc.sourceDocumentType === 'EXT_PLATFORM_SALE') return true
        if (doc.sourceDocumentType === 'PACKAGE' && doc.packageId) return true
        return false
    }

    private async resolveBatchIdFromBinBalance(
        companyId: string,
        warehouseId: string,
        materialId: string,
        storageBinId: string,
    ): Promise<string | undefined> {
        const row = await this.prisma.mmInventoryBalance.findFirst({
            where: {
                companyId,
                warehouseId,
                materialId,
                storageBinId,
                stockStatus: 'UNRESTRICTED',
                quantity: { gt: 0 },
            },
            orderBy: { quantity: 'desc' },
            select: { batchId: true },
        })
        return row?.batchId ?? undefined
    }

    private assertProductionIssueContract(dto: CreateGoodsIssueDto) {
        const productionPath =
            dto.issuePurpose === 'PRODUCTION' ||
            dto.sourceDocumentType === 'PRODUCTION_ORDER'
        if (!productionPath) return
        if (dto.issuePurpose !== 'PRODUCTION') {
            throw new BadRequestException(
                'Production goods issue requires issuePurpose=PRODUCTION',
            )
        }
        if (
            dto.sourceDocumentType !== 'PRODUCTION_ORDER' ||
            !dto.sourceDocumentId
        ) {
            throw new BadRequestException(
                'Production goods issue requires sourceDocumentType=PRODUCTION_ORDER and sourceDocumentId',
            )
        }
    }

    private buildIssueDocumentReferences(
        doc: Awaited<ReturnType<typeof this.findOneOrFail>>,
        lineTxnIds: string[],
    ) {
        if (!doc.sourceDocumentId) return undefined
        if (
            doc.sourceDocumentType !== 'SALES_ORDER' &&
            doc.sourceDocumentType !== 'PRODUCTION_ORDER'
        ) {
            return undefined
        }
        return [
            {
                entityType: doc.sourceDocumentType,
                entityId: doc.sourceDocumentId,
            },
            ...(doc.reservationHeaderId
                ? [
                      {
                          entityType: 'RESERVATION',
                          entityId: doc.reservationHeaderId,
                      },
                  ]
                : []),
            {
                entityType: 'GOODS_ISSUE',
                entityId: doc.id,
            },
            ...lineTxnIds.map((txnId) => ({
                entityType: 'INVENTORY_TRANSACTION',
                entityId: txnId,
            })),
        ]
    }

    private async validateReservationHeader(reservationHeaderId: string) {
        const header = await this.prisma.mmInventoryReservationHeader.findUnique({
            where: { id: reservationHeaderId },
            include: { lines: true },
        })
        if (!header) throw new NotFoundException('Reservation header not found')
        return header
    }

    private async resolveLinesFromReservationHeader(dto: CreateGoodsIssueDto) {
        if (!dto.reservationHeaderId) return dto.lines

        const header = await this.validateReservationHeader(dto.reservationHeaderId)
        const legacyByLineId = new Map<string, string>()
        const legacyRows = await this.prisma.mmInventoryReservation.findMany({
            where: { reservationHeaderId: dto.reservationHeaderId },
        })
        for (const legacy of legacyRows) {
            if (legacy.reservationLineId) {
                legacyByLineId.set(legacy.reservationLineId, legacy.id)
            }
        }

        return dto.lines.map((line) => {
            const rLine = header.lines.find((l) => l.materialId === line.materialId)
            const reservationId =
                line.reservationId ??
                dto.reservationId ??
                (rLine ? legacyByLineId.get(rLine.id) : undefined)
            return { ...line, reservationId }
        })
    }

    private async findReservationLineForIssue(
        reservationHeaderId: string,
        materialId: string,
    ) {
        return this.prisma.mmInventoryReservationLine.findFirst({
            where: { headerId: reservationHeaderId, materialId },
        })
    }

    private async findAllocationLineForIssue(
        reservationHeaderId: string,
        line: {
            materialId: string
            storageBinId: string | null
            batchId: string | null
            serialNumberId: string | null
            quantity: Prisma.Decimal
        },
    ) {
        const candidates = await this.prisma.mmInventoryAllocationLine.findMany({
            where: {
                reservationLine: {
                    is: {
                        headerId: reservationHeaderId,
                        materialId: line.materialId,
                    },
                },
                storageBinId: line.storageBinId ?? undefined,
                batchId: line.batchId,
                serialNumberId: line.serialNumberId,
                allocation: { is: { status: { not: 'RELEASED' } } },
            },
            orderBy: { createdAt: 'asc' },
        })
        return candidates.find((candidate) =>
            new Decimal(candidate.quantity)
                .minus(candidate.issuedQuantity)
                .gte(line.quantity),
        )
    }

    /**
     * Resolve inventory issue unit cost from valuation (MAP → standard) then
     * material master standard cost. Used when callers omit unitCost.
     */
    private async resolveIssueUnitCosts(
        companyId: string,
        warehouseId: string,
        materialIds: string[],
    ): Promise<Map<string, number>> {
        const unique = [...new Set(materialIds.filter(Boolean))]
        const costs = new Map<string, number>()
        if (!unique.length) return costs

        const [valuations, materials] = await Promise.all([
            this.prisma.mmMaterialValuation.findMany({
                where: {
                    companyId,
                    warehouseId,
                    materialId: { in: unique },
                    isActive: true,
                },
                select: {
                    materialId: true,
                    movingAverageCost: true,
                    standardCost: true,
                },
            }),
            this.prisma.mmMaterial.findMany({
                where: { id: { in: unique } },
                select: { id: true, standardCost: true },
            }),
        ])
        const valuationByMaterial = new Map(
            valuations.map((row) => [row.materialId, row]),
        )
        for (const material of materials) {
            const valuation = valuationByMaterial.get(material.id)
            const map = Number(valuation?.movingAverageCost ?? 0)
            const std = Number(
                valuation?.standardCost ?? material.standardCost ?? 0,
            )
            costs.set(material.id, map > 0 ? map : std > 0 ? std : 0)
        }
        return costs
    }

    private async buildSdIssueLines(
        doc: Awaited<ReturnType<typeof this.findOneOrFail>>,
    ) {
        if (doc.sourceDocumentType !== 'SALES_ORDER' || !doc.reservationHeaderId) {
            return []
        }
        return this.buildIntegrationIssueLines(doc)
    }

    private async buildProductionIssueLines(
        doc: Awaited<ReturnType<typeof this.findOneOrFail>>,
    ) {
        if (
            doc.sourceDocumentType !== 'PRODUCTION_ORDER' ||
            !doc.reservationHeaderId
        ) {
            return []
        }
        return this.buildIntegrationIssueLines(doc)
    }

    private async buildIntegrationIssueLines(
        doc: Awaited<ReturnType<typeof this.findOneOrFail>>,
    ) {
        const header = await this.prisma.mmInventoryReservationHeader.findUnique({
            where: { id: doc.reservationHeaderId! },
            include: { lines: true },
        })
        if (!header) return []

        return doc.lines.map((l) => {
            const rLine = header.lines.find((rl) => rl.materialId === l.materialId)
            return {
                materialId: l.materialId,
                quantity: Number(l.quantity),
                unitCost: Number(l.unitCost),
                totalCost: Number(l.totalCost),
                demandReferenceLineId: rLine?.demandReferenceLineId ?? undefined,
                lineId: rLine?.demandReferenceLineId ?? undefined,
            }
        })
    }

    private async validateReservation(reservationId: string) {
        const reservation = await this.prisma.mmInventoryReservation.findUnique({
            where: { id: reservationId },
        })
        if (!reservation) throw new NotFoundException('Reservation not found')
        if (!['OPEN', 'PARTIAL'].includes(reservation.status)) {
            throw new BadRequestException(`Reservation is ${reservation.status}`)
        }
        return reservation
    }

    private async validateLinePreconditions(
        dto: CreateGoodsIssueDto,
        line: CreateGoodsIssueDto['lines'][number],
        allowUnbatchedBatch = false,
    ) {
        if (!line.storageBinId) {
            throw new BadRequestException('Each GI line requires storageBinId (source bin)')
        }
        const material = await this.prisma.mmMaterial.findUnique({
            where: { id: line.materialId },
        })
        if (!material) throw new BadRequestException(`Material ${line.materialId} not found`)
        if (
            material.batchManaged &&
            !line.batchId &&
            !allowUnbatchedBatch
        ) {
            throw new BadRequestException('Batch required for batch-managed material')
        }
        if (material.serialManaged && !line.serialNumberId) {
            throw new BadRequestException('Serial required for serial-managed material')
        }

        const reservationId = line.reservationId ?? dto.reservationId
        if (reservationId) {
            const reservation = await this.validateReservation(reservationId)
            const open = new Decimal(reservation.quantity).minus(reservation.fulfilledQuantity)
            if (open.lt(line.quantity)) {
                throw new BadRequestException(
                    `Reservation open qty ${open} is less than issue qty ${line.quantity}`,
                )
            }
        }

        if (line.pickingTaskId) {
            const task = await this.prisma.wmPickingTask.findUnique({
                where: { id: line.pickingTaskId },
            })
            if (!task) throw new BadRequestException('Picking task not found')
            if (new Decimal(task.pickedQty).lt(line.quantity)) {
                throw new BadRequestException('Insufficient picked quantity for goods issue')
            }
        }
    }

    private async findOneOrFail(id: string) {
        const doc = await this.prisma.mmGoodsIssue.findUnique({
            where: { id },
            include: {
                lines: {
                    include: {
                        material: true,
                        uom: true,
                        storageBin: true,
                    },
                },
                warehouse: true,
                reservation: true,
                package: true,
            },
        })
        if (!doc) throw new NotFoundException('Goods issue not found')
        if (doc.status === 'POSTED') {
            const repaired = await this.reconcilePostedLineCostsFromInventory(doc)
            if (repaired) {
                await this.retryGoodsIssueAccountingIfPending(doc)
            }
        }
        return doc
    }

    /**
     * Draft GI lines often start with unitCost 0; valuation stamps the ledger txn.
     * Copy valued amounts back onto the GI line for UI and GoodsIssuePosted payload.
     */
    private async reconcilePostedLineCostsFromInventory(
        doc: Awaited<ReturnType<typeof this.findOneOrFail>>,
    ): Promise<boolean> {
        let changed = false
        for (const line of doc.lines) {
            if (Number(line.totalCost) > 0 && Number(line.unitCost) > 0) {
                continue
            }
            const inv = await this.prisma.mmInventoryTransaction.findFirst({
                where: {
                    sourceDocumentType: 'GOODS_ISSUE',
                    sourceDocumentId: doc.id,
                    sourceDocumentLineId: line.id,
                    reversalOfId: null,
                },
                orderBy: { createdAt: 'desc' },
            })

            let valuedUnit = new Decimal(inv?.unitCost ?? line.unitCost ?? 0)
            let valuedTotal = new Decimal(inv?.totalCost ?? line.totalCost ?? 0)

            if (valuedTotal.lte(0) && valuedUnit.lte(0)) {
                const material =
                    line.material ??
                    (await this.prisma.mmMaterial.findUnique({
                        where: { id: line.materialId },
                        select: { standardCost: true },
                    }))
                const std = new Decimal(material?.standardCost ?? 0)
                if (std.gt(0)) {
                    await this.materialValuation.ensureForPosting(
                        doc.companyId,
                        line.materialId,
                        doc.warehouseId,
                    )
                    valuedUnit = std
                    valuedTotal = std.mul(line.quantity)
                    if (inv) {
                        await this.prisma.mmInventoryTransaction.update({
                            where: { id: inv.id },
                            data: {
                                unitCost: valuedUnit,
                                totalCost: valuedTotal,
                            },
                        })
                    }
                } else {
                    continue
                }
            }

            if (!inv && valuedTotal.lte(0)) continue
            await this.prisma.mmGoodsIssueLine.update({
                where: { id: line.id },
                data: {
                    unitCost: valuedUnit,
                    totalCost: valuedTotal,
                },
            })
            line.unitCost = valuedUnit
            line.totalCost = valuedTotal
            changed = true
        }
        return changed
    }

  /** Re-dispatch GoodsIssuePosted when a prior event was built with zero-valued lines. */
    private async retryGoodsIssueAccountingIfPending(
        doc: Awaited<ReturnType<typeof this.findOneOrFail>>,
    ): Promise<void> {
        const event = await this.prisma.mmAccountingEvent.findFirst({
            where: {
                eventType: 'GoodsIssuePosted',
                documentType: 'GOODS_ISSUE',
                documentId: doc.id,
            },
            orderBy: { createdAt: 'desc' },
        })
        const idempotencyKey = event?.idempotencyKey ?? null
        if (!event || !idempotencyKey) return
        if (event.status === 'CONSUMED' || event.status === 'SKIPPED') {
            return
        }
        const enrichedLines = doc.lines.map((l) => ({
            materialId: l.materialId,
            quantity: Number(l.quantity),
            unitCost: Number(l.unitCost),
            totalCost: Number(l.totalCost),
            warehouseId: doc.warehouseId,
            movementType: 'ISSUE',
        }))
        const totalValue = enrichedLines.reduce(
            (sum, l) => sum + l.totalCost,
            0,
        )
        if (totalValue <= 0) return

        const prev =
            event.payload &&
            typeof event.payload === 'object' &&
            !Array.isArray(event.payload)
                ? (event.payload as Record<string, unknown>)
                : {}
        const postingDate =
            typeof prev.postingDate === 'string'
                ? prev.postingDate
                : doc.postingDate.toISOString()
        const nextPayload = {
            ...prev,
            schemaVersion: 'v2',
            eventType: 'GoodsIssuePosted',
            companyId: doc.companyId,
            documentType: 'GOODS_ISSUE',
            documentId: doc.id,
            postingDate,
            transactionDate: postingDate,
            sourceModule: 'STOCK_OPS',
            warehouseId: doc.warehouseId,
            issuePurpose: doc.issuePurpose,
            lines: enrichedLines,
            totalValue,
            financiallyRelevant: true,
            idempotencyKey,
        }
        await this.prisma.mmAccountingEvent.update({
            where: { id: event.id },
            data: {
                payload: nextPayload as Prisma.InputJsonValue,
                totalValue: new Decimal(totalValue),
                status: 'PENDING',
                lastError: null,
                lastErrorCode: null,
            },
        })
        this.events.emit('accounting.entry.requested', {
            ...nextPayload,
            mmAccountingEventId: event.id,
        })
    }

    private async generateDocNumber(prefix: string): Promise<string> {
        const today = new Date()
        const dateStr = today.toISOString().slice(0, 10).replace(/-/g, '')
        const pfx = `${prefix}-${dateStr}-`

        const last = await this.prisma.mmGoodsIssue.findFirst({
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
