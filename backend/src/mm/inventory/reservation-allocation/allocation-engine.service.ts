import {
    Injectable,
    BadRequestException,
    NotFoundException,
    Inject,
    forwardRef,
} from '@nestjs/common'
import { PrismaService } from '../../../prisma/prisma.service'
import { Decimal } from '@prisma/client/runtime/library'
import { AllocationStrategyRegistry } from './strategies/allocation-strategy.registry'
import {
    AllocateReservationDto,
    AllocationQueryDto,
    CreateAllocationDto,
    CustomAllocationLineDto,
} from './dto/reservation-allocation.dto'
import { AllocationCandidate } from './strategies/allocation-strategy.interface'
import { ACTIVE_RESERVATION_STATUSES } from './reservation-allocation.constants'
import { PickingService } from '../../warehouse/picking/picking.service'
import { CreatePickingDto } from '../../warehouse/picking/dto/create-picking.dto'
import { ReservationEngineService } from './reservation-engine.service'
import { MmDomainEventsService } from '../../common/mm-domain-events.service'

@Injectable()
export class AllocationEngineService {
    constructor(
        private prisma: PrismaService,
        private strategies: AllocationStrategyRegistry,
        private domainEvents: MmDomainEventsService,
        @Inject(forwardRef(() => PickingService))
        private picking: PickingService,
        @Inject(forwardRef(() => ReservationEngineService))
        private reservations: ReservationEngineService,
    ) {}

    private readonly includes = {
        header: true,
        lines: {
            include: {
                storageBin: true,
                material: true,
                batch: true,
                serialNumber: true,
                reservationLine: true,
            },
        },
    }

    async findAll(query: AllocationQueryDto) {
        const page = query.page ?? 1
        const pageSize = query.pageSize ?? 20
        const where: Record<string, unknown> = {}
        if (query.headerId) where.headerId = query.headerId
        if (query.status) where.status = query.status
        const [data, total] = await Promise.all([
            this.prisma.mmInventoryAllocation.findMany({
                where,
                include: this.includes,
                orderBy: { createdAt: 'desc' },
                skip: (page - 1) * pageSize,
                take: pageSize,
            }),
            this.prisma.mmInventoryAllocation.count({ where }),
        ])
        return { data, total, page, pageSize }
    }

    async findOne(id: string) {
        const row = await this.prisma.mmInventoryAllocation.findUnique({
            where: { id },
            include: this.includes,
        })
        if (!row) throw new NotFoundException('Allocation not found')
        return row
    }

    async create(dto: CreateAllocationDto) {
        return this.allocateHeader(dto.reservationHeaderId, dto)
    }

    async allocateHeader(
        headerId: string,
        dto: AllocateReservationDto | CreateAllocationDto,
    ) {
        const header =
            await this.prisma.mmInventoryReservationHeader.findUnique({
                where: { id: headerId },
                include: { lines: true },
            })
        if (!header) throw new NotFoundException('Reservation not found')
        if (
            !ACTIVE_RESERVATION_STATUSES.has(header.status) &&
            header.status !== 'DRAFT'
        ) {
            throw new BadRequestException(
                `Cannot allocate reservation in status ${header.status}`,
            )
        }

        const strategy = dto.strategy ?? 'FIFO'
        const allocationNumber = await this.nextAllocationNumber()
        const customByLine = new Map(
            (dto.lines ?? []).map((l) => [l.reservationLineId, l]),
        )

        const allocation = await this.prisma.$transaction(async (tx) => {
            const alloc = await tx.mmInventoryAllocation.create({
                data: {
                    allocationNumber,
                    headerId: header.id,
                    strategy,
                    status: 'ACTIVE',
                    createdBy: dto.createdBy ?? null,
                },
            })

            const plannedLines: Array<{
                reservationLineId: string
                storageBinId: string
                materialId: string
                batchId: string | null
                serialNumberId: string | null
                quantity: Decimal
            }> = []

            for (const line of header.lines) {
                const openReserve = new Decimal(line.reservedQuantity).minus(
                    line.allocatedQuantity,
                )
                if (openReserve.lte(0)) continue

                const custom = customByLine.get(line.id)
                const candidates = await this.loadCandidates(
                    tx,
                    header.companyId,
                    header.warehouseId,
                    line.materialId,
                    line.stockStatus,
                    line.batchId,
                    line.serialNumberId,
                )

                await this.validateMaterialTraceability(
                    line.materialId,
                    custom,
                    candidates,
                )

                // A reservation proves that warehouse-level ATP existed when
                // the order was accepted.  It does not prove that the stock
                // was put away into a pickable bin.  Never create an empty
                // allocation in that case: it incorrectly moves the header
                // to PICKING while the order remains invisible to operators.
                if (candidates.length === 0) {
                    const unlocated = await tx.mmInventoryBalance.aggregate({
                        where: {
                            companyId: header.companyId,
                            warehouseId: header.warehouseId,
                            materialId: line.materialId,
                            stockStatus: line.stockStatus,
                            storageBinId: null,
                            ...(line.batchId ? { batchId: line.batchId } : {}),
                            ...(line.serialNumberId
                                ? { serialNumberId: line.serialNumberId }
                                : {}),
                        },
                        _sum: { availableQuantity: true },
                    })
                    const unlocatedQty = new Decimal(
                        unlocated._sum.availableQuantity ?? 0,
                    )
                    if (unlocatedQty.gt(0)) {
                        throw new BadRequestException(
                            `No pickable stock location for ${line.materialId}. ` +
                                `${unlocatedQty.toString()} unit(s) are not assigned to a storage bin. Complete putaway before picking.`,
                        )
                    }
                    throw new BadRequestException(
                        `Insufficient pickable stock for ${line.materialId}. ` +
                            `Required: ${openReserve.toString()}, Available: 0.`,
                    )
                }

                const picks = this.strategies.plan(
                    strategy,
                    {
                        companyId: header.companyId,
                        warehouseId: header.warehouseId,
                        materialId: line.materialId,
                        quantity: custom
                            ? new Decimal(custom.quantity)
                            : openReserve,
                        batchId: line.batchId,
                        serialNumberId: line.serialNumberId,
                        stockStatus: line.stockStatus,
                        customLines: custom
                            ? [
                                  {
                                      storageBinId: custom.storageBinId,
                                      quantity: custom.quantity,
                                      batchId: custom.batchId,
                                      serialNumberId: custom.serialNumberId,
                                  },
                              ]
                            : undefined,
                    },
                    candidates,
                )

                let plannedQty = new Decimal(0)
                for (const pick of picks) {
                    await this.assertBinAvailable(
                        tx,
                        header.companyId,
                        header.warehouseId,
                        line.materialId,
                        pick,
                    )
                    plannedLines.push({
                        reservationLineId: line.id,
                        storageBinId: pick.storageBinId,
                        materialId: line.materialId,
                        batchId: pick.batchId ?? line.batchId,
                        serialNumberId:
                            pick.serialNumberId ?? line.serialNumberId,
                        quantity: pick.availableQuantity,
                    })
                    plannedQty = plannedQty.plus(pick.availableQuantity)
                }

                if (plannedQty.gt(openReserve)) {
                    throw new BadRequestException(
                        'Allocation exceeds open reserved quantity',
                    )
                }
                if (plannedQty.lt(openReserve)) {
                    throw new BadRequestException(
                        `Insufficient pickable stock for ${line.materialId}. ` +
                            `Required: ${openReserve.toString()}, Available: ${plannedQty.toString()}.`,
                    )
                }
            }

            for (const pl of plannedLines) {
                await tx.mmInventoryAllocationLine.create({
                    data: {
                        allocationId: alloc.id,
                        reservationLineId: pl.reservationLineId,
                        warehouseId: header.warehouseId,
                        storageBinId: pl.storageBinId,
                        materialId: pl.materialId,
                        batchId: pl.batchId,
                        serialNumberId: pl.serialNumberId,
                        quantity: pl.quantity,
                        status: 'ACTIVE',
                    },
                })

                const rLine = header.lines.find(
                    (l) => l.id === pl.reservationLineId,
                )!
                const newAllocated = new Decimal(rLine.allocatedQuantity).plus(
                    pl.quantity,
                )
                await tx.mmInventoryReservationLine.update({
                    where: { id: pl.reservationLineId },
                    data: {
                        allocatedQuantity: newAllocated,
                        status: newAllocated.gte(rLine.reservedQuantity)
                            ? 'ALLOCATED'
                            : 'PARTIALLY_ALLOCATED',
                    },
                })
            }

            await this.refreshHeaderAllocationStatus(tx, header.id)
            return tx.mmInventoryAllocation.findUnique({
                where: { id: alloc.id },
                include: this.includes,
            })
        })

        if (dto.generatePickTasks !== false && allocation) {
            await this.generatePickTasks(allocation.id)
        }

        if (allocation) {
            const header = allocation.header
            void this.domainEvents.allocationCreated({
                companyId: header.companyId,
                allocationId: allocation.id,
                sourceModule: header.sourceModule,
                sourceEntityType: header.sourceDocumentType,
                sourceEntityId: header.sourceDocumentId,
                payload: {
                    allocationHeaderId: allocation.id,
                    allocationNumber: allocation.allocationNumber,
                    reservationHeaderId: header.id,
                    sourceDocumentId: header.sourceDocumentId,
                    strategy: allocation.strategy,
                },
            })
        }

        return allocation!
    }

    async release(id: string) {
        const allocation = await this.findOne(id)
        if (allocation.status === 'RELEASED') {
            throw new BadRequestException('Allocation already released')
        }

        const updated = await this.prisma.$transaction(async (tx) => {
            for (const line of allocation.lines) {
                const open = new Decimal(line.quantity).minus(
                    line.issuedQuantity,
                )
                if (open.lte(0)) continue
                const rLine = await tx.mmInventoryReservationLine.findUnique({
                    where: { id: line.reservationLineId },
                })
                if (rLine) {
                    await tx.mmInventoryReservationLine.update({
                        where: { id: rLine.id },
                        data: {
                            allocatedQuantity: Decimal.max(
                                new Decimal(0),
                                new Decimal(rLine.allocatedQuantity).minus(
                                    open,
                                ),
                            ),
                        },
                    })
                }
                await tx.mmInventoryAllocationLine.update({
                    where: { id: line.id },
                    data: { status: 'RELEASED' },
                })
            }
            await this.refreshHeaderAllocationStatus(tx, allocation.headerId)
            return tx.mmInventoryAllocation.update({
                where: { id },
                data: { status: 'RELEASED' },
                include: this.includes,
            })
        })

        void this.domainEvents.allocationReleased({
            companyId: allocation.header.companyId,
            allocationId: id,
            sourceModule: allocation.header.sourceModule,
            sourceEntityType: allocation.header.sourceDocumentType,
            sourceEntityId: allocation.header.sourceDocumentId,
            payload: {
                allocationHeaderId: id,
                reservationHeaderId: allocation.headerId,
                sourceDocumentId: allocation.header.sourceDocumentId,
                reason: 'RELEASED',
            },
        })

        return updated
    }

    async releaseByHeader(headerId: string) {
        const allocs = await this.prisma.mmInventoryAllocation.findMany({
            where: { headerId, status: { not: 'RELEASED' } },
        })
        for (const a of allocs) {
            await this.release(a.id)
        }
    }

    async generatePickTasks(allocationId: string) {
        const allocation = await this.findOne(allocationId)
        const header = allocation.header
        const tasks = []

        for (const line of allocation.lines) {
            if (line.status !== 'ACTIVE') continue
            const open = new Decimal(line.quantity).minus(line.pickedQuantity)
            if (open.lte(0)) continue

            // Idempotent: one picking task per allocation line, ever. Serial
            // split stock can produce MANY allocation lines per reservation
            // line (one per serial), so the dedupe must be per allocation
            // line — keying on the reservation line would collapse all serial
            // tasks into one and under-pick the order. A CANCELLED task does
            // not count: it must not block repair/re-picking of the line.
            const existing = await this.prisma.wmPickingTask.findFirst({
                where: {
                    allocationLineId: line.id,
                    status: { not: 'CANCELLED' },
                },
                select: { id: true },
            })
            if (existing) continue

            const legacy = await this.prisma.mmInventoryReservation.findFirst({
                where: { reservationLineId: line.reservationLineId },
            })

            // Sales-order sourced reservations link the task to SD order + line.
            const isSalesOrder = header.sourceDocumentType === 'SALES_ORDER'
            let salesOrderLineId: string | undefined
            if (isSalesOrder) {
                const rLine =
                    await this.prisma.mmInventoryReservationLine.findUnique({
                        where: { id: line.reservationLineId },
                        select: { demandReferenceLineId: true },
                    })
                salesOrderLineId = rLine?.demandReferenceLineId ?? undefined
            }

            const pickInput: CreatePickingDto = {
                warehouseId: line.warehouseId,
                companyId: header.companyId,
                sourceBinId: line.storageBinId,
                materialId: line.materialId,
                requiredQty: Number(open),
                batchId: line.batchId ?? undefined,
                serialId: line.serialNumberId ?? undefined,
                reservationId: legacy?.id,
                reservationHeaderId: header.id,
                reservationLineId: line.reservationLineId,
                allocationLineId: line.id,
                sourceDocument: header.reservationNumber,
                salesOrderId: isSalesOrder
                    ? header.sourceDocumentId
                    : undefined,
                salesOrderLineId,
                lastIdempotencyKey: `PICK:ALLOC_LINE:${line.id}`,
            }
            const pick = await this.picking.create(pickInput)

            tasks.push(pick)
        }

        await this.prisma.mmInventoryReservationHeader.update({
            where: { id: header.id },
            data: { status: 'PICKING' },
        })

        return tasks
    }

    /**
     * Idempotently bring one reservation header to the warehouse-picking
     * stage.  A checkout retry can encounter a reservation that was created
     * before allocation or task generation failed.  Reusing active allocation
     * lines is essential: creating a new allocation alone sees zero remaining
     * quantity and would leave the original, taskless allocation stranded.
     */
    async ensurePickTasksForHeader(headerId: string, strategy = 'FIFO') {
        const header =
            await this.prisma.mmInventoryReservationHeader.findUnique({
                where: { id: headerId },
                include: { lines: true },
            })
        if (!header) throw new NotFoundException('Reservation not found')
        if (!ACTIVE_RESERVATION_STATUSES.has(header.status)) {
            throw new BadRequestException(
                `Cannot create picking tasks for reservation in status ${header.status}`,
            )
        }

        const allocations = await this.prisma.mmInventoryAllocation.findMany({
            where: { headerId, status: { not: 'RELEASED' } },
            select: { id: true, lines: { select: { id: true } } },
        })

        // Older releases could persist an ACTIVE allocation with no allocation
        // lines when stock existed only at the warehouse level.  It owns no
        // stock, so release it before creating the missing real allocation.
        const emptyAllocationIds = allocations
            .filter(
                (allocation) =>
                    Array.isArray(allocation.lines) &&
                    allocation.lines.length === 0,
            )
            .map((allocation) => allocation.id)
        if (emptyAllocationIds.length) {
            await this.prisma.mmInventoryAllocation.updateMany({
                where: { id: { in: emptyAllocationIds } },
                data: { status: 'RELEASED' },
            })
        }
        const activeAllocations = allocations.filter(
            (allocation) => !emptyAllocationIds.includes(allocation.id),
        )

        const hasUnallocatedQuantity = header.lines.some((line) =>
            new Decimal(line.reservedQuantity).gt(line.allocatedQuantity),
        )
        if (hasUnallocatedQuantity) {
            const created = await this.allocateHeader(headerId, {
                reservationHeaderId: headerId,
                strategy,
                generatePickTasks: false,
            })
            activeAllocations.push({ id: created.id, lines: [] })
        }

        for (const allocation of activeAllocations) {
            await this.generatePickTasks(allocation.id)
        }

        // `generatePickTasks` returns only newly-created rows. An ensure call
        // must instead return the complete active result so callers can prove
        // that an idempotent retry really has warehouse work to display.
        return this.prisma.wmPickingTask.findMany({
            where: {
                reservationHeaderId: headerId,
                status: { not: 'CANCELLED' },
            },
            orderBy: { createdAt: 'asc' },
        })
    }

    async recordPick(allocationLineId: string, quantity: Decimal) {
        const line = await this.prisma.mmInventoryAllocationLine.findUnique({
            where: { id: allocationLineId },
            include: { reservationLine: { include: { header: true } } },
        })
        if (!line) throw new NotFoundException('Allocation line not found')

        const newPicked = new Decimal(line.pickedQuantity).plus(quantity)
        await this.prisma.mmInventoryAllocationLine.update({
            where: { id: line.id },
            data: {
                pickedQuantity: newPicked,
                status: newPicked.gte(line.quantity) ? 'COMPLETED' : 'ACTIVE',
            },
        })

        await this.prisma.mmInventoryReservationLine.update({
            where: { id: line.reservationLineId },
            data: {
                pickedQuantity: new Decimal(
                    line.reservationLine.pickedQuantity,
                ).plus(quantity),
            },
        })

        const headerId = line.reservationLine.headerId
        const lines = await this.prisma.mmInventoryReservationLine.findMany({
            where: { headerId },
        })
        const allPicked = lines.every((l) =>
            new Decimal(l.pickedQuantity).gte(l.allocatedQuantity),
        )
        // A historical pick may be reconciled after its GI was posted. Do not
        // move an issued reservation backwards in its lifecycle.
        if (!['ISSUED', 'COMPLETED'].includes(line.reservationLine.header.status)) {
            await this.prisma.mmInventoryReservationHeader.update({
                where: { id: headerId },
                data: { status: allPicked ? 'FULLY_PICKED' : 'PARTIALLY_PICKED' },
            })
        }
    }

    async recordIssue(
        allocationLineId: string,
        quantity: Decimal,
        tx?: import('@prisma/client').Prisma.TransactionClient,
    ) {
        const client = tx ?? this.prisma
        const line = await client.mmInventoryAllocationLine.findUnique({
            where: { id: allocationLineId },
        })
        if (!line) throw new NotFoundException('Allocation line not found')

        const issuedQuantity = new Decimal(line.issuedQuantity ?? 0).plus(
            quantity,
        )
        const updated = await client.mmInventoryAllocationLine.updateMany({
            where: { id: line.id, version: line.version ?? 0 },
            data: {
                issuedQuantity,
                ...(issuedQuantity.gte(line.quantity)
                    ? { status: 'COMPLETED' }
                    : {}),
                version: { increment: 1 },
            },
        })
        if (updated.count === 0) {
            throw new BadRequestException(
                'Concurrent allocation issue conflict — retry',
            )
        }

        await this.reservations.recordIssue(
            line.reservationLineId,
            quantity,
            client,
        )
    }

    /**
     * Allocation converts an existing reservation into bin picks. Reservation
     * already moved free ATP into `reservedQuantity` on the same bin rows, so
     * candidates must include reserved bin stock — not only `availableQuantity`.
     * Filtering on available alone left fully-reserved bins invisible and
     * ecommerce orders stuck as RESERVED with zero picking tasks.
     */
    private allocableBinQuantity(balance: {
        availableQuantity: Decimal | number | string
        reservedQuantity: Decimal | number | string
        quantity: Decimal | number | string
    }): Decimal {
        const available = new Decimal(balance.availableQuantity)
        const reserved = new Decimal(balance.reservedQuantity)
        const onHand = new Decimal(balance.quantity)
        // Prefer the accounting identity available + reserved; fall back to
        // on-hand when legacy rows drifted out of sync.
        const fromBuckets = available.plus(reserved)
        return Decimal.max(fromBuckets, onHand, new Decimal(0))
    }

    private async loadCandidates(
        tx: import('@prisma/client').Prisma.TransactionClient,
        companyId: string,
        warehouseId: string,
        materialId: string,
        stockStatus: string,
        batchId?: string | null,
        serialNumberId?: string | null,
    ): Promise<AllocationCandidate[]> {
        const balances = await tx.mmInventoryBalance.findMany({
            where: {
                companyId,
                warehouseId,
                materialId,
                stockStatus,
                storageBinId: { not: null },
                ...(batchId ? { batchId } : {}),
                ...(serialNumberId ? { serialNumberId } : {}),
            },
            include: { storageBin: true, batch: true },
        })

        const material = await tx.mmMaterial.findUnique({
            where: { id: materialId },
            select: { defaultWarehouseId: true, materialCode: true },
        })

        return balances
            .filter((b) => {
                if (b.storageBin && b.storageBin.pickingAllowed === false) {
                    return false
                }
                if (b.storageBin && b.storageBin.status && b.storageBin.status !== 'ACTIVE') {
                    return false
                }
                return this.allocableBinQuantity(b).gt(0)
            })
            .map((b) => ({
                storageBinId: b.storageBinId!,
                batchId: b.batchId,
                serialNumberId: b.serialNumberId,
                availableQuantity: this.allocableBinQuantity(b),
                binCode: b.storageBin?.code,
                batchExpiry: b.batch?.expiryDate ?? null,
                priority:
                    material?.defaultWarehouseId === warehouseId ? 0 : 999,
            }))
    }

    private async assertBinAvailable(
        tx: import('@prisma/client').Prisma.TransactionClient,
        companyId: string,
        warehouseId: string,
        materialId: string,
        pick: AllocationCandidate,
    ) {
        const bal = await tx.mmInventoryBalance.findFirst({
            where: {
                companyId,
                warehouseId,
                materialId,
                storageBinId: pick.storageBinId,
                batchId: pick.batchId,
                serialNumberId: pick.serialNumberId,
                stockStatus: 'UNRESTRICTED',
            },
        })
        if (
            !bal ||
            this.allocableBinQuantity(bal).lt(pick.availableQuantity)
        ) {
            throw new BadRequestException(
                `Insufficient bin stock at ${pick.storageBinId} for allocation`,
            )
        }
    }

    private async validateMaterialTraceability(
        materialId: string,
        custom: CustomAllocationLineDto | undefined,
        candidates: AllocationCandidate[],
    ) {
        const material = await this.prisma.mmMaterial.findUnique({
            where: { id: materialId },
        })
        if (!material) throw new BadRequestException('Material not found')
        if (material.batchManaged && custom && !custom.batchId) {
            throw new BadRequestException(
                'Batch is required for batch-managed material',
            )
        }
        if (material.serialManaged && custom && !custom.serialNumberId) {
            throw new BadRequestException(
                'Serial is required for serial-managed material',
            )
        }
        void candidates
    }

    private async refreshHeaderAllocationStatus(
        tx: import('@prisma/client').Prisma.TransactionClient,
        headerId: string,
    ) {
        const lines = await tx.mmInventoryReservationLine.findMany({
            where: { headerId },
        })
        const allAllocated = lines.every((l) =>
            new Decimal(l.allocatedQuantity).gte(l.reservedQuantity),
        )
        const anyAllocated = lines.some((l) =>
            new Decimal(l.allocatedQuantity).gt(0),
        )
        const status = allAllocated
            ? 'ALLOCATED'
            : anyAllocated
              ? 'PARTIALLY_ALLOCATED'
              : 'RESERVED'
        await tx.mmInventoryReservationHeader.update({
            where: { id: headerId },
            data: { status },
        })
    }

    private async nextAllocationNumber() {
        const today = new Date().toISOString().slice(0, 10).replace(/-/g, '')
        const pfx = `ALC-${today}-`
        const last = await this.prisma.mmInventoryAllocation.findFirst({
            where: { allocationNumber: { startsWith: pfx } },
            orderBy: { allocationNumber: 'desc' },
        })
        let seq = 1
        if (last) {
            const n = parseInt(last.allocationNumber.replace(pfx, ''), 10)
            if (!isNaN(n)) seq = n + 1
        }
        return `${pfx}${String(seq).padStart(5, '0')}`
    }
}
