import { Injectable, ConflictException, NotFoundException, BadRequestException } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { PrismaService } from '../../prisma/prisma.service'
import { ExpiryControlService } from '../returns-disposal/expiry-control.service'
import { formatTrackingNumber } from '../common/tracking-number.format'
import { parseCalendarDateString } from '../common/calendar-date.util'
import { generateBatchNumber } from './batch-number.util'
import { ensureMaterialBatch } from './line-tracking.util'

@Injectable()
export class BatchesService {
    constructor(
        private prisma: PrismaService,
        private expiryControl: ExpiryControlService,
    ) {}

    private withExpiryMeta<T extends {
        expiryDate?: Date | null
        shelfLifeDays?: number | null
        manufacturingDate?: Date | null
    }>(batch: T) {
        return {
            ...batch,
            ...this.expiryControl.computeExpiryInfo(batch),
        }
    }

    async findAll(materialId?: string) {
        const where: Prisma.MmBatchWhereInput = { deletedAt: null }
        if (materialId) where.materialId = materialId
        const rows = await this.prisma.mmBatch.findMany({
            where,
            include: {
                material: { select: { id: true, materialCode: true, materialName: true, batchManaged: true } },
                supplier: { select: { id: true, supplierCode: true, supplierName: true } },
                serialNumbers: { where: { deletedAt: null } },
            },
            orderBy: { createdAt: 'desc' },
        })
        return rows.map((b) => this.withExpiryMeta(b))
    }

    async findOne(id: string) {
        const batch = await this.prisma.mmBatch.findFirst({
            where: { id, deletedAt: null },
            include: {
                material: true,
                supplier: { select: { id: true, supplierCode: true, supplierName: true } },
                serialNumbers: { where: { deletedAt: null } },
            },
        })
        if (!batch) throw new NotFoundException('Batch not found')
        return this.withExpiryMeta(batch)
    }

    async create(data: {
        materialId: string
        /** When omitted, the system assigns the next batch number for the material. */
        batchNumber?: string
        lotNumber?: string
        manufacturingDate?: string
        expiryDate?: string
        shelfLifeDays?: number
        supplierId?: string
        status?: string
    }) {
        const material = await this.prisma.mmMaterial.findFirst({
            where: { id: data.materialId, deletedAt: null },
        })
        if (!material) throw new NotFoundException('Material not found')
        if (!material.batchManaged) {
            await this.prisma.mmMaterial.update({
                where: { id: data.materialId },
                data: { batchManaged: true },
            })
        }

        if (data.supplierId) {
            const supplier = await this.prisma.mmSupplier.findFirst({
                where: { id: data.supplierId, deletedAt: null },
            })
            if (!supplier) {
                throw new BadRequestException('Supplier not found')
            }
        }

        if (data.batchNumber?.trim() || data.lotNumber?.trim()) {
            const ensured = await ensureMaterialBatch(
                this.prisma,
                data.materialId,
                data.batchNumber,
                data.lotNumber,
            )
            if (!ensured?.batchId) {
                throw new BadRequestException('Batch number is required')
            }

            const manufacturingDate = parseCalendarDateString(data.manufacturingDate)
            const expiryDateInput = parseCalendarDateString(data.expiryDate)
            const resolved = this.expiryControl.resolveExpiryDate({
                manufacturingDate,
                expiryDate: expiryDateInput,
                shelfLifeDays: data.shelfLifeDays ?? null,
                defaultShelfLifeDays: material.defaultShelfLifeDays ?? null,
            })

            const updated = await this.prisma.mmBatch.update({
                where: { id: ensured.batchId },
                data: {
                    manufacturingDate: manufacturingDate ?? undefined,
                    expiryDate: resolved.expiryDate ?? undefined,
                    shelfLifeDays: resolved.shelfLifeDays ?? undefined,
                    supplierId: data.supplierId || null,
                    status: data.status || 'AVAILABLE',
                },
                include: {
                    material: {
                        select: {
                            id: true,
                            materialCode: true,
                            materialName: true,
                            batchManaged: true,
                        },
                    },
                    supplier: {
                        select: {
                            id: true,
                            supplierCode: true,
                            supplierName: true,
                        },
                    },
                    serialNumbers: { where: { deletedAt: null } },
                },
            })
            return this.withExpiryMeta(updated)
        }

        const batchNumber = await generateBatchNumber(
            this.prisma,
            data.materialId,
            data.supplierId,
        )

        const exists = await this.prisma.mmBatch.findFirst({
            where: { materialId: data.materialId, batchNumber, deletedAt: null },
        })
        if (exists) throw new ConflictException('Batch number already exists for this material')

        const manufacturingDate = parseCalendarDateString(data.manufacturingDate)
        const expiryDateInput = parseCalendarDateString(data.expiryDate)
        const resolved = this.expiryControl.resolveExpiryDate({
            manufacturingDate,
            expiryDate: expiryDateInput,
            shelfLifeDays: data.shelfLifeDays ?? null,
            defaultShelfLifeDays: material.defaultShelfLifeDays ?? null,
        })

        try {
            const created = await this.prisma.mmBatch.create({
                data: {
                    materialId: data.materialId,
                    batchNumber,
                    lotNumber: data.lotNumber?.trim()
                        ? formatTrackingNumber(data.lotNumber.trim())
                        : undefined,
                    manufacturingDate: manufacturingDate ?? undefined,
                    expiryDate: resolved.expiryDate ?? undefined,
                    shelfLifeDays: resolved.shelfLifeDays ?? undefined,
                    supplierId: data.supplierId || null,
                    status: data.status || 'AVAILABLE',
                },
                include: {
                    supplier: { select: { id: true, supplierCode: true, supplierName: true } },
                },
            })
            return this.withExpiryMeta(created)
        } catch (err) {
            if (
                err instanceof Prisma.PrismaClientKnownRequestError &&
                err.code === 'P2002'
            ) {
                throw new ConflictException('Batch number already exists for this material')
            }
            throw err
        }
    }

    async update(id: string, data: Partial<{
        batchNumber: string
        lotNumber: string | null
        manufacturingDate: string | null
        expiryDate: string | null
        shelfLifeDays: number | null
        supplierId: string | null
        status: string
    }>) {
        const batch = await this.findOne(id)
        const patch = { ...data }
        if (patch.batchNumber !== undefined) {
            patch.batchNumber = formatTrackingNumber(patch.batchNumber)
        }
        if (data.lotNumber !== undefined) {
            const lot =
                data.lotNumber === null || data.lotNumber === ''
                    ? null
                    : formatTrackingNumber(data.lotNumber)
            if (lot) {
                const taken = await this.prisma.mmBatch.findFirst({
                    where: {
                        materialId: batch.materialId,
                        lotNumber: lot,
                        deletedAt: null,
                        id: { not: id },
                    },
                })
                if (taken) {
                    throw new ConflictException(
                        'Lot number already exists for this material',
                    )
                }
            }
        }
        if (patch.batchNumber && patch.batchNumber !== batch.batchNumber) {
            const exists = await this.prisma.mmBatch.findFirst({
                where: {
                    materialId: batch.materialId,
                    batchNumber: patch.batchNumber,
                    deletedAt: null,
                    id: { not: id },
                },
            })
            if (exists) throw new ConflictException('Batch number already exists for this material')
        }

        const manufacturingDate =
            data.manufacturingDate !== undefined
                ? data.manufacturingDate
                    ? parseCalendarDateString(data.manufacturingDate)
                    : null
                : batch.manufacturingDate
        const shelfLifeDays =
            data.shelfLifeDays !== undefined ? data.shelfLifeDays : batch.shelfLifeDays
        const material = await this.prisma.mmMaterial.findFirst({
            where: { id: batch.materialId },
            select: { defaultShelfLifeDays: true },
        })
        const resolved =
            data.expiryDate !== undefined ||
            data.manufacturingDate !== undefined ||
            data.shelfLifeDays !== undefined
                ? this.expiryControl.resolveExpiryDate({
                      manufacturingDate,
                      expiryDate:
                          data.expiryDate !== undefined
                              ? data.expiryDate
                                  ? parseCalendarDateString(data.expiryDate)
                                  : null
                              : batch.expiryDate,
                      shelfLifeDays,
                      defaultShelfLifeDays: material?.defaultShelfLifeDays ?? null,
                  })
                : null

        const updated = await this.prisma.mmBatch.update({
            where: { id },
            data: {
                ...(patch.batchNumber !== undefined ? { batchNumber: patch.batchNumber } : {}),
                ...(data.lotNumber !== undefined
                    ? {
                          lotNumber:
                              data.lotNumber === null || data.lotNumber === ''
                                  ? null
                                  : formatTrackingNumber(data.lotNumber),
                      }
                    : {}),
                ...(data.status !== undefined ? { status: data.status } : {}),
                ...(data.supplierId !== undefined ? { supplierId: data.supplierId } : {}),
                ...(data.manufacturingDate !== undefined
                    ? { manufacturingDate: manufacturingDate }
                    : {}),
                ...(resolved
                    ? {
                          expiryDate: resolved.expiryDate,
                          shelfLifeDays: resolved.shelfLifeDays,
                      }
                    : {}),
            },
            include: {
                supplier: { select: { id: true, supplierCode: true, supplierName: true } },
            },
        })
        return this.withExpiryMeta(updated)
    }

    async softDelete(id: string) {
        const batch = await this.findOne(id)
        const [stockBalance, openPackageItem] = await Promise.all([
            this.prisma.mmInventoryBalance.findFirst({
                where: {
                    batchId: id,
                    OR: [
                        { quantity: { gt: 0 } },
                        { reservedQuantity: { gt: 0 } },
                    ],
                },
                select: {
                    quantity: true,
                    reservedQuantity: true,
                    warehouse: { select: { name: true } },
                },
            }),
            this.prisma.wmPackageItem.findFirst({
                where: {
                    batchId: id,
                    package: {
                        status: {
                            in: ['OPEN', 'VERIFIED', 'SEALED', 'READY_FOR_DISPATCH'],
                        },
                    },
                },
                select: {
                    package: { select: { packageNumber: true } },
                },
            }),
        ])

        if (stockBalance) {
            throw new BadRequestException(
                `Cannot deactivate batch ${batch.batchNumber} while stock remains in ${stockBalance.warehouse.name}. Transfer or issue the stock first.`,
            )
        }
        if (openPackageItem) {
            throw new BadRequestException(
                `Cannot deactivate batch ${batch.batchNumber} while it is assigned to open package ${openPackageItem.package.packageNumber}.`,
            )
        }

        return this.prisma.mmBatch.update({ where: { id }, data: { deletedAt: new Date() } })
    }

    async restore(id: string) {
        const batch = await this.prisma.mmBatch.findUnique({ where: { id } })
        if (!batch) throw new NotFoundException('Batch not found')
        if (!batch.deletedAt) return this.findOne(id)

        const [material, duplicateBatch, duplicateLot] = await Promise.all([
            this.prisma.mmMaterial.findFirst({
                where: { id: batch.materialId, deletedAt: null },
                select: { id: true },
            }),
            this.prisma.mmBatch.findFirst({
                where: {
                    id: { not: id },
                    materialId: batch.materialId,
                    batchNumber: batch.batchNumber,
                    deletedAt: null,
                },
                select: { id: true },
            }),
            batch.lotNumber
                ? this.prisma.mmBatch.findFirst({
                      where: {
                          id: { not: id },
                          materialId: batch.materialId,
                          lotNumber: batch.lotNumber,
                          deletedAt: null,
                      },
                      select: { id: true },
                  })
                : Promise.resolve(null),
        ])

        if (!material) throw new BadRequestException('Cannot restore a batch for an inactive material.')
        if (duplicateBatch) {
            throw new ConflictException(
                `Cannot restore batch ${batch.batchNumber}; another active batch already uses this number.`,
            )
        }
        if (duplicateLot) {
            throw new ConflictException(
                `Cannot restore batch ${batch.batchNumber}; another active batch already uses lot ${batch.lotNumber}.`,
            )
        }

        const restored = await this.prisma.mmBatch.update({
            where: { id },
            data: { deletedAt: null },
            include: {
                material: {
                    select: {
                        id: true,
                        materialCode: true,
                        materialName: true,
                        batchManaged: true,
                    },
                },
                supplier: { select: { id: true, supplierCode: true, supplierName: true } },
                serialNumbers: { where: { deletedAt: null } },
            },
        })
        return this.withExpiryMeta(restored)
    }

}
