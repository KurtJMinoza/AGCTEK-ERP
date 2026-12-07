import { BadRequestException } from '@nestjs/common'
import { PrismaService } from '../../prisma/prisma.service'
import { ExpiryControlService } from '../returns-disposal/expiry-control.service'
import { BatchesService } from './batches.service'

describe('BatchesService', () => {
    const prisma = {
        mmBatch: {
            findFirst: jest.fn(),
            findUnique: jest.fn(),
            update: jest.fn(),
        },
        mmMaterial: { findFirst: jest.fn() },
        mmInventoryBalance: { findFirst: jest.fn() },
        wmPackageItem: { findFirst: jest.fn() },
    }
    let service: BatchesService

    beforeEach(() => {
        jest.clearAllMocks()
        service = new BatchesService(
            prisma as unknown as PrismaService,
            { computeExpiryInfo: () => ({}) } as unknown as ExpiryControlService,
        )
    })

    it('prevents deactivation while inventory remains in the batch', async () => {
        prisma.mmBatch.findFirst.mockResolvedValue({
            id: 'batch-1',
            batchNumber: 'BATCH-1',
            deletedAt: null,
        })
        prisma.mmInventoryBalance.findFirst.mockResolvedValue({
            quantity: '72',
            reservedQuantity: '0',
            warehouse: { name: 'Main Warehouse' },
        })
        prisma.wmPackageItem.findFirst.mockResolvedValue(null)

        await expect(service.softDelete('batch-1')).rejects.toThrow(
            new BadRequestException(
                'Cannot deactivate batch BATCH-1 while stock remains in Main Warehouse. Transfer or issue the stock first.',
            ),
        )
        expect(prisma.mmBatch.update).not.toHaveBeenCalled()
    })

    it('restores a deleted batch when its material and identifiers remain valid', async () => {
        prisma.mmBatch.findUnique.mockResolvedValue({
            id: 'batch-1',
            materialId: 'material-1',
            batchNumber: 'BATCH-1',
            lotNumber: null,
            deletedAt: new Date('2026-12-07T00:00:00.000Z'),
        })
        prisma.mmMaterial.findFirst.mockResolvedValue({ id: 'material-1' })
        prisma.mmBatch.findFirst.mockResolvedValue(null)
        prisma.mmBatch.update.mockResolvedValue({
            id: 'batch-1',
            batchNumber: 'BATCH-1',
            deletedAt: null,
            expiryDate: null,
            shelfLifeDays: null,
            manufacturingDate: null,
        })

        await service.restore('batch-1')

        expect(prisma.mmBatch.update).toHaveBeenCalledWith(
            expect.objectContaining({
                where: { id: 'batch-1' },
                data: { deletedAt: null },
            }),
        )
    })
})
