import {
    BadRequestException,
    ConflictException,
    Injectable,
    NotFoundException,
} from '@nestjs/common'
import { PrismaService } from '../../prisma/prisma.service'
import { CreatePaymentTermsDto } from './dto/create-payment-terms.dto'
import { Decimal } from '@prisma/client/runtime/library'
import { nextSequentialCode } from '../shared/next-code'

@Injectable()
export class PaymentTermsService {
    constructor(private prisma: PrismaService) {}

    /**
     * Phase 02 columns ship in a separate migration. Keep the master usable on a
     * pre-migration database; the new fields activate once the columns exist.
     */
    private phase02Ready: boolean | null = null

    private async hasPhase02Columns(): Promise<boolean> {
        if (this.phase02Ready !== null) return this.phase02Ready
        try {
            const rows = await this.prisma.$queryRawUnsafe<Array<{ ok: boolean }>>(
                `SELECT EXISTS (
                    SELECT 1 FROM information_schema.columns
                    WHERE table_name = 'mm_payment_terms' AND column_name = 'kind'
                ) AS ok`,
            )
            this.phase02Ready = Boolean(rows?.[0]?.ok)
        } catch {
            this.phase02Ready = false
        }
        return this.phase02Ready
    }

    private select(enriched: boolean) {
        return {
            id: true,
            code: true,
            name: true,
            description: true,
            ...(enriched
                ? {
                      kind: true,
                      baselineMethod: true,
                      calendarRule: true,
                      effectiveFrom: true,
                      effectiveTo: true,
                      installmentRules: true,
                  }
                : {}),
            dueDays: true,
            discountDays: true,
            discountPercent: true,
            isActive: true,
            createdAt: true,
            updatedAt: true,
            deletedAt: true,
        }
    }

    private assertValid(dto: Partial<CreatePaymentTermsDto>, enriched: boolean) {
        const dueDays = dto.dueDays ?? 0
        if (!Number.isFinite(dueDays) || dueDays < 0) {
            throw new BadRequestException('Credit days cannot be negative.')
        }
        const discountPercent = dto.discountPercent
        if (discountPercent != null && (discountPercent < 0 || discountPercent > 100)) {
            throw new BadRequestException('Discount percentage must be between 0 and 100.')
        }
        if (
            enriched &&
            dto.discountDays != null &&
            dto.discountDays > (dto.dueDays ?? Number.MAX_SAFE_INTEGER)
        ) {
            throw new BadRequestException(
                'Discount eligibility days cannot exceed the credit days.',
            )
        }
        if (enriched && dto.effectiveFrom && dto.effectiveTo) {
            if (new Date(dto.effectiveFrom) > new Date(dto.effectiveTo)) {
                throw new BadRequestException('Effective-to must be after effective-from.')
            }
        }
        if (!enriched) return
        const rules = dto.installmentRules
        if (dto.kind === 'INSTALLMENT') {
            if (!rules?.length) {
                throw new BadRequestException(
                    'Installment payment terms require installment rules.',
                )
            }
        } else if (rules?.length) {
            throw new BadRequestException(
                'Installment rules are only valid for installment payment terms.',
            )
        }
        if (rules?.length) {
            const total = rules.reduce((sum, rule) => sum + Number(rule.percent), 0)
            if (Math.abs(total - 100) > 0.01) {
                throw new BadRequestException('Installment percentages must total 100.')
            }
            const sequences = rules.map((rule) => rule.sequence)
            if (new Set(sequences).size !== sequences.length) {
                throw new BadRequestException('Installment sequences must be unique.')
            }
        }
    }

    private newData(dto: CreatePaymentTermsDto, enriched: boolean) {
        const data: Record<string, unknown> = {
            name: dto.name,
            description: dto.description ?? null,
            dueDays: dto.dueDays,
            discountDays: dto.discountDays ?? null,
            discountPercent:
                dto.discountPercent != null ? new Decimal(dto.discountPercent) : null,
        }
        if (enriched) {
            data.kind = dto.kind ?? 'CUSTOM'
            data.baselineMethod = dto.baselineMethod ?? 'INVOICE_DATE'
            data.calendarRule = dto.calendarRule ?? 'NET_DAYS'
            data.effectiveFrom = dto.effectiveFrom ? new Date(dto.effectiveFrom) : null
            data.effectiveTo = dto.effectiveTo ? new Date(dto.effectiveTo) : null
            data.installmentRules = dto.installmentRules ?? null
            data.isActive = dto.isActive ?? true
        }
        return data
    }

    async create(dto: CreatePaymentTermsDto) {
        const enriched = await this.hasPhase02Columns()
        this.assertValid(dto, enriched)
        const code = dto.code?.trim() || (await this.generateNextCode())
        const exists = await this.prisma.mmPaymentTerms.findFirst({
            where: { code, deletedAt: null },
        })
        if (exists) throw new ConflictException('Payment terms code already exists')

        const softDeleted = await this.prisma.mmPaymentTerms.findFirst({
            where: { code, deletedAt: { not: null } },
        })
        if (softDeleted) {
            return this.prisma.mmPaymentTerms.update({
                where: { id: softDeleted.id },
                data: {
                    ...(this.newData(dto, enriched) as Record<string, unknown>),
                    isActive: true,
                    deletedAt: null,
                },
                select: this.select(enriched),
            })
        }

        return this.prisma.mmPaymentTerms.create({
            data: {
                code,
                ...(this.newData(dto, enriched) as Record<string, unknown>),
            } as Parameters<typeof this.prisma.mmPaymentTerms.create>[0]['data'],
            select: this.select(enriched),
        })
    }

    private async generateNextCode(): Promise<string> {
        const last = await this.prisma.mmPaymentTerms.findFirst({
            where: { code: { startsWith: 'PT-' } },
            orderBy: { code: 'desc' },
            select: { code: true },
        })
        return nextSequentialCode(last?.code, 'PT-')
    }

    async update(id: string, dto: Partial<CreatePaymentTermsDto>) {
        const enriched = await this.hasPhase02Columns()
        const existing = await this.prisma.mmPaymentTerms.findFirst({
            where: { id, deletedAt: null },
            select: this.select(enriched),
        })
        if (!existing) throw new NotFoundException('Payment terms not found')
        const merged: Partial<CreatePaymentTermsDto> = {
            ...existing,
            ...dto,
        } as Partial<CreatePaymentTermsDto>
        this.assertValid(merged, enriched)

        const data: Record<string, unknown> = {}
        if (dto.name !== undefined) data.name = dto.name
        if (dto.description !== undefined) data.description = dto.description
        if (dto.dueDays !== undefined) data.dueDays = dto.dueDays
        if (dto.discountDays !== undefined) data.discountDays = dto.discountDays
        if (dto.discountPercent !== undefined) {
            data.discountPercent =
                dto.discountPercent != null ? new Decimal(dto.discountPercent) : null
        }
        if (enriched) {
            if (dto.kind !== undefined) data.kind = dto.kind
            if (dto.baselineMethod !== undefined) data.baselineMethod = dto.baselineMethod
            if (dto.calendarRule !== undefined) data.calendarRule = dto.calendarRule
            if (dto.effectiveFrom !== undefined) {
                data.effectiveFrom = dto.effectiveFrom ? new Date(dto.effectiveFrom) : null
            }
            if (dto.effectiveTo !== undefined) {
                data.effectiveTo = dto.effectiveTo ? new Date(dto.effectiveTo) : null
            }
            if (dto.installmentRules !== undefined) data.installmentRules = dto.installmentRules
            if (dto.isActive !== undefined) data.isActive = dto.isActive
        }
        // code is immutable

        return this.prisma.mmPaymentTerms.update({
            where: { id },
            data: data as Parameters<typeof this.prisma.mmPaymentTerms.update>[0]['data'],
            select: this.select(enriched),
        })
    }

    async findAll() {
        const enriched = await this.hasPhase02Columns()
        return this.prisma.mmPaymentTerms.findMany({
            where: { deletedAt: null },
            orderBy: { code: 'asc' },
            select: this.select(enriched),
        })
    }

    async findOne(id: string) {
        const enriched = await this.hasPhase02Columns()
        const rec = await this.prisma.mmPaymentTerms.findFirst({
            where: { id, deletedAt: null },
            select: this.select(enriched),
        })
        if (!rec) throw new NotFoundException('Payment terms not found')
        return rec
    }

    async softDelete(id: string) {
        const enriched = await this.hasPhase02Columns()
        const rec = await this.prisma.mmPaymentTerms.findFirst({
            where: { id, deletedAt: null },
            select: { id: true },
        })
        if (!rec) throw new NotFoundException('Payment terms not found')
        return this.prisma.mmPaymentTerms.update({
            where: { id },
            data: { deletedAt: new Date() },
            select: this.select(enriched),
        })
    }
}
