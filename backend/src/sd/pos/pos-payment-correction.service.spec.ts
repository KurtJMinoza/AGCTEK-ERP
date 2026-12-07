import { ForbiddenException } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { PosPaymentCorrectionService } from './pos-payment-correction.service'

describe('PosPaymentCorrectionService', () => {
    const order = {
        id: 'order-1',
        companyId: 'company-1',
        customerId: 'customer-1',
        orderNumber: 'POS-000001',
        receiptNumber: 'RCP-000001',
        branchId: 'branch-1',
        posSessionId: 'session-1',
        currency: 'PHP',
        totalAmount: new Prisma.Decimal(10000),
        outstandingBalance: new Prisma.Decimal(0),
        dueDate: null,
        paymentStatus: 'Paid',
        paymentReceived: new Prisma.Decimal(10000),
        changeAmount: new Prisma.Decimal(0),
        paymentMethod: 'CASH',
        paymentReference: null,
        paymentProvider: null,
        status: 'COMPLETED',
        channel: 'POS',
        payments: [{
            id: 'payment-1',
            customerId: 'customer-1',
            paymentMethod: 'CASH',
            amount: new Prisma.Decimal(10000),
            tenderAmount: new Prisma.Decimal(10000),
            changeAmount: new Prisma.Decimal(0),
            status: 'Paid',
            verificationStatus: 'VERIFIED',
            referenceNumber: null,
            paymentProvider: null,
            bankName: null,
            transactionDate: null,
            employeeNumber: null,
            payrollReference: null,
            collectedBy: 'cashier-1',
            posSessionId: 'session-1',
            collectionId: null,
            createdBy: 'cashier-1',
            isDemo: false,
            paidAt: new Date('2026-12-03'),
        }],
    }

    const makeService = () => {
        const prisma = {
            sdSalesOrder: { findFirst: jest.fn().mockResolvedValue(order) },
            ficoJournalEntry: { findUnique: jest.fn().mockResolvedValue({ id: 'sale-je', status: 'POSTED' }) },
            sdCustomer: { findUnique: jest.fn().mockResolvedValue({ id: 'customer-1' }) },
            sdPosPaymentCorrection: { create: jest.fn(), findUnique: jest.fn(), findUniqueOrThrow: jest.fn(), updateMany: jest.fn() },
        }
        const service = new PosPaymentCorrectionService(
            prisma as never,
            { list: jest.fn().mockResolvedValue([{ code: 'CASH' }, { code: 'CARD' }]) } as never,
            { resolvePosPaymentCorrectionLines: jest.fn().mockResolvedValue([
                { glAccountId: 'ar-gl', debit: new Prisma.Decimal(10000), credit: new Prisma.Decimal(0), description: 'AR' },
                { glAccountId: 'cash-gl', debit: new Prisma.Decimal(0), credit: new Prisma.Decimal(10000), description: 'Cash' },
            ]) } as never,
            {} as never,
            {} as never,
        )
        return { service, prisma }
    }

    it('previews a paid-to-unpaid correction and preserves revenue/inventory invariant', async () => {
        const { service } = makeService()
        const preview = await service.preview('order-1', {
            targetPaymentStatus: 'UNPAID',
            reason: 'Cash was not received',
            tenders: [],
            idempotencyKey: 'preview-1',
        }, { id: 'admin-1', userName: 'admin', role: 'admin' })

        expect(preview.proposed.paymentStatus).toBe('Unpaid')
        expect(preview.proposed.outstandingBalance).toBe(10000)
        expect(preview.revenueAndInventoryUnchanged).toBe(true)
        expect(preview.requiresApproval).toBe(true)
    })

    it('requires actual tender evidence before marking an unpaid correction paid', async () => {
        const { service } = makeService()
        await expect(service.preview('order-1', {
            targetPaymentStatus: 'PAID',
            reason: 'Payment was later received',
            tenders: [],
            idempotencyKey: 'preview-2',
        })).rejects.toThrow('actual payment tender')
    })

    it('requires administrator approval for a sensitive correction', async () => {
        const { service, prisma } = makeService()
        await expect(service.apply('order-1', {
            targetPaymentStatus: 'UNPAID',
            reason: 'Cash was not received',
            tenders: [],
            idempotencyKey: 'apply-1',
        }, { id: 'cashier-1', userName: 'cashier', role: 'employee' })).rejects.toBeInstanceOf(ForbiddenException)
        expect(prisma.sdPosPaymentCorrection.create).not.toHaveBeenCalled()
    })

    it('requires administrator approval for a payment-method-only correction', async () => {
        const { service, prisma } = makeService()
        await expect(service.apply('order-1', {
            targetPaymentStatus: 'PAID',
            reason: 'Payment was collected by card, not cash',
            tenders: [{ method: 'CARD', amount: 10000, referenceNumber: 'CARD-123' }],
            idempotencyKey: 'apply-method-1',
        }, { id: 'cashier-1', userName: 'cashier', role: 'employee' })).rejects.toBeInstanceOf(ForbiddenException)
        expect(prisma.sdPosPaymentCorrection.create).not.toHaveBeenCalled()
    })

    it('rejects a correction that leaves the recorded payment unchanged', async () => {
        const { service } = makeService()
        await expect(service.preview('order-1', {
            targetPaymentStatus: 'PAID',
            reason: 'No actual change',
            tenders: [{ method: 'CASH', amount: 10000 }],
            idempotencyKey: 'noop-1',
        }, { id: 'admin-1', userName: 'admin', role: 'admin' })).rejects.toThrow('does not change the recorded payment')
    })

    it('rejects a replacement tender that is not actually captured', async () => {
        const { service } = makeService()
        await expect(service.preview('order-1', {
            targetPaymentStatus: 'PAID',
            reason: 'Cheque was not cleared',
            tenders: [{ method: 'CHEQUE', amount: 10000, referenceNumber: 'CHQ-1' }],
            idempotencyKey: 'pending-1',
        }, { id: 'admin-1', userName: 'admin', role: 'admin' })).rejects.toThrow('actual verified/captured tender')
    })

    it('returns the posted result when the same idempotency key is replayed', async () => {
        const { service, prisma } = makeService()
        prisma.sdPosPaymentCorrection.findUnique.mockResolvedValue({
            id: 'correction-1',
            salesOrderId: 'order-1',
            status: 'POSTED',
            adjustmentJournalId: 'adjustment-je',
            afterPaymentStatus: 'UNPAID',
            afterPaidAmount: new Prisma.Decimal(0),
            afterOutstanding: new Prisma.Decimal(10000),
            correctionReason: 'Cash was not received',
        })
        const result = await service.apply('order-1', {
            targetPaymentStatus: 'UNPAID',
            reason: 'Cash was not received',
            tenders: [],
            idempotencyKey: 'apply-1',
        }, { id: 'admin-1', userName: 'admin', role: 'admin' })
        expect(result.correctionId).toBe('correction-1')
        expect(result.paymentStatus).toBe('Unpaid')
        expect(prisma.sdPosPaymentCorrection.create).not.toHaveBeenCalled()
    })
})
