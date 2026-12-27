import {
    BadRequestException,
    ConflictException,
    Injectable,
    NotFoundException,
} from '@nestjs/common'
import { Prisma } from '@prisma/client'
import type { AuthRequestUser } from '../../auth/auth.decorator'
import { FicoCompanyAccessService } from '../../fico/fico-company-access.service'
import { PrismaService } from '../../prisma/prisma.service'
import { CrmMessagesService, type SystemChange } from '../messages/crm-messages.service'
import type {
    CreateResellerTierDto,
    UpdateResellerTierDto,
    UpsertResellerSettingsDto,
} from './dto/reseller.dto'

const money = (value: Prisma.Decimal | string | number) => new Prisma.Decimal(value)

type SettingsValues = {
    enabled: boolean
    rebateBase: string
    packageEarnsRebate: boolean
    rebateHoldDays: number
    rebateMaxMonths: number | null
    rebateMaxOrders: number | null
    membershipMode: string
    membershipTermMonths: number
    renewalMinPurchase: Prisma.Decimal
    renewalGraceDays: number
}

const MEMBERSHIP_MODE_LABELS: Record<string, string> = {
    VOLUME_RENEWAL: 'renews on purchase volume',
    FIXED_TERM: 'ends after a fixed term',
    LIFETIME: 'never expires',
}

function settingsChanges(current: SettingsValues, next: SettingsValues): SystemChange[] {
    const changes: SystemChange[] = []
    const push = (field: string, from: unknown, to: unknown, summary: string) => {
        if (from === to) return
        changes.push({ field, from, to, summary })
    }
    push(
        'enabled',
        current.enabled,
        next.enabled,
        next.enabled ? 'Reseller program turned on' : 'Reseller program turned off',
    )
    push('rebateBase', current.rebateBase, next.rebateBase, `Rebate base set to ${next.rebateBase}`)
    push(
        'packageEarnsRebate',
        current.packageEarnsRebate,
        next.packageEarnsRebate,
        next.packageEarnsRebate
            ? 'Package and upgrade purchases earn a rebate'
            : 'Package and upgrade purchases do not earn a rebate',
    )
    push(
        'rebateHoldDays',
        current.rebateHoldDays,
        next.rebateHoldDays,
        `Rebate hold set to ${next.rebateHoldDays} days`,
    )
    push(
        'rebateMaxMonths',
        current.rebateMaxMonths,
        next.rebateMaxMonths,
        next.rebateMaxMonths == null
            ? 'Rebate duration in months removed'
            : `Rebate duration set to ${next.rebateMaxMonths} months`,
    )
    push(
        'rebateMaxOrders',
        current.rebateMaxOrders,
        next.rebateMaxOrders,
        next.rebateMaxOrders == null
            ? 'Rebate order limit removed'
            : `Rebate order limit set to ${next.rebateMaxOrders}`,
    )
    push(
        'membershipMode',
        current.membershipMode,
        next.membershipMode,
        `Membership ${MEMBERSHIP_MODE_LABELS[next.membershipMode] ?? next.membershipMode}`,
    )
    push(
        'membershipTermMonths',
        current.membershipTermMonths,
        next.membershipTermMonths,
        `Membership term set to ${next.membershipTermMonths} months`,
    )
    if (!current.renewalMinPurchase.equals(next.renewalMinPurchase)) {
        changes.push({
            field: 'renewalMinPurchase',
            from: current.renewalMinPurchase.toFixed(2),
            to: next.renewalMinPurchase.toFixed(2),
            summary: `Renewal minimum purchase set to PHP ${next.renewalMinPurchase.toFixed(2)}`,
        })
    }
    push(
        'renewalGraceDays',
        current.renewalGraceDays,
        next.renewalGraceDays,
        `Renewal grace period set to ${next.renewalGraceDays} days`,
    )
    return changes
}

function utcToday(): Date {
    const now = new Date()
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
}

function dateKey(value: Date): string {
    return value.toISOString().slice(0, 10)
}

function addUtcDays(value: Date, days: number): Date {
    const next = new Date(value.getTime())
    next.setUTCDate(next.getUTCDate() + days)
    return next
}

function percent(value: string, label: string): Prisma.Decimal {
    const parsed = money(value)
    if (parsed.lt(0) || parsed.gt(100)) {
        throw new BadRequestException(`${label} must be between 0 and 100`)
    }
    return parsed
}

function packageAmount(value: string): Prisma.Decimal {
    const parsed = money(value)
    if (parsed.lte(0)) throw new BadRequestException('Package amount must be greater than zero')
    return parsed
}

const productSelect = { select: { id: true, sku: true, name: true, status: true } } as const
const tierProductsInclude = {
    packageProduct: productSelect,
    upgradeProduct: productSelect,
} satisfies Prisma.CrmResellerTierInclude

function presentSettings<T extends { renewalMinPurchase: Prisma.Decimal }>(row: T) {
    return { ...row, renewalMinPurchase: row.renewalMinPurchase.toFixed(2) }
}

function presentTier<T extends { packageAmount: Prisma.Decimal; discountPct: Prisma.Decimal; rebatePct: Prisma.Decimal }>(
    row: T,
) {
    return {
        ...row,
        packageAmount: row.packageAmount.toFixed(2),
        discountPct: row.discountPct.toFixed(2),
        rebatePct: row.rebatePct.toFixed(2),
    }
}

@Injectable()
export class CrmResellerProgramService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly access: FicoCompanyAccessService,
        private readonly messages: CrmMessagesService,
    ) {}

    async getSettings(companyId: string, user: AuthRequestUser) {
        await this.access.assertAccess(user, companyId)
        return presentSettings(await this.ensureSettings(companyId, user.id))
    }

    async updateSettings(dto: UpsertResellerSettingsDto, user: AuthRequestUser) {
        await this.access.assertAccess(user, dto.companyId)
        const current = await this.ensureSettings(dto.companyId, user.id)
        const next: SettingsValues = {
            enabled: dto.enabled,
            rebateBase: dto.rebateBase,
            packageEarnsRebate: dto.packageEarnsRebate,
            rebateHoldDays: dto.rebateHoldDays,
            rebateMaxMonths: dto.rebateMaxMonths ?? null,
            rebateMaxOrders: dto.rebateMaxOrders ?? null,
            membershipMode: dto.membershipMode ?? current.membershipMode,
            membershipTermMonths: dto.membershipTermMonths ?? current.membershipTermMonths,
            renewalMinPurchase:
                dto.renewalMinPurchase !== undefined ? money(dto.renewalMinPurchase) : current.renewalMinPurchase,
            renewalGraceDays: dto.renewalGraceDays ?? current.renewalGraceDays,
        }
        const changes = settingsChanges(current, next)
        if (!changes.length) return presentSettings(current)
        const saved = await this.prisma.$transaction(async (tx) => {
            const row = await tx.crmResellerProgramSettings.update({
                where: { id: current.id },
                data: { ...next, updatedBy: user.id },
            })
            await this.messages.recordSystemOn(
                tx,
                { resellerSettingsId: row.id },
                changes,
                user.id,
            )
            return row
        })
        return presentSettings(saved)
    }

    /** Current version of each code: the latest active-or-not row already in effect. */
    async listTiers(companyId: string, user: AuthRequestUser) {
        await this.access.assertAccess(user, companyId)
        const rows = await this.prisma.crmResellerTier.findMany({
            where: { companyId, effectiveFrom: { lte: utcToday() } },
            orderBy: [{ code: 'asc' }, { effectiveFrom: 'desc' }],
            include: tierProductsInclude,
        })
        const current = new Map<string, (typeof rows)[number]>()
        for (const row of rows) {
            if (!current.has(row.code)) current.set(row.code, row)
        }
        return [...current.values()].map(presentTier)
    }

    async createTier(dto: CreateResellerTierDto, user: AuthRequestUser) {
        await this.access.assertAccess(user, dto.companyId)
        const effectiveFrom = dto.effectiveFrom ? startOfUtcDay(dto.effectiveFrom) : utcToday()
        const existing = await this.prisma.crmResellerTier.findFirst({
            where: { companyId: dto.companyId, code: dto.code },
            select: { id: true },
        })
        if (existing) {
            throw new ConflictException(`Tier ${dto.code} already exists; edit it to publish a new version`)
        }
        await this.assertSellableProduct(dto.packageProductId)
        await this.assertSellableProduct(dto.upgradeProductId)
        const data = {
            companyId: dto.companyId,
            code: dto.code,
            name: dto.name,
            packageAmount: packageAmount(dto.packageAmount),
            discountPct: percent(dto.discountPct, 'Discount'),
            rebatePct: percent(dto.rebatePct, 'Rebate'),
            isActive: true,
            effectiveFrom,
            packageProductId: dto.packageProductId ?? null,
            upgradeProductId: dto.upgradeProductId ?? null,
            createdBy: user.id,
            updatedBy: user.id,
        }
        const created = await this.prisma.$transaction(async (tx) => {
            const row = await tx.crmResellerTier.create({ data, include: tierProductsInclude })
            await this.messages.recordSystemOn(
                tx,
                { resellerTierId: row.id },
                [
                    {
                        field: 'tier',
                        from: null,
                        to: row.code,
                        summary: `Tier ${row.code} created at ${row.packageAmount.toFixed(2)}`,
                    },
                ],
                user.id,
            )
            return row
        })
        return presentTier(created)
    }

    /**
     * A referenced tier row's terms are immutable. An unreferenced row (including today's) is
     * updated in place. A referenced row gets a new effectiveFrom version and existing
     * registration snapshots stay on the old row. Package and upgrade products are
     * configuration, not terms, so a product-only change always updates in place.
     */
    async updateTier(id: string, dto: UpdateResellerTierDto, user: AuthRequestUser) {
        const current = await this.prisma.crmResellerTier.findUnique({ where: { id } })
        if (!current) throw new NotFoundException('Reseller tier not found')
        await this.access.assertAccess(user, current.companyId)
        const terms = this.nextTierValues(current, dto)
        const products = await this.nextTierProducts(current, dto)
        if (!terms && !products) throw new BadRequestException('No changes supplied')
        const next = { ...terms, ...products }

        const referenced = terms ? await this.isReferenced(current.id) : false
        const updated = await this.prisma.$transaction(async (tx) => {
            if (!referenced) {
                const row = await tx.crmResellerTier.update({
                    where: { id: current.id },
                    data: { ...next, updatedBy: user.id },
                    include: tierProductsInclude,
                })
                await this.auditTier(tx, row.id, current, next, user.id)
                return row
            }
            const effectiveFrom = await this.nextOpenDate(tx, current)
            const clash = await tx.crmResellerTier.findUnique({
                where: {
                    companyId_code_effectiveFrom: {
                        companyId: current.companyId,
                        code: current.code,
                        effectiveFrom,
                    },
                },
            })
            if (clash) {
                if (await this.isReferenced(clash.id, tx)) {
                    throw new ConflictException(
                        'That tier version is already used by a registration and cannot be changed',
                    )
                }
                const row = await tx.crmResellerTier.update({
                    where: { id: clash.id },
                    data: { ...next, updatedBy: user.id },
                    include: tierProductsInclude,
                })
                await this.auditTier(tx, row.id, clash, next, user.id)
                return row
            }
            const row = await tx.crmResellerTier.create({
                data: {
                    companyId: current.companyId,
                    code: current.code,
                    name: next.name ?? current.name,
                    packageAmount: next.packageAmount ?? current.packageAmount,
                    discountPct: next.discountPct ?? current.discountPct,
                    rebatePct: next.rebatePct ?? current.rebatePct,
                    isActive: next.isActive ?? current.isActive,
                    packageProductId:
                        next.packageProductId !== undefined ? next.packageProductId : current.packageProductId,
                    upgradeProductId:
                        next.upgradeProductId !== undefined ? next.upgradeProductId : current.upgradeProductId,
                    effectiveFrom,
                    createdBy: user.id,
                    updatedBy: user.id,
                },
                include: tierProductsInclude,
            })
            await this.auditTier(tx, row.id, current, next, user.id)
            return row
        })
        return presentTier(updated)
    }

    async settingsHistory(companyId: string, user: AuthRequestUser) {
        const settings = await this.getSettings(companyId, user)
        return this.messages.history({ resellerSettingsId: settings.id })
    }

    async tierHistory(id: string, user: AuthRequestUser) {
        const tier = await this.prisma.crmResellerTier.findUnique({
            where: { id },
            select: { id: true, companyId: true },
        })
        if (!tier) throw new NotFoundException('Reseller tier not found')
        await this.access.assertAccess(user, tier.companyId)
        return this.messages.history({ resellerTierId: id })
    }

    /** Latest in-effect tier row for a code, used when a registration names a tier. */
    async resolveCurrentTier(companyId: string, tierId: string) {
        const selected = await this.prisma.crmResellerTier.findFirst({
            where: { id: tierId, companyId },
        })
        if (!selected) throw new NotFoundException('Reseller tier not found')
        const today = utcToday()
        const current = await this.prisma.crmResellerTier.findFirst({
            where: { companyId, code: selected.code, isActive: true, effectiveFrom: { lte: today } },
            orderBy: { effectiveFrom: 'desc' },
        })
        if (!current) throw new BadRequestException(`Tier ${selected.code} is not active`)
        return current
    }

    private async ensureSettings(companyId: string, userId: string) {
        const existing = await this.prisma.crmResellerProgramSettings.findUnique({ where: { companyId } })
        if (existing) return existing
        try {
            return await this.prisma.crmResellerProgramSettings.create({
                data: { companyId, enabled: false, createdBy: userId, updatedBy: userId },
            })
        } catch (error) {
            if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
                const raced = await this.prisma.crmResellerProgramSettings.findUnique({ where: { companyId } })
                if (raced) return raced
            }
            throw error
        }
    }

    private nextTierValues(
        current: {
            name: string
            packageAmount: Prisma.Decimal
            discountPct: Prisma.Decimal
            rebatePct: Prisma.Decimal
            isActive: boolean
        },
        dto: UpdateResellerTierDto,
    ) {
        const next: {
            name?: string
            packageAmount?: Prisma.Decimal
            discountPct?: Prisma.Decimal
            rebatePct?: Prisma.Decimal
            isActive?: boolean
        } = {}
        if (dto.name !== undefined && dto.name !== current.name) next.name = dto.name
        if (dto.packageAmount !== undefined) {
            const amount = packageAmount(dto.packageAmount)
            if (!amount.equals(current.packageAmount)) next.packageAmount = amount
        }
        if (dto.discountPct !== undefined) {
            const value = percent(dto.discountPct, 'Discount')
            if (!value.equals(current.discountPct)) next.discountPct = value
        }
        if (dto.rebatePct !== undefined) {
            const value = percent(dto.rebatePct, 'Rebate')
            if (!value.equals(current.rebatePct)) next.rebatePct = value
        }
        if (dto.isActive !== undefined && dto.isActive !== current.isActive) next.isActive = dto.isActive
        return Object.keys(next).length ? next : null
    }

    private async nextTierProducts(
        current: { packageProductId: string | null; upgradeProductId: string | null },
        dto: UpdateResellerTierDto,
    ) {
        const next: { packageProductId?: string | null; upgradeProductId?: string | null } = {}
        if (dto.packageProductId !== undefined && dto.packageProductId !== current.packageProductId) {
            await this.assertSellableProduct(dto.packageProductId)
            next.packageProductId = dto.packageProductId
        }
        if (dto.upgradeProductId !== undefined && dto.upgradeProductId !== current.upgradeProductId) {
            await this.assertSellableProduct(dto.upgradeProductId)
            next.upgradeProductId = dto.upgradeProductId
        }
        return Object.keys(next).length ? next : null
    }

    /** A package is sold as one line of a simple, active catalog product. */
    private async assertSellableProduct(productId: string | null | undefined) {
        if (!productId) return
        const product = await this.prisma.sdProduct.findUnique({
            where: { id: productId },
            select: { status: true, productConfig: true, name: true },
        })
        if (!product) throw new BadRequestException('Package product not found')
        if (product.status !== 'ACTIVE') {
            throw new BadRequestException(`${product.name} is not an active product`)
        }
        if (product.productConfig !== 'SIMPLE') {
            throw new BadRequestException(`${product.name} has options; pick a product without options`)
        }
    }

    private async isReferenced(tierId: string, client: Prisma.TransactionClient | PrismaService = this.prisma) {
        const [registrations, profiles] = await Promise.all([
            client.crmResellerRegistration.count({ where: { tierId } }),
            client.crmResellerProfile.count({ where: { tierId } }),
        ])
        return registrations + profiles > 0
    }

    private async nextOpenDate(
        tx: Prisma.TransactionClient,
        current: { companyId: string; code: string; effectiveFrom: Date },
    ) {
        const today = utcToday()
        let candidate = dateKey(current.effectiveFrom) === dateKey(today) ? addUtcDays(today, 1) : today
        for (let i = 0; i < 366; i++) {
            const clash = await tx.crmResellerTier.findUnique({
                where: {
                    companyId_code_effectiveFrom: {
                        companyId: current.companyId,
                        code: current.code,
                        effectiveFrom: candidate,
                    },
                },
                select: { id: true },
            })
            if (!clash) return candidate
            if (!(await this.isReferenced(clash.id, tx))) return candidate
            candidate = addUtcDays(candidate, 1)
        }
        throw new ConflictException('No open effective date for this tier')
    }

    private auditTier(
        tx: Prisma.TransactionClient,
        tierId: string,
        before: {
            name: string
            packageAmount: Prisma.Decimal
            discountPct: Prisma.Decimal
            rebatePct: Prisma.Decimal
            isActive: boolean
            packageProductId: string | null
            upgradeProductId: string | null
        },
        next: {
            name?: string
            packageAmount?: Prisma.Decimal
            discountPct?: Prisma.Decimal
            rebatePct?: Prisma.Decimal
            isActive?: boolean
            packageProductId?: string | null
            upgradeProductId?: string | null
        },
        userId: string,
    ) {
        const changes: SystemChange[] = []
        const push = (field: string, from: unknown, to: unknown) => {
            if (String(from ?? '') === String(to ?? '')) return
            changes.push({ field, from, to })
        }
        if (next.packageProductId !== undefined) {
            push('packageProductId', before.packageProductId, next.packageProductId)
        }
        if (next.upgradeProductId !== undefined) {
            push('upgradeProductId', before.upgradeProductId, next.upgradeProductId)
        }
        if (next.name !== undefined) push('name', before.name, next.name)
        if (next.packageAmount !== undefined) push('packageAmount', before.packageAmount, next.packageAmount)
        if (next.discountPct !== undefined) push('discountPct', before.discountPct, next.discountPct)
        if (next.rebatePct !== undefined) push('rebatePct', before.rebatePct, next.rebatePct)
        if (next.isActive !== undefined) push('isActive', before.isActive, next.isActive)
        return this.messages.recordSystemOn(tx, { resellerTierId: tierId }, changes, userId)
    }
}

function startOfUtcDay(value: Date): Date {
    return new Date(Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate()))
}
