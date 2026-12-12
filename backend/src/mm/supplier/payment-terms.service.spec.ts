import { BadRequestException } from '@nestjs/common'
import { PaymentTermsService } from './payment-terms.service'

describe('PaymentTermsService Phase 02 validation', () => {
    const prisma = {
        $queryRawUnsafe: jest.fn().mockResolvedValue([{ ok: true }]),
        mmPaymentTerms: {
            findFirst: jest.fn(),
            findMany: jest.fn(),
            create: jest.fn(),
            update: jest.fn(),
        },
    }
    const service = new PaymentTermsService(prisma as any)

    beforeEach(() => {
        jest.clearAllMocks()
        prisma.$queryRawUnsafe.mockResolvedValue([{ ok: true }])
        // reset cached readiness between tests
        ;(service as any).phase02Ready = null
    })

    it('rejects negative credit days', async () => {
        await expect(
            service.create({
                name: 'Bad',
                dueDays: -1,
            } as any),
        ).rejects.toBeInstanceOf(BadRequestException)
    })

    it('rejects discount percentages outside 0–100', async () => {
        await expect(
            service.create({
                name: 'Bad',
                dueDays: 30,
                discountPercent: 120,
            } as any),
        ).rejects.toBeInstanceOf(BadRequestException)
    })

    it('rejects installment rules that do not total 100', async () => {
        await expect(
            service.create({
                name: 'Installment',
                kind: 'INSTALLMENT',
                dueDays: 60,
                installmentRules: [
                    { sequence: 1, percent: 40, dueOffsetDays: 0 },
                    { sequence: 2, percent: 40, dueOffsetDays: 30 },
                ],
            } as any),
        ).rejects.toThrow(/total 100/)
    })

    it('creates a valid net term with baseline metadata', async () => {
        prisma.mmPaymentTerms.findFirst.mockResolvedValueOnce(null)
        prisma.mmPaymentTerms.create.mockResolvedValue({
            id: 'pt-1',
            code: 'NET30',
            name: 'Net 30',
            kind: 'NET',
            baselineMethod: 'INVOICE_DATE',
            dueDays: 30,
        })

        const created = await service.create({
            code: 'NET30',
            name: 'Net 30',
            kind: 'NET',
            baselineMethod: 'INVOICE_DATE',
            dueDays: 30,
        } as any)

        expect(created.code).toBe('NET30')
        expect(prisma.mmPaymentTerms.create).toHaveBeenCalledWith(
            expect.objectContaining({
                data: expect.objectContaining({
                    code: 'NET30',
                    kind: 'NET',
                    baselineMethod: 'INVOICE_DATE',
                    dueDays: 30,
                }),
            }),
        )
    })
})
