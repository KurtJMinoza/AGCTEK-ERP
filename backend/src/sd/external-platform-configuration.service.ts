import {
    BadRequestException,
    ConflictException,
    Injectable,
    NotFoundException,
} from '@nestjs/common'
import { Prisma } from '@prisma/client'
import type {
    SdExternalPlatformFeeRule,
    SdExternalPlatformShop,
    SdExternalPlatformShopPrice,
} from '@prisma/client'
import { randomUUID } from 'crypto'
import { FicoTaxCalculationService } from '../fico/fico-tax-calculation.service'
import { PrismaService } from '../prisma/prisma.service'
import {
    BulkExternalPlatformFeeRulesDto,
    BulkExternalPlatformShopPriceDto,
    CreateExternalPlatformShopDto,
    CreateExternalPlatformShopPriceDto,
    ApplyExternalPlatformPricingTemplateDto,
    ExternalPlatformFeePreviewDto,
    ListExternalPlatformPricingTemplatesQueryDto,
    ListExternalPlatformFeeRulesQueryDto,
    ListExternalPlatformShopPricesQueryDto,
    PreviewExternalPlatformPricingTemplateDto,
    SaveExternalPlatformPricingTemplateDto,
    UpdateExternalPlatformShopPriceDto,
    UpdateExternalPlatformShopDto,
    UpdateExternalPlatformPricingTemplateStatusDto,
} from './dto/external-platform-configuration.dto'
import {
    EXTERNAL_PLATFORM_FEE_METHODS,
} from './external-platform-configuration.constants'
import { ExternalPlatformPricingService } from './external-platform-pricing.service'

const Decimal = Prisma.Decimal
type Db = PrismaService | Prisma.TransactionClient

const dateOnly = (value: string) => {
    const date = new Date(`${value.slice(0, 10)}T00:00:00.000Z`)
    if (Number.isNaN(date.getTime())) {
        throw new BadRequestException(`Invalid calendar date: ${value}`)
    }
    return date
}

const dateText = (value: Date) => value.toISOString().slice(0, 10)

type FeeLine = {
    lineNumber: number
    productId: string
    productCategory?: string | null
    quantity: Prisma.Decimal
    unitPrice: Prisma.Decimal
    lineSubtotal: Prisma.Decimal
    grossAmount: Prisma.Decimal
}

type FeeRuleCalculation = Pick<
    SdExternalPlatformFeeRule,
    | 'companyId'
    | 'shopId'
    | 'productId'
    | 'productIds'
    | 'productCategory'
    | 'applicationScope'
    | 'calculationBasis'
    | 'calculationMethod'
    | 'rate'
    | 'fixedAmount'
    | 'templateId'
    | 'templateVersion'
>

export type ResolvedExternalPlatformFees = {
    total: Prisma.Decimal
    breakdown: Array<{
        sourceRuleId: string | null
        sourceTemplateId: string | null
        sourceTemplateVersion: number | null
        sourceTemplateName: string | null
        lineNumber: number | null
        lineNumbers?: number[]
        productId: string | null
        code: string
        name: string
        classification: string
        calculationMethod: string
        calculationBasis: string
        applicationScope: string
        rate: Prisma.Decimal
        fixedAmount: Prisma.Decimal
        estimatedAmount: Prisma.Decimal
        taxAmount: Prisma.Decimal
        taxTreatment: string
        taxRate: Prisma.Decimal
        glAccountId: string | null
        glAccountCode: string | null
        configurationVersion: number
        companyId: string | null
        calculationBase: Prisma.Decimal
        offsetDeterminationKey: string
        offsetAccountId: string | null
        offsetAccountCode: string | null
        taxCodeId: string | null
        taxCalculationMethod: string
        recognitionPolicy: string
        recognitionMode: string
        settlementDeductible: boolean
    }>
}

@Injectable()
export class ExternalPlatformConfigurationService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly taxCalculation: FicoTaxCalculationService = new FicoTaxCalculationService(),
    ) {}

    async listShops(salesSourceId?: string, companyId?: string) {
        return this.prisma.sdExternalPlatformShop.findMany({
            where: {
                ...(salesSourceId ? { salesSourceId } : {}),
                ...(companyId ? { companyId } : {}),
            },
            include: {
                salesSource: { select: { id: true, code: true, name: true } },
                company: { select: { id: true, code: true, name: true } },
                defaultSettlementTreasuryAccount: { select: { id: true, accountCode: true, accountName: true, accountKind: true, status: true, postingBlocked: true } },
                marketplaceCustomer: {
                    select: {
                        id: true,
                        customerNumber: true,
                        companyName: true,
                        status: true,
                        ficoCustomerCompanyAccounts: {
                            where: { status: 'ACTIVE' },
                            select: {
                                id: true,
                                companyId: true,
                                reconciliationAccountId: true,
                                paymentTermsId: true,
                                status: true,
                            },
                        },
                    },
                },
            },
            orderBy: [{ salesSource: { sortOrder: 'asc' } }, { name: 'asc' }],
        })
    }

    async listPricingTemplates(query: ListExternalPlatformPricingTemplatesQueryDto, companyIds?: string[] | null) {
        const rows = await this.prisma.sdExternalPlatformPricingTemplate.findMany({
            where: {
                ...(query.companyId ? { companyId: query.companyId } : {}),
                ...(companyIds ? { companyId: { in: companyIds } } : {}),
                ...(query.salesSourceId ? { salesSourceId: query.salesSourceId } : {}),
                ...(query.shopId ? { shopId: query.shopId } : {}),
                ...(query.status ? { status: query.status } : {}),
            },
            include: {
                company: { select: { id: true, code: true, name: true } },
                salesSource: { select: { id: true, code: true, name: true } },
                shop: { select: { id: true, code: true, name: true } },
                feeRules: { include: this.feeInclude, orderBy: [{ code: 'asc' }, { id: 'asc' }] },
                versions: { select: { version: true, effectiveFrom: true, effectiveTo: true, createdAt: true, createdBy: true }, orderBy: { version: 'desc' }, take: 10 },
                auditLogs: { orderBy: { createdAt: 'desc' }, take: 20 },
                _count: { select: { assignments: true } },
            },
            orderBy: [{ updatedAt: 'desc' }, { name: 'asc' }],
        })
        return rows.map((row) => ({
            ...row,
            feeRules: row.feeRules
                .filter((fee) => fee.templateVersion === row.currentVersion)
                .map((fee) => this.serializeFeeRule(fee)),
            assignmentCount: row._count.assignments,
        }))
    }

    async pricingTemplateCompanyId(id: string) {
        const row = await this.prisma.sdExternalPlatformPricingTemplate.findUnique({ where: { id }, select: { companyId: true } })
        if (!row) throw new NotFoundException('Pricing template not found.')
        return row.companyId
    }

    async savePricingTemplate(
        templateId: string | undefined,
        dto: SaveExternalPlatformPricingTemplateDto,
        performedBy?: string,
    ) {
        await this.assertSource(dto.salesSourceId)
        this.assertPricingValue(dto.pricingMethod, dto.pricingValue)
        const from = dateOnly(dto.effectiveFrom)
        const to = dto.effectiveTo ? dateOnly(dto.effectiveTo) : null
        this.assertDateRange(from, to, 'Pricing template')
        const [company, shop, existing] = await Promise.all([
            this.prisma.company.findUnique({ where: { id: dto.companyId }, select: { id: true } }),
            dto.shopId ? this.prisma.sdExternalPlatformShop.findFirst({
                where: { id: dto.shopId, salesSourceId: dto.salesSourceId, companyId: dto.companyId },
                select: { id: true, companyId: true },
            }) : Promise.resolve(null),
            templateId ? this.prisma.sdExternalPlatformPricingTemplate.findUnique({ where: { id: templateId }, include: { feeRules: true } }) : Promise.resolve(null),
        ])
        if (!company) throw new NotFoundException('Company not found.')
        if (dto.shopId && !shop) throw new BadRequestException('Connected shop must belong to the selected marketplace and company.')
        if (templateId && !existing) throw new NotFoundException('Pricing template not found.')
        if (existing && (existing.companyId !== dto.companyId || existing.salesSourceId !== dto.salesSourceId || existing.shopId !== (dto.shopId ?? null))) {
            throw new BadRequestException('Template company, marketplace, and shop scope cannot be changed after creation.')
        }
        const normalized = dto.feeRules.map((fee) => {
            const name = fee.name.trim()
            const code = (fee.code?.trim() || name.normalize('NFKD').replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_|_$/g, '')).toUpperCase().slice(0, 40)
            if (!name || !code) throw new BadRequestException('Each template fee needs a name and a stable fee code.')
            this.assertFeeInput(fee)
            const feeFrom = dateOnly(fee.validFrom || dto.effectiveFrom)
            const feeTo = fee.validTo ? dateOnly(fee.validTo) : to
            this.assertDateRange(feeFrom, feeTo, `Fee ${code}`)
            const productIds = [...new Set(fee.productIds ?? [])]
            if (productIds.length !== (fee.productIds ?? []).length) throw new BadRequestException(`Fee ${code} contains duplicate products.`)
            return { ...fee, productIds, name, code, classification: fee.classification ?? 'OTHER', feeFrom, feeTo }
        })
        const selectedProductIds = [...new Set(normalized.flatMap((fee) => fee.productIds))]
        if (selectedProductIds.length) {
            const products = await this.prisma.sdProduct.findMany({ where: { id: { in: selectedProductIds } }, select: { id: true } })
            if (products.length !== selectedProductIds.length) throw new BadRequestException('One or more selected fee products are unavailable.')
        }
        const codes = normalized.map((fee) => fee.code)
        if (new Set(codes).size !== codes.length) throw new BadRequestException('Fee codes must be unique inside a pricing template.')
        const version = (existing?.currentVersion ?? 0) + 1
        const template = await this.prisma.$transaction(async (db) => {
            for (const fee of normalized) {
                await this.assertFeeAccountAssignments(db, dto.companyId, {
                    classification: fee.classification,
                    taxTreatment: fee.taxTreatment,
                    glAccountId: fee.glAccountId,
                    offsetDeterminationKey: fee.offsetDeterminationKey ?? 'PAYMENT_CLEARING',
                    offsetAccountId: fee.offsetAccountId,
                    taxCodeId: fee.taxCodeId ?? null,
                })
            }
            const saved = existing
                ? await db.sdExternalPlatformPricingTemplate.update({
                      where: { id: existing.id },
                      data: {
                          name: dto.name.trim(), description: dto.description?.trim() || null,
                          pricingMethod: dto.pricingMethod, pricingValue: new Decimal(dto.pricingValue),
                          effectiveFrom: from, effectiveTo: to, currentVersion: version,
                          updatedBy: performedBy ?? null,
                      },
                  })
                : await db.sdExternalPlatformPricingTemplate.create({
                      data: {
                          id: randomUUID(), companyId: dto.companyId, salesSourceId: dto.salesSourceId,
                          shopId: dto.shopId ?? null, name: dto.name.trim(), description: dto.description?.trim() || null,
                          pricingMethod: dto.pricingMethod, pricingValue: new Decimal(dto.pricingValue),
                          effectiveFrom: from, effectiveTo: to, status: 'DRAFT', currentVersion: version,
                          createdBy: performedBy ?? null, updatedBy: performedBy ?? null,
                      },
                  })
            const snapshot = {
                name: dto.name.trim(), description: dto.description?.trim() || null,
                companyId: dto.companyId, salesSourceId: dto.salesSourceId, shopId: dto.shopId ?? null,
                pricingMethod: dto.pricingMethod, pricingValue: String(dto.pricingValue),
                effectiveFrom: from.toISOString().slice(0, 10), effectiveTo: to?.toISOString().slice(0, 10) ?? null,
                feeRules: normalized.map(({ feeFrom, feeTo, ...fee }) => ({ ...fee, validFrom: feeFrom.toISOString().slice(0, 10), validTo: feeTo?.toISOString().slice(0, 10) ?? null })),
            }
            await db.sdExternalPlatformPricingTemplateVersion.create({
                data: { id: randomUUID(), templateId: saved.id, version, snapshot: snapshot as Prisma.InputJsonValue, effectiveFrom: from, effectiveTo: to, createdBy: performedBy ?? null },
            })
            await db.sdExternalPlatformPricingTemplateAudit.create({ data: {
                id: randomUUID(), templateId: saved.id, action: existing ? 'VERSION_CREATE' : 'CREATE',
                previousValues: existing ? ({ version: existing.currentVersion, status: existing.status, pricingMethod: existing.pricingMethod, pricingValue: String(existing.pricingValue), effectiveFrom: dateText(existing.effectiveFrom), effectiveTo: existing.effectiveTo ? dateText(existing.effectiveTo) : null } as Prisma.InputJsonValue) : undefined,
                newValues: snapshot as Prisma.InputJsonValue, performedBy: performedBy ?? null,
            } })
            for (const fee of normalized) {
                const assignment = await this.assertFeeAccountAssignments(db, dto.companyId, {
                    classification: fee.classification,
                    taxTreatment: fee.taxTreatment,
                    glAccountId: fee.glAccountId,
                    offsetDeterminationKey: fee.offsetDeterminationKey ?? 'PAYMENT_CLEARING',
                    offsetAccountId: fee.offsetAccountId,
                    taxCodeId: fee.taxCodeId ?? null,
                })
                const row = await db.sdExternalPlatformFeeRule.create({
                    data: {
                        id: randomUUID(), salesSourceId: dto.salesSourceId, companyId: dto.companyId,
                        shopId: dto.shopId ?? null, templateId: saved.id, templateVersion: version,
                        code: fee.code, name: fee.name, classification: fee.classification,
                        calculationMethod: fee.calculationMethod,
                        calculationBasis: fee.calculationBasis ?? 'DISCOUNTED_AMOUNT',
                        applicationScope: fee.applicationScope ?? 'PER_ITEM',
                        rate: new Decimal(fee.rate ?? 0), fixedAmount: new Decimal(fee.fixedAmount ?? 0),
                        minimumAmount: fee.minimumAmount === undefined ? null : new Decimal(fee.minimumAmount),
                        maximumAmount: fee.maximumAmount === undefined ? null : new Decimal(fee.maximumAmount),
                        productId: null, productIds: fee.productIds, productCategory: fee.productCategory?.trim() || null,
                        taxTreatment: fee.taxTreatment ?? 'NONE', taxRate: new Decimal(fee.taxRate ?? 0),
                        glAccountId: fee.glAccountId, glAccountCode: assignment.glAccountCode,
                        offsetDeterminationKey: fee.offsetDeterminationKey ?? 'PAYMENT_CLEARING',
                        offsetAccountId: fee.offsetAccountId,
                        taxCodeId: fee.taxCodeId ?? null, taxCalculationMethod: fee.taxCalculationMethod ?? 'TAX_EXCLUSIVE',
                        recognitionPolicy: fee.recognitionPolicy ?? 'AT_SETTLEMENT', recognitionMode: fee.recognitionMode ?? 'ESTIMATED',
                        settlementDeductible: fee.settlementDeductible ?? true, configurationVersion: version,
                        validFrom: fee.feeFrom, validTo: fee.feeTo, isActive: true,
                        createdBy: performedBy ?? null, updatedBy: performedBy ?? null,
                    },
                    include: this.feeInclude,
                })
                await this.auditFee(db, {
                    feeRuleId: row.id, salesSourceId: row.salesSourceId, shopId: row.shopId,
                    action: 'TEMPLATE_VERSION_CREATE', newValues: this.feeAuditValues(row), performedBy,
                })
            }
            return saved
        }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable })
        return this.prisma.sdExternalPlatformPricingTemplate.findUnique({
            where: { id: template.id },
            include: { feeRules: { where: { templateVersion: version }, include: this.feeInclude }, versions: { orderBy: { version: 'desc' }, take: 10 } },
        })
    }

    async duplicatePricingTemplate(id: string, performedBy?: string) {
        const source = await this.prisma.sdExternalPlatformPricingTemplate.findUnique({
            where: { id }, include: { feeRules: { where: { templateVersion: { not: null } }, include: this.feeInclude } },
        })
        if (!source) throw new NotFoundException('Pricing template not found.')
        const currentRules = source.feeRules.filter((fee) => fee.templateVersion === source.currentVersion)
        const dto: SaveExternalPlatformPricingTemplateDto = {
            name: `${source.name} Copy`, description: source.description ?? undefined,
            companyId: source.companyId, salesSourceId: source.salesSourceId, shopId: source.shopId ?? undefined,
            pricingMethod: source.pricingMethod as SaveExternalPlatformPricingTemplateDto['pricingMethod'],
            pricingValue: Number(source.pricingValue), effectiveFrom: dateText(source.effectiveFrom),
            effectiveTo: source.effectiveTo ? dateText(source.effectiveTo) : undefined,
            feeRules: currentRules.map((fee) => ({
                code: fee.code, name: fee.name, classification: fee.classification as never,
                calculationMethod: fee.calculationMethod as never, calculationBasis: fee.calculationBasis as never,
                applicationScope: fee.applicationScope as never, rate: Number(fee.rate), fixedAmount: Number(fee.fixedAmount),
                minimumAmount: fee.minimumAmount ? Number(fee.minimumAmount) : undefined,
                maximumAmount: fee.maximumAmount ? Number(fee.maximumAmount) : undefined,
                companyId: source.companyId, productCategory: fee.productCategory ?? undefined, productIds: fee.productIds ?? [],
                taxTreatment: fee.taxTreatment as never, taxRate: Number(fee.taxRate),
                glAccountId: fee.glAccountId ?? '', offsetAccountId: fee.offsetAccountId ?? '',
                offsetDeterminationKey: fee.offsetDeterminationKey as never, taxCodeId: fee.taxCodeId ?? undefined,
                taxCalculationMethod: fee.taxCalculationMethod as never,
                recognitionPolicy: fee.recognitionPolicy as never, recognitionMode: fee.recognitionMode as never,
                settlementDeductible: fee.settlementDeductible,
                validFrom: dateText(fee.validFrom), validTo: fee.validTo ? dateText(fee.validTo) : undefined,
                isActive: fee.isActive,
            })),
        }
        return this.savePricingTemplate(undefined, dto, performedBy)
    }

    async updatePricingTemplateStatus(id: string, dto: UpdateExternalPlatformPricingTemplateStatusDto, performedBy?: string) {
        const existing = await this.prisma.sdExternalPlatformPricingTemplate.findUnique({ where: { id } })
        if (!existing) throw new NotFoundException('Pricing template not found.')
        if (existing.status === 'ARCHIVED' && dto.status !== 'ARCHIVED') throw new BadRequestException('Archived pricing templates cannot be reactivated; duplicate the template to use it again.')
        if (dto.status === 'ACTIVE') {
            const currentVersion = await this.prisma.sdExternalPlatformPricingTemplateVersion.findFirst({ where: { templateId: id, version: existing.currentVersion } })
            if (!currentVersion) throw new BadRequestException('Save a valid template version before activating it.')
        }
        return this.prisma.$transaction(async (db) => {
            const updated = await db.sdExternalPlatformPricingTemplate.update({ where: { id }, data: { status: dto.status, updatedBy: performedBy ?? null } })
            await db.sdExternalPlatformPricingTemplateAudit.create({ data: {
                id: randomUUID(), templateId: id, action: `STATUS_${dto.status}`,
                previousValues: { status: existing.status, version: existing.currentVersion } as Prisma.InputJsonValue,
                newValues: { status: updated.status, version: updated.currentVersion } as Prisma.InputJsonValue,
                performedBy: performedBy ?? null,
            } })
            return updated
        })
    }

    async listPricingTemplateVersions(id: string) {
        const template = await this.prisma.sdExternalPlatformPricingTemplate.findUnique({ where: { id }, select: { id: true } })
        if (!template) throw new NotFoundException('Pricing template not found.')
        return this.prisma.sdExternalPlatformPricingTemplateVersion.findMany({ where: { templateId: id }, orderBy: { version: 'desc' } })
    }

    async previewPricingTemplateApplication(dto: PreviewExternalPlatformPricingTemplateDto) {
        const template = dto.templateId
            ? await this.prisma.sdExternalPlatformPricingTemplate.findUnique({ where: { id: dto.templateId } })
            : null
        if (!template) throw new NotFoundException('Save a template draft before previewing its product impact.')
        if (template.companyId !== dto.companyId || (dto.shopId && template.shopId && template.shopId !== dto.shopId)) throw new BadRequestException('Template scope does not match the selected company or shop.')
        const products = await this.resolveTemplateProducts(dto)
        const manualPriceByProduct = new Map((dto.productPriceOverrides ?? []).map((row) => [row.productId, new Decimal(row.price)]))
        if (template.pricingMethod === 'MANUAL' && products.some((product) => !manualPriceByProduct.has(product.id))) {
            throw new BadRequestException('Manual pricing templates require a product-specific selling price for every selected product.')
        }
        const preview = []
        const pricing = new ExternalPlatformPricingService(this.prisma)
        for (const product of products) {
            const variant = product.variants.find((row) => row.isDefault) ?? product.variants[0]
            const originalSrp = new Decimal(variant?.price ?? product.price)
            const currentPrice = (await pricing.resolveForLines(template.salesSourceId, dto.shopId ?? template.shopId ?? undefined, dto.companyId, dto.effectiveFrom, [{ productId: product.id, originalSrp }])).get(ExternalPlatformPricingService.lineKey(product.id))
            const hasProductPriceOverride = currentPrice?.source === 'SHOP_PRICE' || currentPrice?.source === 'COMPANY_PRICE'
            const platformPrice = manualPriceByProduct.get(product.id) ?? (hasProductPriceOverride && currentPrice
                ? currentPrice.price
                : ExternalPlatformPricingService.calculatePrice(originalSrp, template.pricingMethod, template.pricingValue))
            const fees = await this.resolveFees(template.salesSourceId, dto.shopId ?? template.shopId ?? undefined, dto.effectiveFrom, [{
                lineNumber: 1, productId: product.id, productCategory: product.category,
                quantity: new Decimal(1), unitPrice: platformPrice, lineSubtotal: platformPrice, grossAmount: platformPrice,
            }], dto.companyId, template.id)
            const cost = variant?.cost ? new Decimal(variant.cost) : null
            preview.push({
                productId: product.id, sku: product.sku, productName: product.name, category: product.category,
                originalSrp, platformPrice, priceSource: hasProductPriceOverride ? currentPrice?.source : 'PRICING_TEMPLATE',
                feeBreakdown: fees.breakdown.map((fee) => ({ code: fee.code, name: fee.name, amount: fee.estimatedAmount })),
                totalDeductions: fees.total, expectedPayout: platformPrice.minus(fees.total),
                estimatedProfitAfterFees: cost ? platformPrice.minus(cost).minus(fees.total) : null,
                costAvailable: Boolean(cost),
            })
        }
        return { templateId: template.id, version: template.currentVersion, products: preview }
    }

    async applyPricingTemplate(id: string, dto: ApplyExternalPlatformPricingTemplateDto, performedBy?: string) {
        const template = await this.prisma.sdExternalPlatformPricingTemplate.findUnique({ where: { id } })
        if (!template) throw new NotFoundException('Pricing template not found.')
        if (template.status !== 'ACTIVE') throw new BadRequestException('Only active templates can be assigned to products.')
        if (template.companyId !== dto.companyId || (dto.shopId && template.shopId && template.shopId !== dto.shopId)) throw new BadRequestException('Template scope does not match the selected company or shop.')
        const effectiveFrom = dateOnly(dto.effectiveFrom)
        if (effectiveFrom < template.effectiveFrom || (template.effectiveTo && effectiveFrom > template.effectiveTo)) throw new BadRequestException('Assignment effective date must be inside the template effective period.')
        const products = await this.resolveTemplateProducts(dto)
        if (!products.length) throw new BadRequestException('No eligible products match this template assignment.')
        const manualPriceByProduct = new Map((dto.productPriceOverrides ?? []).map((row) => [row.productId, row.price]))
        if (template.pricingMethod === 'MANUAL' && products.some((product) => !manualPriceByProduct.has(product.id))) {
            throw new BadRequestException('Manual pricing templates require a product-specific selling price for every selected product.')
        }
        if ([...manualPriceByProduct.keys()].some((productId) => !products.some((product) => product.id === productId))) {
            throw new BadRequestException('A manual price override references a product outside the selected assignment scope.')
        }
        const assignments = await this.prisma.$transaction(async (db) => {
            const applied = []
            for (const product of products) {
                const overlapping = await db.sdExternalPlatformPricingTemplateAssignment.findMany({
                    where: {
                        companyId: dto.companyId, salesSourceId: template.salesSourceId,
                        shopId: dto.shopId ?? template.shopId ?? null, productId: product.id,
                        status: 'ACTIVE', validFrom: { lte: template.effectiveTo ?? new Date('9999-12-31T00:00:00.000Z') },
                        OR: [{ validTo: null }, { validTo: { gte: effectiveFrom } }],
                    },
                    orderBy: [{ validFrom: 'desc' }, { updatedAt: 'desc' }],
                })
                const prior = overlapping.find((row) => row.validFrom.getTime() === effectiveFrom.getTime() && row.templateId === template.id && row.templateVersion === template.currentVersion)
                if (prior && overlapping.length === 1 && prior.templateId === template.id && prior.templateVersion === template.currentVersion && prior.validFrom.getTime() === effectiveFrom.getTime()) {
                    applied.push(prior)
                    continue
                }
                for (const priorRow of overlapping) {
                    const previous = { templateId: priorRow.templateId, templateVersion: priorRow.templateVersion, validFrom: dateText(priorRow.validFrom), validTo: priorRow.validTo ? dateText(priorRow.validTo) : null, status: priorRow.status }
                    const updated = priorRow.validFrom < effectiveFrom
                        ? await db.sdExternalPlatformPricingTemplateAssignment.update({ where: { id: priorRow.id }, data: { validTo: new Date(effectiveFrom.getTime() - 86400000), updatedBy: performedBy ?? null } })
                        : await db.sdExternalPlatformPricingTemplateAssignment.update({ where: { id: priorRow.id }, data: { status: 'INACTIVE', updatedBy: performedBy ?? null } })
                    await db.sdExternalPlatformPricingTemplateAssignmentAudit.create({ data: { id: randomUUID(), assignmentId: updated.id, action: 'SUPERSEDE', previousValues: previous as Prisma.InputJsonValue, newValues: { status: updated.status, validTo: updated.validTo ? dateText(updated.validTo) : null } as Prisma.InputJsonValue, performedBy: performedBy ?? null } })
                }
                const assignment = await db.sdExternalPlatformPricingTemplateAssignment.create({
                    data: {
                        id: randomUUID(), templateId: template.id, companyId: template.companyId,
                        salesSourceId: template.salesSourceId, shopId: dto.shopId ?? template.shopId,
                        productId: product.id, templateVersion: template.currentVersion,
                        pricingMethod: manualPriceByProduct.has(product.id) ? 'MANUAL' : template.pricingMethod,
                        pricingValue: manualPriceByProduct.has(product.id) ? new Decimal(manualPriceByProduct.get(product.id)!) : template.pricingValue,
                        status: 'ACTIVE', validFrom: effectiveFrom, validTo: template.effectiveTo,
                        createdBy: performedBy ?? null, updatedBy: performedBy ?? null,
                    },
                })
                await db.sdExternalPlatformPricingTemplateAssignmentAudit.create({ data: {
                    id: randomUUID(), assignmentId: assignment.id, action: 'ASSIGN',
                    newValues: { templateId: template.id, templateVersion: template.currentVersion, companyId: template.companyId, salesSourceId: template.salesSourceId, shopId: assignment.shopId, productId: product.id, validFrom: effectiveFrom, validTo: assignment.validTo } as Prisma.InputJsonValue,
                    performedBy: performedBy ?? null,
                } })
                applied.push(assignment)
            }
            return applied
        }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable })
        return { assignedCount: assignments.length, assignmentIds: assignments.map((row) => row.id), templateId: template.id, templateVersion: template.currentVersion }
    }

    private async resolveTemplateProducts(dto: ApplyExternalPlatformPricingTemplateDto) {
        if (!dto.allEligible && !dto.productIds?.length && !dto.categories?.length) throw new BadRequestException('Select products, one or more categories, or all eligible products.')
        const requestedIds = [...new Set(dto.productIds ?? [])]
        const where = {
            isActive: true,
            status: 'ACTIVE',
            ...(dto.allEligible ? {} : requestedIds.length ? { id: { in: requestedIds } } : { category: { in: [...new Set(dto.categories ?? [])] } }),
        }
        const products = await this.prisma.sdProduct.findMany({
            where,
            select: {
                id: true, sku: true, name: true, category: true, price: true,
                variants: { where: { isActive: true }, select: { id: true, price: true, cost: true, isDefault: true } },
            },
            orderBy: [{ category: 'asc' }, { name: 'asc' }],
            take: 5000,
        })
        if (requestedIds.length && products.length !== requestedIds.length) throw new BadRequestException('One or more selected products are inactive or no longer available.')
        if (dto.allEligible && products.length === 5000) throw new BadRequestException('The all-products assignment exceeds the 5,000 product safety limit. Apply by category or smaller selected batches.')
        return products
    }

    async createShop(
        salesSourceId: string,
        dto: CreateExternalPlatformShopDto,
        performedBy?: string,
    ) {
        await this.assertSource(salesSourceId)
        this.assertPricingValue(
            dto.defaultPricingMethod ?? 'STANDARD_SRP',
            dto.defaultPricingValue ?? 0,
        )
        const company = await this.prisma.company.findUnique({
            where: { id: dto.companyId },
            select: { id: true },
        })
        if (!company) throw new NotFoundException('Company not found.')
        if (dto.defaultSettlementTreasuryAccountId) {
            await this.assertSettlementTreasuryAccount(dto.defaultSettlementTreasuryAccountId, dto.companyId)
        }
        const duplicate = await this.prisma.sdExternalPlatformShop.findFirst({
            where: { salesSourceId, code: dto.code.trim().toUpperCase() },
            select: { id: true },
        })
        if (duplicate)
            throw new ConflictException(
                'A shop with this code already exists for the platform.',
            )
        const shop = await this.prisma.$transaction(async (db) => {
            const created = await db.sdExternalPlatformShop.create({
                data: {
                    salesSourceId,
                    companyId: dto.companyId,
                    code: dto.code.trim().toUpperCase(),
                    name: dto.name.trim(),
                    description: dto.description?.trim() || null,
                    defaultPricingMethod:
                        dto.defaultPricingMethod ?? 'STANDARD_SRP',
                    defaultPricingValue: new Decimal(
                        dto.defaultPricingValue ?? 0,
                    ),
                    defaultSettlementTreasuryAccountId: dto.defaultSettlementTreasuryAccountId || null,
                    isActive: dto.isActive ?? true,
                    createdBy: performedBy ?? null,
                    updatedBy: performedBy ?? null,
                },
                include: this.shopInclude,
            })
            await this.auditShop(db, {
                shopId: created.id,
                salesSourceId,
                action: 'CREATE',
                newValues: this.shopAuditValues(created),
                performedBy,
            })
            return created
        })
        return this.serializeShop(shop)
    }

    async listShopPrices(query: ListExternalPlatformShopPricesQueryDto) {
        if (!query.shopId && !(query.salesSourceId && query.companyId))
            throw new BadRequestException('Select a connected shop or a platform and company to load prices.')
        const rows = await this.prisma.sdExternalPlatformShopPrice.findMany({
            where: {
                ...(query.shopId ? { shopId: query.shopId } : {
                    salesSourceId: query.salesSourceId,
                    companyId: query.companyId,
                }),
                ...(query.productId ? { productId: query.productId } : {}),
                ...(query.activeOnly ? { isActive: true } : {}),
            },
            include: this.shopPriceInclude,
            orderBy: [{ product: { name: 'asc' } }, { validFrom: 'desc' }],
        })
        return rows.map((row) => this.serializeShopPrice(row))
    }

    async createShopPrice(
        dto: CreateExternalPlatformShopPriceDto,
        performedBy?: string,
    ) {
        const shop = await this.assertShop(dto.shopId)
        const validFrom = dateOnly(dto.validFrom)
        const validTo = dto.validTo ? dateOnly(dto.validTo) : null
        this.assertDateRange(validFrom, validTo, 'Price')
        await this.assertProduct(dto.productId)
        await this.assertVariant(dto.variantId, dto.productId)
        const row = await this.prisma.$transaction(
            async (db) => {
                await this.assertShopPriceNoOverlap(
                    db,
                    { salesSourceId: shop.salesSourceId, companyId: shop.companyId, shopId: shop.id },
                    dto.productId,
                    dto.variantId ?? null,
                    validFrom,
                    validTo,
                )
                const created = await db.sdExternalPlatformShopPrice.create({
                    data: {
                        salesSourceId: shop.salesSourceId,
                        companyId: shop.companyId,
                        shopId: dto.shopId,
                        productId: dto.productId,
                        variantId: dto.variantId ?? null,
                        price: new Decimal(dto.price),
                        pricingMethod: dto.pricingMethod ?? 'FIXED',
                        validFrom,
                        validTo,
                        isActive: dto.isActive ?? true,
                        createdBy: performedBy ?? null,
                        updatedBy: performedBy ?? null,
                    },
                    include: this.shopPriceInclude,
                })
                await this.auditShopPrice(
                    db,
                    created,
                    'CREATE',
                    undefined,
                    performedBy,
                )
                return created
            },
            { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
        )
        return this.serializeShopPrice(row)
    }

    async updateShopPrice(
        id: string,
        dto: UpdateExternalPlatformShopPriceDto,
        performedBy?: string,
    ) {
        const existing =
            await this.prisma.sdExternalPlatformShopPrice.findUnique({
                where: { id },
                include: this.shopPriceInclude,
            })
        if (!existing)
            throw new NotFoundException('Shop product price not found.')
        const validFrom = dto.validFrom
            ? dateOnly(dto.validFrom)
            : existing.validFrom
        const validTo =
            dto.validTo === undefined
                ? existing.validTo
                : dto.validTo
                  ? dateOnly(dto.validTo)
                  : null
        this.assertDateRange(validFrom, validTo, 'Price')
        const nextVariantId = dto.variantId === undefined ? existing.variantId : dto.variantId
        await this.assertVariant(nextVariantId, existing.productId)
        const row = await this.prisma.$transaction(
            async (db) => {
                await this.assertShopPriceNoOverlap(
                    db,
                    { salesSourceId: existing.salesSourceId, companyId: existing.companyId, shopId: existing.shopId },
                    existing.productId,
                    nextVariantId,
                    validFrom,
                    validTo,
                    id,
                )
                const updated = await db.sdExternalPlatformShopPrice.update({
                    where: { id },
                    data: {
                        price:
                            dto.price === undefined
                                ? undefined
                                : new Decimal(dto.price),
                        variantId: dto.variantId === undefined ? undefined : dto.variantId,
                        pricingMethod: dto.pricingMethod,
                        validFrom: dto.validFrom ? validFrom : undefined,
                        validTo:
                            dto.validTo === undefined ? undefined : validTo,
                        isActive: dto.isActive,
                        updatedBy: performedBy ?? undefined,
                    },
                    include: this.shopPriceInclude,
                })
                await this.auditShopPrice(
                    db,
                    updated,
                    updated.isActive ? 'UPDATE' : 'DEACTIVATE',
                    existing,
                    performedBy,
                )
                return updated
            },
            { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
        )
        return this.serializeShopPrice(row)
    }

    async deleteShopPrice(id: string, performedBy?: string) {
        return this.updateShopPrice(id, { isActive: false }, performedBy)
    }

    async bulkSaveShopPrices(
        dto: BulkExternalPlatformShopPriceDto,
        performedBy?: string,
    ) {
        let scope: { salesSourceId: string; companyId: string; shopId: string | null }
        if (dto.shopId) {
            const shop = await this.assertShop(dto.shopId)
            if (dto.salesSourceId && dto.salesSourceId !== shop.salesSourceId)
                throw new BadRequestException('The connected shop does not belong to the selected platform.')
            if (dto.companyId && dto.companyId !== shop.companyId)
                throw new BadRequestException('The connected shop does not belong to the selected company.')
            scope = { salesSourceId: shop.salesSourceId, companyId: shop.companyId, shopId: shop.id }
        } else {
            if (!dto.salesSourceId || !dto.companyId)
                throw new BadRequestException('Select a platform and company for company-level pricing.')
            await this.assertSource(dto.salesSourceId)
            const company = await this.prisma.company.findUnique({ where: { id: dto.companyId }, select: { id: true } })
            if (!company) throw new NotFoundException('Company not found.')
            scope = { salesSourceId: dto.salesSourceId, companyId: dto.companyId, shopId: null }
        }
        const validFrom = dateOnly(dto.validFrom)
        const validTo = dto.validTo ? dateOnly(dto.validTo) : null
        this.assertDateRange(validFrom, validTo, 'Price')
        const priceScopes = dto.items.map((item) => `${item.productId}:${item.variantId ?? ''}`)
        if (new Set(priceScopes).size !== priceScopes.length)
            throw new BadRequestException(
                'Each product/variant may appear only once in a bulk shop price update.',
            )
        const productIds = [...new Set(dto.items.map((item) => item.productId))]
        await Promise.all(productIds.map((id) => this.assertProduct(id)))
        await Promise.all(dto.items.map((item) => this.assertVariant(item.variantId, item.productId)))
        const rows = await this.prisma.$transaction(
            async (db) => {
                const saved = []
                for (const item of dto.items) {
                    const existing =
                        await db.sdExternalPlatformShopPrice.findFirst({
                            where: { ...scope, productId: item.productId, variantId: item.variantId ?? null, validFrom },
                            include: this.shopPriceInclude,
                        })
                    await this.assertShopPriceNoOverlap(
                        db,
                        scope,
                        item.productId,
                        item.variantId ?? null,
                        validFrom,
                        validTo,
                        existing?.id,
                    )
                    const row = existing
                        ? await db.sdExternalPlatformShopPrice.update({
                            where: { id: existing.id },
                            data: {
                                price: new Decimal(item.price),
                                pricingMethod: item.pricingMethod ?? 'FIXED',
                                validTo,
                                isActive: dto.isActive ?? true,
                                updatedBy: performedBy ?? undefined,
                            },
                            include: this.shopPriceInclude,
                        })
                        : await db.sdExternalPlatformShopPrice.create({
                        data: {
                            ...scope,
                            productId: item.productId,
                            variantId: item.variantId ?? null,
                            price: new Decimal(item.price),
                            pricingMethod: item.pricingMethod ?? 'FIXED',
                            validFrom,
                            validTo,
                            isActive: dto.isActive ?? true,
                            createdBy: performedBy ?? null,
                            updatedBy: performedBy ?? null,
                        },
                        include: this.shopPriceInclude,
                    })
                    await this.auditShopPrice(
                        db,
                        row,
                        'BULK_UPSERT',
                        existing ?? undefined,
                        performedBy,
                    )
                    saved.push(row)
                }
                return saved
            },
            { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
        )
        return {
            data: rows.map((row) => this.serializeShopPrice(row)),
            count: rows.length,
        }
    }

    async updateShop(
        id: string,
        dto: UpdateExternalPlatformShopDto,
        performedBy?: string,
    ) {
        const existing = await this.prisma.sdExternalPlatformShop.findUnique({
            where: { id },
            include: this.shopInclude,
        })
        if (!existing)
            throw new NotFoundException('External platform shop not found.')
        const method = dto.defaultPricingMethod ?? existing.defaultPricingMethod
        const value =
            dto.defaultPricingValue ?? Number(existing.defaultPricingValue)
        this.assertPricingValue(method, value)
        if (dto.companyId) {
            const company = await this.prisma.company.findUnique({
                where: { id: dto.companyId },
                select: { id: true },
            })
            if (!company) throw new NotFoundException('Company not found.')
        }
        if (dto.marketplaceCustomerId) {
            const customer = await this.prisma.sdCustomer.findFirst({
                where: { id: dto.marketplaceCustomerId, status: 'ACTIVE' },
                select: { id: true },
            })
            if (!customer) throw new BadRequestException('Choose an active marketplace customer from the customer master.')
        }
        const nextDefaultTreasuryId = dto.defaultSettlementTreasuryAccountId === undefined
            ? existing.defaultSettlementTreasuryAccountId
            : dto.defaultSettlementTreasuryAccountId
        if (nextDefaultTreasuryId) {
            await this.assertSettlementTreasuryAccount(nextDefaultTreasuryId, dto.companyId ?? existing.companyId)
        }
        const updated = await this.prisma.$transaction(async (db) => {
            const row = await db.sdExternalPlatformShop.update({
                where: { id },
                data: {
                    companyId: dto.companyId,
                    name: dto.name?.trim(),
                    description:
                        dto.description === undefined
                            ? undefined
                            : dto.description.trim() || null,
                    defaultPricingMethod: dto.defaultPricingMethod,
                    defaultPricingValue:
                        dto.defaultPricingValue === undefined
                            ? undefined
                            : new Decimal(dto.defaultPricingValue),
                    isActive: dto.isActive,
                    marketplaceCustomerId:
                        dto.marketplaceCustomerId === undefined
                            ? undefined
                            : dto.marketplaceCustomerId || null,
                    defaultSettlementTreasuryAccountId:
                        dto.defaultSettlementTreasuryAccountId === undefined
                            ? undefined
                            : dto.defaultSettlementTreasuryAccountId || null,
                    updatedBy: performedBy ?? undefined,
                },
                include: this.shopInclude,
            })
            await this.auditShop(db, {
                shopId: id,
                salesSourceId: row.salesSourceId,
                action: row.isActive ? 'UPDATE' : 'DEACTIVATE',
                previousValues: this.shopAuditValues(existing),
                newValues: this.shopAuditValues(row),
                performedBy,
            })
            return row
        })
        return this.serializeShop(updated)
    }

    async deleteShop(id: string) {
        const shop = await this.prisma.sdExternalPlatformShop.findUnique({
            where: { id },
            select: { id: true, isActive: true },
        })
        if (!shop)
            throw new NotFoundException('External platform shop not found.')
        const count = await this.prisma.sdExtPlatformTransaction.count({
            where: { shopId: id },
        })
        if (count > 0)
            throw new ConflictException(
                'This shop has transactions. Deactivate it instead of deleting it.',
            )
        await this.prisma.sdExternalPlatformShop.delete({ where: { id } })
    }

    async listFeeRules(query: ListExternalPlatformFeeRulesQueryDto) {
        const rows = await this.prisma.sdExternalPlatformFeeRule.findMany({
            where: {
                salesSourceId: query.salesSourceId,
                templateId: null,
                ...(query.companyId !== undefined
                    ? { companyId: query.companyId || null }
                    : {}),
                ...(query.shopId !== undefined
                    ? { shopId: query.shopId || null }
                    : {}),
                ...(query.activeOnly ? { isActive: true } : {}),
            },
            include: this.feeInclude,
            orderBy: [
                { shopId: 'asc' },
                { code: 'asc' },
                { validFrom: 'desc' },
            ],
        })
        return rows.map((row) => this.serializeFeeRule(row))
    }

    async listFeeTaxCodes(companyId: string) {
        const effectiveDate = dateOnly(new Date().toISOString().slice(0, 10))
        const settings = await this.prisma.ficoCompanyAccountingSettings.findFirst({
            where: { companyId, status: 'ACTIVE' },
            select: { chartOfAccountsId: true, defaultTaxCode: true },
        })
        if (!settings?.chartOfAccountsId) {
            throw new BadRequestException('Activate company accounting settings and assign a chart of accounts before choosing fee tax codes.')
        }
        const taxCodes = await this.prisma.ficoTaxCode.findMany({
            where: { status: 'ACTIVE', OR: [{ companyId }, { companyId: null }] },
            select: {
                id: true,
                code: true,
                name: true,
                taxType: true,
                taxCategory: true,
                calculationMethod: true,
                isRecoverable: true,
                inputTaxGlAccountId: true,
                withholdingReceivableGlAccountId: true,
                taxRates: {
                    where: {
                        companyId,
                        status: 'ACTIVE',
                        effectiveFrom: { lte: effectiveDate },
                        OR: [{ effectiveTo: null }, { effectiveTo: { gte: effectiveDate } }],
                    },
                    orderBy: { effectiveFrom: 'desc' },
                    take: 1,
                    select: { rate: true, rateUnit: true },
                },
            },
            orderBy: [{ taxCategory: 'asc' }, { code: 'asc' }],
        })
        const accountIds = [...new Set(taxCodes.flatMap((tax) => [tax.inputTaxGlAccountId, tax.withholdingReceivableGlAccountId].filter((id): id is string => Boolean(id))))]
        const eligible = await this.prisma.ficoGlAccount.findMany({
            where: {
                id: { in: accountIds },
                chartOfAccountsId: settings.chartOfAccountsId,
                accountType: 'ASSET',
                status: 'ACTIVE',
                isPostingAccount: true,
                allowAutomaticPosting: true,
                companyAssignments: { some: { companyId, postingEnabled: true } },
            },
            select: { id: true },
        })
        const eligibleIds = new Set(eligible.map((account) => account.id))
        return taxCodes.filter((tax) =>
            tax.taxRates.length > 0 &&
            (tax.taxType === 'WITHHOLDING_TAX'
                ? tax.withholdingReceivableGlAccountId
                : tax.inputTaxGlAccountId) &&
            eligibleIds.has((tax.taxType === 'WITHHOLDING_TAX'
                ? tax.withholdingReceivableGlAccountId
                : tax.inputTaxGlAccountId)!),
        ).map((tax) => ({ ...tax, isDefault: tax.code === settings.defaultTaxCode || tax.id === settings.defaultTaxCode, rate: tax.taxRates[0]?.rate ?? null, rateUnit: tax.taxRates[0]?.rateUnit ?? null, taxRates: undefined }))
    }

    /** Resolve the only permitted marketplace AR control account from the configured counterparty subledger. */
    async resolveMarketplaceFeeReceivable(
        companyId: string,
        salesSourceId: string,
        shopId?: string,
    ) {
        const [source, shop, settings] = await Promise.all([
            this.prisma.sdSalesSource.findUnique({
                where: { id: salesSourceId },
                select: { id: true, code: true, name: true, counterpartyCustomerId: true },
            }),
            shopId
                ? this.prisma.sdExternalPlatformShop.findFirst({
                      where: { id: shopId, salesSourceId },
                      select: { id: true, name: true, companyId: true, marketplaceCustomerId: true },
                  })
                : Promise.resolve(null),
            this.prisma.ficoCompanyAccountingSettings.findFirst({
                where: { companyId, status: 'ACTIVE' },
                select: { chartOfAccountsId: true },
            }),
        ])
        if (!source) throw new NotFoundException('Sales source not found.')
        if (shopId && !shop) throw new BadRequestException('Connected shop does not belong to this sales source.')
        if (shop && shop.companyId !== companyId) throw new BadRequestException('Select the connected shop\'s company for marketplace AR determination.')
        if (!settings?.chartOfAccountsId) throw new BadRequestException('Company accounting settings must have an active chart of accounts.')
        const customerId = shop?.marketplaceCustomerId ?? source.counterpartyCustomerId
        if (!customerId) {
            return { companyId, salesSourceId, shopId: shop?.id ?? null, customerId: null, customerName: null, account: null, error: 'Configure a marketplace counterparty on the connected shop or sales source.' }
        }
        const companyAccount = await this.prisma.ficoCustomerCompanyAccount.findFirst({
            where: { customerId, companyId, status: 'ACTIVE' },
            select: {
                customer: { select: { companyName: true, customerNumber: true, status: true } },
                reconciliationAccountId: true,
                reconciliationAccount: { select: { id: true, accountCode: true, accountName: true, accountType: true, chartOfAccountsId: true, status: true, isPostingAccount: true, allowAutomaticPosting: true, isReconciliationAccount: true, reconciliationType: true, companyAssignments: { where: { companyId, postingEnabled: true }, select: { id: true } } } },
            },
        })
        const account = companyAccount?.reconciliationAccount
        if (!companyAccount || !account || account.chartOfAccountsId !== settings.chartOfAccountsId || account.accountType !== 'ASSET' || account.status !== 'ACTIVE' || !account.isPostingAccount || !account.allowAutomaticPosting || !account.isReconciliationAccount || !['AR', 'CUSTOMER'].includes(account.reconciliationType ?? '') || !account.companyAssignments.length) {
            return {
                companyId, salesSourceId, shopId: shop?.id ?? null, customerId,
                customerName: companyAccount?.customer.companyName ?? null, account: null,
                error: 'The marketplace counterparty needs an active FICO company account with a posting-enabled customer reconciliation account in this company chart.',
            }
        }
        return {
            companyId, salesSourceId, shopId: shop?.id ?? null, customerId,
            customerName: companyAccount.customer.companyName,
            account: { id: account.id, accountCode: account.accountCode, accountName: account.accountName },
            error: null,
        }
    }

    /** Explicit, audited recovery for legacy confirmed transactions with an incomplete fee-account snapshot. */
    async recoverFeeSnapshotAssignments(transactionId: string, performedBy?: string) {
        const tx = await this.prisma.sdExtPlatformTransaction.findUnique({
            where: { id: transactionId },
            select: { id: true, salesSourceId: true, shopId: true, companyId: true, transactionDate: true },
        })
        if (!tx) throw new NotFoundException('External platform transaction not found.')
        const [feeSnapshots, lines] = await Promise.all([
            this.prisma.sdExternalPlatformTransactionFee.findMany({ where: { transactionId } }),
            this.prisma.sdExtPlatformTransactionLine.findMany({
                where: { transactionId },
                select: { lineNumber: true, productId: true },
            }),
        ])
        const productIds = [...new Set(lines.map((line) => line.productId).filter((id): id is string => Boolean(id)))]
        const products = productIds.length
            ? await this.prisma.sdProduct.findMany({ where: { id: { in: productIds } }, select: { id: true, category: true } })
            : []
        const productCategories = new Map(products.map((product) => [product.id, product.category]))
        const incomplete = feeSnapshots.filter((fee) =>
            fee.estimatedAmount.gt(0) && fee.postingStatus === 'NOT_POSTED' &&
            !fee.sourceRuleId,
        )
        if (!incomplete.length) return { recovered: 0 }
        const rules = await this.prisma.sdExternalPlatformFeeRule.findMany({
            where: {
                salesSourceId: tx.salesSourceId,
                templateId: null,
                isActive: true,
                validFrom: { lte: dateOnly(tx.transactionDate.toISOString().slice(0, 10)) },
                OR: [{ companyId: tx.companyId }, { companyId: null }],
                AND: [
                    { OR: [{ shopId: tx.shopId }, { shopId: null }] },
                    { OR: [{ validTo: null }, { validTo: { gte: dateOnly(tx.transactionDate.toISOString().slice(0, 10)) } }] },
                ],
            },
                    include: { glAccount: { select: { id: true, accountCode: true } }, offsetAccount: { select: { id: true, accountCode: true } } },
        })
        const recovered: string[] = []
        await this.prisma.$transaction(async (db) => {
            for (const snapshot of incomplete) {
                const productId = snapshot.productId ?? lines.find((line) => line.lineNumber === snapshot.lineNumber)?.productId ?? null
                const productCategory = productId ? productCategories.get(productId) ?? null : null
                const recoveryLine: FeeLine = {
                    lineNumber: snapshot.lineNumber ?? 0,
                    productId: productId ?? '',
                    productCategory,
                    quantity: new Decimal(0),
                    unitPrice: new Decimal(0),
                    lineSubtotal: new Decimal(0),
                    grossAmount: new Decimal(0),
                }
                const rule = rules
                    .filter((item) => item.code === snapshot.code && (!item.productId || item.productId === productId) && (!item.productCategory || item.productCategory === productCategory))
                    .sort((a, b) => this.ruleSpecificity(b, tx.shopId ?? undefined, recoveryLine) - this.ruleSpecificity(a, tx.shopId ?? undefined, recoveryLine))[0]
                if (!rule) {
                    throw new BadRequestException(`Fee ${snapshot.code} has no active rule for this company's transaction date. Restore the historical rule before retrying.`)
                }
                if (rule.offsetDeterminationKey === 'CUSTOMER_RECON') {
                    const receivable = await this.resolveMarketplaceFeeReceivable(tx.companyId, tx.salesSourceId, tx.shopId ?? undefined)
                    if (!receivable.account) throw new BadRequestException(receivable.error ?? `Fee ${snapshot.code} has no marketplace receivable determination.`)
                }
                const changed = await db.sdExternalPlatformTransactionFee.updateMany({
                    where: { id: snapshot.id, postingStatus: 'NOT_POSTED' },
                    data: {
                        sourceRuleId: rule.id,
                        companyId: tx.companyId,
                        configurationVersion: rule.configurationVersion,
                        // Legacy account columns remain for audit compatibility;
                        // new posting resolves all G/L accounts through FICO.
                        glAccountId: null,
                        glAccountCode: null,
                        offsetDeterminationKey: rule.offsetDeterminationKey,
                        offsetAccountId: null,
                        offsetAccountCode: null,
                        taxCodeId: rule.taxCodeId,
                        taxCalculationMethod: rule.taxCalculationMethod,
                        recognitionPolicy: rule.recognitionPolicy,
                        recognitionMode: rule.recognitionMode,
                        settlementDeductible: rule.settlementDeductible,
                    },
                })
                if (changed.count) {
                    await this.auditFee(db, {
                        feeRuleId: rule.id,
                        salesSourceId: tx.salesSourceId,
                        shopId: tx.shopId,
                        action: 'RETRY_SNAPSHOT_ACCOUNT_RECOVERY',
                        previousValues: { transactionId, snapshotId: snapshot.id, glAccountId: snapshot.glAccountId, offsetAccountId: snapshot.offsetAccountId },
                        newValues: { transactionId, snapshotId: snapshot.id, configurationVersion: rule.configurationVersion, glAccountId: rule.glAccountId, offsetAccountId: rule.offsetAccountId, taxCodeId: rule.taxCodeId },
                        performedBy,
                    })
                    recovered.push(snapshot.id)
                }
            }
        }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable })
        return { recovered: recovered.length, snapshotIds: recovered }
    }

    async bulkSaveFeeRules(
        dto: BulkExternalPlatformFeeRulesDto,
        performedBy?: string,
    ) {
        await this.assertSource(dto.salesSourceId)
        const normalizedItems = dto.items.map((item) => {
            const name = item.name.trim()
            const classificationByCode: Record<string, string> = {
                COMMISSION: 'COMMISSION',
                TRANSACTION_FEE: 'TRANSACTION_FEE',
                SERVICE_FEE: 'SERVICE_FEE',
                PAYMENT_PROCESSING_FEE: 'PAYMENT_PROCESSING_FEE',
                AFFILIATE_COMMISSION: 'AFFILIATE_COMMISSION',
                SHIPPING_FEE: 'SHIPPING_FEE',
                PROMOTIONAL_FEE: 'PROMOTIONAL_FEE',
                SUPPORT_PROGRAM_FEE: 'SUPPORT_PROGRAM_FEE',
                WITHHOLDING_TAX: 'WITHHOLDING_TAX',
                VAT_ON_PLATFORM_FEE: 'VAT_ON_PLATFORM_FEE',
                PREPAID_ADVERTISING: 'PREPAID_ADVERTISING',
            }
            const classification = item.classification ?? classificationByCode[item.code?.trim().toUpperCase() ?? ''] ?? 'OTHER'
            const feeNameKey = name.normalize('NFKD').replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_|_$/g, '')
            const generatedCode = (item.code?.trim() || (classification === 'OTHER' ? `CUSTOM_${feeNameKey}` : classification))
                .toUpperCase()
                .slice(0, 40)
            return { ...item, name, classification, code: generatedCode, taxTreatment: item.taxTreatment as string | undefined }
        })
        if (normalizedItems.some((item) => !item.code || !item.name)) {
            throw new BadRequestException('Enter a fee name so SD can generate its identifier.')
        }
        const platformShopCompanies = await this.prisma.sdExternalPlatformShop.findMany({
            where: { salesSourceId: dto.salesSourceId, isActive: true },
            select: { companyId: true },
            distinct: ['companyId'],
        })
        const inferredPlatformCompanyId = platformShopCompanies.length === 1
            ? platformShopCompanies[0].companyId
            : null
        let shopCompanyId: string | null = null
        if (dto.shopId) {
            const shop = await this.prisma.sdExternalPlatformShop.findFirst({
                where: { id: dto.shopId, salesSourceId: dto.salesSourceId },
                select: { id: true, companyId: true },
            })
            if (!shop)
                throw new BadRequestException(
                    'Shop does not belong to the selected platform.',
                )
            shopCompanyId = shop.companyId
        }
        const codes = normalizedItems.map(
            (item) =>
                `${item.code.trim().toUpperCase()}:${item.productId ?? '*'}:${item.productCategory ?? '*'}`,
        )
        if (new Set(codes).size !== codes.length)
            throw new BadRequestException(
                'Fee codes must be unique within the same product scope.',
            )
        normalizedItems.forEach((item) => this.assertFeeInput(item))

        const saved = await this.prisma.$transaction(
            async (db) => {
                const rows = []
                for (const item of normalizedItems) {
                    const companyId =
                        shopCompanyId ?? item.companyId ?? dto.companyId ?? inferredPlatformCompanyId
                    if (!companyId) {
                        throw new BadRequestException('Choose a company before assigning marketplace fee accounts.')
                    }
                    if (
                        shopCompanyId &&
                        (item.companyId ?? dto.companyId) &&
                        (item.companyId ?? dto.companyId) !== shopCompanyId
                    ) {
                        throw new BadRequestException(
                            'A shop fee rule must use the company assigned to that shop.',
                        )
                    }
                    if (
                        item.companyId &&
                        dto.companyId &&
                        item.companyId !== dto.companyId
                    ) {
                        throw new BadRequestException(
                            'Fee rule company does not match its configuration company.',
                        )
                    }
                    const validFrom = dateOnly(item.validFrom)
                    const validTo = item.validTo ? dateOnly(item.validTo) : null
                    if (validTo && validTo < validFrom)
                        throw new BadRequestException(
                            `Fee ${item.code}: end date must be on or after start date.`,
                        )
                    const where = {
                        salesSourceId: dto.salesSourceId,
                        templateId: null,
                        companyId,
                        shopId: dto.shopId ?? null,
                        productId: item.productId ?? null,
                        productCategory: item.productCategory?.trim() || null,
                        code: item.code.trim().toUpperCase(),
                    }
                    // Fee rules carry company-compatible account references;
                    // FICO validates them again at posting time. Preserve the
                    // immutable snapshots already attached to historical sales.
                    const existing =
                        await db.sdExternalPlatformFeeRule.findFirst({
                            where: { ...where, validFrom },
                            include: this.feeInclude,
                        })
                    const overlap =
                        await db.sdExternalPlatformFeeRule.findFirst({
                            where: {
                                ...where,
                                isActive: true,
                                ...(existing
                                    ? { id: { not: existing.id } }
                                    : {}),
                                validFrom: validTo
                                    ? { lte: validTo }
                                    : undefined,
                                OR: [
                                    { validTo: null },
                                    { validTo: { gte: validFrom } },
                                ],
                            },
                            select: { id: true },
                        })
                    if (overlap)
                        throw new ConflictException(
                            `Fee ${item.code} has an overlapping active effective period.`,
                        )
                    const accountAssignments = await this.assertFeeAccountAssignments(
                        db,
                        companyId,
                        {
                            classification: item.classification ?? 'OTHER',
                            taxTreatment: item.taxTreatment ?? existing?.taxTreatment,
                            glAccountId: item.glAccountId,
                            offsetDeterminationKey: item.offsetDeterminationKey ?? existing?.offsetDeterminationKey ?? 'PAYMENT_CLEARING',
                            offsetAccountId: item.offsetAccountId,
                            taxCodeId: item.taxCodeId ?? existing?.taxCodeId ?? null,
                        },
                    )
                    const data = {
                        salesSourceId: dto.salesSourceId,
                        companyId,
                        shopId: dto.shopId ?? null,
                        code: item.code.trim().toUpperCase(),
                        name: item.name.trim(),
                        classification: item.classification,
                        calculationMethod: item.calculationMethod,
                        calculationBasis: item.calculationBasis ?? existing?.calculationBasis ?? 'DISCOUNTED_AMOUNT',
                        applicationScope: item.applicationScope ?? existing?.applicationScope ?? 'PER_ITEM',
                        rate: new Decimal(item.rate ?? 0),
                        fixedAmount: new Decimal(item.fixedAmount ?? 0),
                        minimumAmount:
                            item.minimumAmount === undefined
                                ? null
                                : new Decimal(item.minimumAmount),
                        maximumAmount:
                            item.maximumAmount === undefined
                                ? null
                                : new Decimal(item.maximumAmount),
                        productId: item.productId || null,
                        productCategory: item.productCategory?.trim() || null,
                        taxTreatment: item.taxTreatment ?? existing?.taxTreatment ?? 'NONE',
                        taxRate: new Decimal(item.taxRate ?? existing?.taxRate ?? 0),
                        glAccountId: item.glAccountId,
                        glAccountCode: accountAssignments.glAccountCode,
                        offsetDeterminationKey: item.offsetDeterminationKey ?? existing?.offsetDeterminationKey ?? 'PAYMENT_CLEARING',
                        offsetAccountId: item.offsetAccountId,
                        taxCodeId: item.taxCodeId ?? existing?.taxCodeId ?? null,
                        taxCalculationMethod: item.taxCalculationMethod ?? existing?.taxCalculationMethod ?? 'TAX_EXCLUSIVE',
                        recognitionPolicy: item.recognitionPolicy ?? existing?.recognitionPolicy ?? 'AT_SETTLEMENT',
                        // New calculated deductions remain estimates. Existing
                        // policy snapshots remain available for historical rules.
                        recognitionMode: item.recognitionMode ?? existing?.recognitionMode ?? 'ESTIMATED',
                        settlementDeductible: item.settlementDeductible ?? existing?.settlementDeductible ?? true,
                        configurationVersion: existing
                            ? existing.configurationVersion + 1
                            : 1,
                        validFrom,
                        validTo,
                        isActive: item.isActive ?? true,
                        updatedBy: performedBy ?? null,
                    }
                    const row = existing
                        ? await db.sdExternalPlatformFeeRule.update({
                              where: { id: existing.id },
                              data,
                              include: this.feeInclude,
                          })
                        : await db.sdExternalPlatformFeeRule.create({
                              data: { ...data, createdBy: performedBy ?? null },
                              include: this.feeInclude,
                          })
                    await this.auditFee(db, {
                        feeRuleId: row.id,
                        salesSourceId: row.salesSourceId,
                        shopId: row.shopId,
                        action: existing
                            ? row.isActive
                                ? 'UPDATE'
                                : 'DEACTIVATE'
                            : 'CREATE',
                        previousValues: existing
                            ? this.feeAuditValues(existing)
                            : undefined,
                        newValues: this.feeAuditValues(row),
                        performedBy,
                    })
                    rows.push(row)
                }
                return rows
            },
            { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
        )
        return {
            data: saved.map((row) => this.serializeFeeRule(row)),
            count: saved.length,
        }
    }

    async deleteFeeRule(id: string, performedBy?: string) {
        const existing = await this.prisma.sdExternalPlatformFeeRule.findUnique({
            where: { id },
            include: this.feeInclude,
        })
        if (!existing)
            throw new NotFoundException('External platform fee rule not found.')
        await this.prisma.$transaction(
            async (db) => {
                await this.auditFee(db, {
                    feeRuleId: existing.id,
                    salesSourceId: existing.salesSourceId,
                    shopId: existing.shopId,
                    action: 'DELETE',
                    previousValues: this.feeAuditValues(existing),
                    performedBy,
                })
                await db.sdExternalPlatformFeeRule.delete({ where: { id } })
            },
            { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
        )
    }

    async previewFeeRules(dto: ExternalPlatformFeePreviewDto) {
        await this.assertSource(dto.salesSourceId)
        let companyId = dto.companyId
        if (dto.shopId) {
            const shop = await this.prisma.sdExternalPlatformShop.findFirst({
                where: { id: dto.shopId, salesSourceId: dto.salesSourceId, isActive: true },
                select: { companyId: true },
            })
            if (!shop) throw new BadRequestException('Select a connected shop belonging to this platform.')
            if (companyId && companyId !== shop.companyId) throw new BadRequestException('Preview company does not match the connected shop company.')
            companyId = shop.companyId
        }
        const lines: FeeLine[] = dto.lines.map((line, index) => ({
            ...line,
            lineNumber: index + 1,
            quantity: new Decimal(line.quantity),
            unitPrice: new Decimal(line.unitPrice),
            lineSubtotal: new Decimal(line.lineSubtotal),
            grossAmount: new Decimal(line.grossAmount),
        }))
        const resolved = await this.resolveFees(
            dto.salesSourceId,
            dto.shopId,
            dto.transactionDate,
            lines,
            companyId,
            dto.templateId,
        )
        const grossSales = lines.reduce((sum, line) => sum.plus(line.grossAmount), new Decimal(0))
        return {
            total: resolved.total,
            breakdown: resolved.breakdown,
            grossSales,
            expectedSettlement: grossSales.minus(resolved.total),
        }
    }

    async resolveFees(
        salesSourceId: string | undefined,
        shopId: string | undefined,
        transactionDate: string,
        lines: FeeLine[],
        companyId?: string,
        previewTemplateId?: string,
    ): Promise<ResolvedExternalPlatformFees> {
        if (!salesSourceId || !lines.length)
            return { total: new Decimal(0), breakdown: [] }
        const date = dateOnly(transactionDate)
        const productIds = [...new Set(lines.map((line) => line.productId).filter(Boolean))]
        const assignments = !previewTemplateId && companyId
            ? await this.prisma.sdExternalPlatformPricingTemplateAssignment.findMany({
                  where: {
                      companyId,
                      salesSourceId,
                      ...(shopId ? { OR: [{ shopId }, { shopId: null }] } : { shopId: null }),
                      productId: { in: productIds },
                      status: 'ACTIVE',
                      validFrom: { lte: date },
                      AND: [
                          { OR: [{ validTo: null }, { validTo: { gte: date } }] },
                           {
                               template: {
                                   is: {
                                       status: 'ACTIVE',
                                   },
                               },
                           },
                      ],
                  },
                   select: { productId: true, templateId: true, templateVersion: true, shopId: true, validFrom: true, updatedAt: true },
                  orderBy: [{ validFrom: 'desc' }, { updatedAt: 'desc' }],
              })
            : []
        const assignmentByProduct = new Map<string, { templateId: string; templateVersion: number }>()
        assignments.sort((a, b) =>
            Number(b.shopId === shopId) - Number(a.shopId === shopId) ||
            b.validFrom.getTime() - a.validFrom.getTime() ||
            b.updatedAt.getTime() - a.updatedAt.getTime(),
        )
        for (const assignment of assignments) {
            if (!assignmentByProduct.has(assignment.productId)) {
                assignmentByProduct.set(assignment.productId, {
                    templateId: assignment.templateId,
                    templateVersion: assignment.templateVersion,
                })
            }
        }
        const activeTemplateId = previewTemplateId ?? null
        let activeTemplateVersion: number | null = null
        if (previewTemplateId) {
            const template = await this.prisma.sdExternalPlatformPricingTemplate.findFirst({
                where: { id: previewTemplateId, salesSourceId, ...(companyId ? { companyId } : {}), ...(shopId ? { OR: [{ shopId }, { shopId: null }] } : {}) },
                select: { id: true, currentVersion: true },
            })
            if (!template) throw new BadRequestException('Pricing template does not match the selected company, marketplace, or shop.')
            activeTemplateVersion = template.currentVersion
        }
        const templateIds = previewTemplateId ? [previewTemplateId] : [...new Set(assignments.map((row) => row.templateId))]
        const configuredRules = await this.prisma.sdExternalPlatformFeeRule.findMany({
            where: {
                salesSourceId,
                isActive: true,
                validFrom: { lte: date },
                AND: [
                    ...(companyId ? [{ OR: [{ companyId }, { companyId: null }] }] : []),
                    { OR: [
                        { templateId: null },
                        ...(templateIds.length ? [{ templateId: { in: templateIds } }] : []),
                    ] },
                    shopId
                        ? { OR: [{ shopId }, { shopId: null }] }
                        : { shopId: null },
                    { OR: [{ validTo: null }, { validTo: { gte: date } }] },
                ],
            },
            include: {
                glAccount: { select: { id: true, accountCode: true } },
                offsetAccount: { select: { id: true, accountCode: true } },
                taxCode: {
                    select: {
                        id: true,
                        code: true,
                        taxType: true,
                        calculationMethod: true,
                        roundingMethod: true,
                        roundingLevel: true,
                        decimalPrecision: true,
                        isRecoverable: true,
                        taxRates: {
                            where: {
                                ...(companyId ? { companyId } : {}),
                                status: 'ACTIVE',
                                effectiveFrom: { lte: date },
                                OR: [{ effectiveTo: null }, { effectiveTo: { gte: date } }],
                            },
                            orderBy: { effectiveFrom: 'desc' },
                            take: 1,
                        },
                    },
                },
                template: { select: { name: true } },
            },
            orderBy: [{ validFrom: 'desc' }, { code: 'asc' }, { id: 'asc' }],
        })
        const rules = configuredRules.map((rule) =>
            rule.taxTreatment === 'INHERIT'
                ? { ...rule, taxTreatment: 'NONE', taxCodeId: null, taxCode: null }
                : rule,
        )
        const winners = new Map<string, (typeof rules)[number]>()
        for (const line of lines) {
            for (const rule of rules) {
                if (rule.templateId) {
                    const assignment = previewTemplateId
                        ? { templateId: activeTemplateId!, templateVersion: activeTemplateVersion! }
                        : assignmentByProduct.get(line.productId)
                    if (!assignment || assignment.templateId !== rule.templateId || assignment.templateVersion !== rule.templateVersion) continue
                }
                if (rule.productId && rule.productId !== line.productId)
                    continue
                if (rule.productIds.length && !rule.productIds.includes(line.productId))
                    continue
                if (
                    rule.productCategory &&
                    rule.productCategory !== line.productCategory
                )
                    continue
                const winnerKey = `${rule.code}|${line.lineNumber}`
                const current = winners.get(winnerKey)
                if (
                    !current ||
                    this.ruleSpecificity(rule, shopId, line) >
                        this.ruleSpecificity(current, shopId, line)
                )
                    winners.set(winnerKey, rule)
            }
        }
        const selectedLineNumbersByRule = new Map<string, number[]>()
        for (const [winnerKey, rule] of winners) {
            const lineNumber = Number(winnerKey.slice(winnerKey.lastIndexOf('|') + 1))
            const selectedLines = selectedLineNumbersByRule.get(rule.id) ?? []
            selectedLines.push(lineNumber)
            selectedLineNumbersByRule.set(rule.id, selectedLines)
        }
        const selected = rules.filter((rule) => selectedLineNumbersByRule.has(rule.id))
        const fixedOrderFeeGroups = new Map<string, Array<{ ruleId: string; weight: Prisma.Decimal }>>()
        const fixedOrderRules = selected.filter((rule) =>
            rule.calculationMethod === 'FIXED_AMOUNT' && rule.applicationScope !== 'PER_ITEM',
        )
        for (const rule of fixedOrderRules) {
            const key = `${rule.code}`
            const applicable = lines.filter((line) => selectedLineNumbersByRule.get(rule.id)?.includes(line.lineNumber))
            const gross = applicable.reduce((sum, line) => sum.plus(line.grossAmount), new Decimal(0))
            const group = fixedOrderFeeGroups.get(key) ?? []
            group.push({ ruleId: rule.id, weight: gross })
            fixedOrderFeeGroups.set(key, group)
        }
        const fixedOrderWeights = new Map<string, Prisma.Decimal>()
        for (const group of fixedOrderFeeGroups.values()) {
            const totalWeight = group.reduce((sum, item) => sum.plus(item.weight), new Decimal(0))
            for (const item of group) {
                fixedOrderWeights.set(
                    item.ruleId,
                    totalWeight.gt(0) ? item.weight.div(totalWeight) : new Decimal(1).div(group.length),
                )
            }
        }
        let previousFees = new Decimal(0)
        const breakdown: ResolvedExternalPlatformFees['breakdown'] = []
        for (const rule of selected) {
            const applicableLines = lines.filter(
                (line) => selectedLineNumbersByRule.get(rule.id)?.includes(line.lineNumber) &&
                    (!rule.productId || rule.productId === line.productId) &&
                    (!rule.productIds.length || rule.productIds.includes(line.productId)) &&
                    (!rule.productCategory ||
                        rule.productCategory === line.productCategory),
            )
            if (!applicableLines.length) continue
            const amount =
                rule.applicationScope === 'PER_ITEM'
                    ? applicableLines.reduce(
                          (sum, line) =>
                              sum.plus(
                                  this.calculateRuleAmount(
                                      rule,
                                      line,
                                      lines,
                                      previousFees,
                                  ),
                              ),
                          new Decimal(0),
                      )
                    : this.calculateRuleAmount(
                          rule,
                          applicableLines[0],
                          applicableLines,
                          previousFees,
                          true,
                      ).mul(fixedOrderWeights.get(rule.id) ?? new Decimal(1))
            const baseFee = this.clampAmount(
                amount,
                rule.minimumAmount,
                rule.maximumAmount,
            )
            const isWithholding = rule.classification === 'WITHHOLDING_TAX' || rule.taxTreatment === 'CREDITABLE_WITHHOLDING_TAX'
            const taxApplies = isWithholding || rule.taxTreatment === 'VAT_ON_FEE'
            const taxRate = rule.taxCode?.taxRates?.[0]
            let taxAmount = new Decimal(0)
            let appliedTaxRate = new Decimal(0)
            let total = baseFee
            if (taxApplies) {
                if (!rule.taxCode || !taxRate) {
                    throw new BadRequestException(`Fee rule ${rule.code} has no active FICO tax rate for ${dateText(date)}. Configure its company tax code and effective rate.`)
                }
                const taxableBase = isWithholding
                    ? this.feeCalculationBase(rule, applicableLines, lines)
                    : baseFee
                const calculation = this.taxCalculation.calculate({
                    taxCodeId: rule.taxCode.id,
                    taxCode: rule.taxCode.code,
                    companyId: rule.companyId ?? companyId ?? '',
                    taxType: rule.taxCode.taxType,
                    calculationMethod: rule.taxCalculationMethod ?? rule.taxCode.calculationMethod,
                    roundingMethod: rule.taxCode.roundingMethod ?? 'HALF_UP',
                    roundingLevel: rule.taxCode.roundingLevel ?? 'PER_LINE_ITEM',
                    decimalPrecision: rule.taxCode.decimalPrecision ?? 2,
                    isRecoverable: rule.taxCode.isRecoverable,
                    rate: { rate: taxRate.rate, rateUnit: taxRate.rateUnit },
                    amount: taxableBase,
                    transactionDate: dateText(date),
                    transactionType: isWithholding ? 'MARKETPLACE_WITHHOLDING' : 'MARKETPLACE_FEE',
                })
                taxAmount = new Decimal(calculation.taxAmount)
                appliedTaxRate = new Decimal(calculation.taxRate)
                total = isWithholding || rule.taxCalculationMethod === 'TAX_INCLUSIVE'
                    ? taxAmount
                    : baseFee.plus(taxAmount)
            }
            previousFees = previousFees.plus(total)
            breakdown.push({
                sourceRuleId: rule.id,
                sourceTemplateId: rule.templateId,
                sourceTemplateVersion: rule.templateVersion,
                sourceTemplateName: rule.template?.name ?? null,
                lineNumber:
                    rule.applicationScope === 'PER_ITEM' &&
                    applicableLines.length === 1
                        ? applicableLines[0].lineNumber
                        : null,
                lineNumbers: applicableLines.map((line) => line.lineNumber),
                productId: rule.productId ?? null,
                code: rule.code,
                name: rule.name,
                classification: rule.classification,
                calculationMethod: rule.calculationMethod,
                calculationBasis: rule.calculationBasis,
                applicationScope: rule.applicationScope,
                rate: rule.rate,
                fixedAmount: rule.fixedAmount,
                estimatedAmount: total,
                taxAmount,
                taxTreatment: rule.taxTreatment,
                taxRate: appliedTaxRate,
                glAccountId: rule.glAccountId,
                glAccountCode: rule.glAccountCode,
                configurationVersion: rule.configurationVersion,
                companyId: rule.companyId ?? companyId ?? null,
                calculationBase: this.feeCalculationBase(rule, applicableLines, lines),
                offsetDeterminationKey: rule.offsetDeterminationKey,
                offsetAccountId: rule.offsetAccountId,
                offsetAccountCode: rule.offsetAccount?.accountCode ?? null,
                taxCodeId: rule.taxCodeId,
                taxCalculationMethod: rule.taxCalculationMethod,
                recognitionPolicy: rule.recognitionPolicy,
                recognitionMode: rule.recognitionMode,
                settlementDeductible: rule.settlementDeductible,
            })
        }
        return { total: previousFees, breakdown }
    }

    private calculateRuleAmount(
        rule: FeeRuleCalculation,
        line: FeeLine,
        allLines: FeeLine[],
        previousFees: Prisma.Decimal,
        orderScope = false,
    ) {
        const basis =
            rule.calculationBasis === 'GROSS_SELLING_PRICE'
                ? orderScope
                    ? allLines.reduce(
                          (sum, item) => sum.plus(item.grossAmount),
                          new Decimal(0),
                      )
                    : line.grossAmount
                : rule.calculationBasis === 'DISCOUNTED_AMOUNT'
                  ? orderScope
                      ? allLines.reduce(
                            (sum, item) => sum.plus(item.lineSubtotal),
                            new Decimal(0),
                        )
                      : line.lineSubtotal
                  : rule.calculationBasis === 'QUANTITY'
                    ? orderScope
                        ? allLines.reduce(
                              (sum, item) => sum.plus(item.quantity),
                              new Decimal(0),
                          )
                        : line.quantity
                    : rule.calculationBasis === 'ORDER_SUBTOTAL'
                      ? allLines.reduce(
                            (sum, item) => sum.plus(item.lineSubtotal),
                            new Decimal(0),
                        )
                      : previousFees
        return rule.calculationMethod === 'PERCENTAGE'
            ? basis.mul(rule.rate).div(100)
            : rule.fixedAmount.mul(
                  rule.applicationScope === 'PER_ITEM' && !orderScope
                      ? line.quantity
                      : 1,
              )
    }

    private feeCalculationBase(rule: FeeRuleCalculation, applicable: FeeLine[], _all: FeeLine[]) {
        // The resolver passes all selected lines for platform/shop rules and
        // only winning lines for product overrides. Using the winning set here
        // prevents a product override from charging unrelated order lines.
        const basisLines = applicable
        if (rule.calculationBasis === 'QUANTITY') {
            return basisLines.reduce((sum, line) => sum.plus(line.quantity), new Decimal(0))
        }
        if (rule.calculationBasis === 'DISCOUNTED_AMOUNT' || rule.calculationBasis === 'ORDER_SUBTOTAL') {
            return basisLines.reduce((sum, line) => sum.plus(line.lineSubtotal), new Decimal(0))
        }
        if (rule.calculationBasis === 'PREVIOUS_FEES') return new Decimal(0)
        return basisLines.reduce((sum, line) => sum.plus(line.grossAmount), new Decimal(0))
    }

    private clampAmount(
        value: Prisma.Decimal,
        min: Prisma.Decimal | null,
        max: Prisma.Decimal | null,
    ) {
        let result = value
        if (min && result.lt(min)) result = min
        if (max && result.gt(max)) result = max
        return result
    }

    private ruleSpecificity(
        rule: FeeRuleCalculation,
        shopId: string | undefined,
        line: FeeLine,
    ) {
        return (
            (rule.companyId ? 1 : 0) +
            (shopId && rule.shopId === shopId ? 4 : 0) +
            (rule.templateId ? 12 : 0) +
            (rule.productId === line.productId || rule.productIds.includes(line.productId) ? 20 : 0) +
            (rule.productCategory === line.productCategory &&
            rule.productCategory
                ? 1
                : 0)
        )
    }

    private async assertFeeAccountAssignments(
        db: Db,
        companyId: string,
        input: {
            classification: string
            taxTreatment?: string
            glAccountId?: string | null
            offsetDeterminationKey?: string
            offsetAccountId?: string | null
            taxCodeId?: string | null
        },
    ): Promise<{ glAccountCode: string; offsetAccountCode: string }> {
        const settings = await db.ficoCompanyAccountingSettings.findFirst({
            where: { companyId, status: 'ACTIVE' },
            select: { chartOfAccountsId: true },
        })
        if (!settings?.chartOfAccountsId) {
            throw new BadRequestException(
                'Activate company accounting settings and assign a chart of accounts before configuring fee accounts.',
            )
        }
        const chartOfAccountsId = settings.chartOfAccountsId

        const assertAccount = async (
            accountId: string | null | undefined,
            purpose: 'FEE_EXPENSE' | 'FEE_OFFSET',
        ): Promise<{ accountCode: string; accountName: string; accountGroup: { code: string; name: string } } | null> => {
            if (!accountId) {
                throw new BadRequestException(
                    `${purpose === 'FEE_EXPENSE' ? 'Fee debit' : 'Fee credit'} G/L account is required.`,
                )
            }
            const account = await db.ficoGlAccount.findFirst({
                where: {
                    id: accountId,
                    chartOfAccountsId,
                    status: 'ACTIVE',
                    isPostingAccount: true,
                    allowAutomaticPosting: true,
                    companyAssignments: {
                        some: { companyId, postingEnabled: true },
                    },
                },
                select: {
                    accountCode: true,
                    accountName: true,
                    accountType: true,
                    isReconciliationAccount: true,
                    reconciliationType: true,
                    accountGroup: { select: { code: true, name: true } },
                },
            })
            if (!account) {
                throw new BadRequestException(
                    `${purpose === 'FEE_EXPENSE' ? 'Fee debit' : 'Fee offset'} account must be active, posting-enabled, automatically postable, and assigned to this company chart.`,
                )
            }
            const expectedType =
                purpose === 'FEE_EXPENSE'
                    ? input.classification === 'WITHHOLDING_TAX' || input.classification === 'VAT_ON_PLATFORM_FEE' ||
                      input.taxTreatment === 'CREDITABLE_WITHHOLDING_TAX'
                        ? ['ASSET']
                        : ['EXPENSE']
                    : input.offsetDeterminationKey === 'CUSTOMER_RECON'
                      ? ['ASSET']
                    : input.offsetDeterminationKey === 'FEES_PAYABLE'
                        ? ['LIABILITY']
                        : ['ASSET', 'LIABILITY']
            if (!expectedType.includes(account.accountType.toUpperCase())) {
                throw new BadRequestException(
                    `${purpose === 'FEE_EXPENSE' ? 'Fee debit' : 'Fee offset'} account type is not valid for the selected accounting purpose.`,
                )
            }
            if (purpose === 'FEE_EXPENSE' && account.isReconciliationAccount) {
                throw new BadRequestException('Fee debit must use an ordinary posting account, not a reconciliation account.')
            }
            const accountPurpose = `${account.accountName} ${account.accountGroup.name} ${account.accountGroup.code}`
            if (purpose === 'FEE_EXPENSE' && account.accountType.toUpperCase() === 'EXPENSE' &&
                /cost.of.goods|inventory|shrinkage|write.off/i.test(accountPurpose)) {
                throw new BadRequestException('Marketplace fee debit account cannot be a COGS or inventory account.')
            }
            if (
                purpose === 'FEE_OFFSET' &&
                input.offsetDeterminationKey === 'CUSTOMER_RECON' &&
                (!account.isReconciliationAccount || !['AR', 'CUSTOMER'].includes(account.reconciliationType ?? ''))
            ) {
                throw new BadRequestException('Marketplace receivable is resolved from the marketplace customer company account; use its customer reconciliation account.')
            }
            if (purpose === 'FEE_OFFSET' && input.offsetDeterminationKey === 'PAYMENT_CLEARING' && account.isReconciliationAccount) {
                throw new BadRequestException('Marketplace fee credit must be a clearing or payable posting account, not a reconciliation account.')
            }
            if (
                purpose === 'FEE_OFFSET' &&
                input.offsetDeterminationKey === 'FEES_PAYABLE' &&
                account.isReconciliationAccount
            ) {
                throw new BadRequestException('Fees payable must use a posting-enabled liability account that is not a supplier reconciliation account.')
            }
            if (purpose === 'FEE_OFFSET' && input.offsetDeterminationKey === 'SUPPLIER_RECON') {
                throw new BadRequestException(
                    'Supplier reconciliation is not a valid marketplace fee offset. Select marketplace receivable, clearing, or fees payable.',
                )
            }
            return account
        }

        const debitAccount = await assertAccount(input.glAccountId, 'FEE_EXPENSE')
        const creditAccount = await assertAccount(input.offsetAccountId, 'FEE_OFFSET')
        if (input.taxCodeId) {
            const taxCode = await db.ficoTaxCode.findFirst({
                where: {
                    id: input.taxCodeId,
                    status: 'ACTIVE',
                    OR: [{ companyId }, { companyId: null }],
                },
                select: {
                    id: true,
                    taxType: true,
                    inputTaxGlAccountId: true,
                    withholdingReceivableGlAccountId: true,
                },
            })
            if (!taxCode) {
                throw new BadRequestException(
                    'Fee tax code must be active and configured for the selected company.',
                )
            }
            const withholding = input.classification === 'WITHHOLDING_TAX' || input.taxTreatment === 'CREDITABLE_WITHHOLDING_TAX'
            if (withholding !== (taxCode.taxType === 'WITHHOLDING_TAX')) {
                throw new BadRequestException('Select a withholding FICO tax code for withholding deductions, or a non-withholding code for marketplace fee VAT.')
            }
            const taxAssetId = input.classification === 'WITHHOLDING_TAX' || input.taxTreatment === 'CREDITABLE_WITHHOLDING_TAX'
                ? taxCode.withholdingReceivableGlAccountId
                : taxCode.inputTaxGlAccountId
            if (!taxAssetId) {
                throw new BadRequestException(
                    `Fee tax code must determine a ${input.classification === 'WITHHOLDING_TAX' ? 'withholding receivable' : 'input tax'} asset account.`,
                )
            }
            const taxAsset = await db.ficoGlAccount.findFirst({
                where: {
                    id: taxAssetId,
                    chartOfAccountsId: settings.chartOfAccountsId,
                    status: 'ACTIVE',
                    isPostingAccount: true,
                    allowAutomaticPosting: true,
                    accountType: 'ASSET',
                    companyAssignments: { some: { companyId, postingEnabled: true } },
                },
                select: { id: true },
            })
            if (!taxAsset) throw new BadRequestException('Fee tax code asset account must be active, posting-enabled, and assigned to this company chart.')
            if ((withholding || input.classification === 'VAT_ON_PLATFORM_FEE') && input.glAccountId !== taxAssetId) {
                throw new BadRequestException('Fee debit G/L must match the asset account resolved by its FICO tax code.')
            }
        }
        return {
            glAccountCode: debitAccount!.accountCode,
            offsetAccountCode: creditAccount!.accountCode,
        }
    }

    private assertFeeInput(item: {
        calculationMethod: string
        rate?: number
        fixedAmount?: number
        minimumAmount?: number
        maximumAmount?: number
        taxTreatment?: string
        classification?: string
        taxRate?: number
    }) {
        if (
            !EXTERNAL_PLATFORM_FEE_METHODS.includes(
                item.calculationMethod as never,
            )
        )
            throw new BadRequestException('Unsupported fee calculation method.')
        if (
            item.calculationMethod === 'PERCENTAGE' &&
            (item.rate === undefined || item.rate < 0 || item.rate > 100)
        )
            throw new BadRequestException(
                'Percentage fees require a rate from 0 to 100.',
            )
        if (
            item.calculationMethod === 'FIXED_AMOUNT' &&
            (item.fixedAmount === undefined || item.fixedAmount < 0)
        )
            throw new BadRequestException(
                'Fixed fees require a non-negative amount.',
            )
        if (
            item.minimumAmount !== undefined &&
            item.maximumAmount !== undefined &&
            item.maximumAmount < item.minimumAmount
        )
            throw new BadRequestException(
                'Fee maximum cannot be lower than its minimum.',
            )
    }

    private assertPricingValue(method: string, value: number) {
        if (value < 0 || !Number.isFinite(value))
            throw new BadRequestException(
                'Pricing rule value must be non-negative.',
            )
        if (method === 'PERCENT_MARKUP' && value > 10000)
            throw new BadRequestException('Percentage markup is too high.')
        if (method === 'PERCENT_DISCOUNT' && value > 100)
            throw new BadRequestException('Percentage discount cannot exceed 100%.')
    }

    private assertDateRange(
        validFrom: Date,
        validTo: Date | null,
        label: string,
    ) {
        if (validTo && validTo < validFrom)
            throw new BadRequestException(
                `${label} effective end date must be on or after the start date.`,
            )
    }

    private async assertShop(id: string) {
        const shop = await this.prisma.sdExternalPlatformShop.findUnique({
            where: { id },
            select: { id: true, salesSourceId: true, companyId: true, isActive: true },
        })
        if (!shop)
            throw new NotFoundException('External platform shop not found.')
        if (!shop.isActive)
            throw new BadRequestException(
                'External platform shop is not active.',
            )
        return shop
    }

    private async assertProduct(id: string) {
        const product = await this.prisma.sdProduct.findUnique({
            where: { id },
            select: { id: true },
        })
        if (!product) throw new NotFoundException('Product not found.')
    }

    private async assertVariant(variantId: string | null | undefined, productId: string) {
        if (!variantId) return
        const variant = await this.prisma.sdProductVariant.findFirst({
            where: { id: variantId, productId },
            select: { id: true },
        })
        if (!variant) throw new BadRequestException('Variant does not belong to the selected product.')
    }

    private async assertShopPriceNoOverlap(
        db: Db,
        scope: { salesSourceId: string; companyId: string; shopId: string | null },
        productId: string,
        variantId: string | null,
        validFrom: Date,
        validTo: Date | null,
        excludeId?: string,
    ) {
        const overlap = await db.sdExternalPlatformShopPrice.findFirst({
            where: {
                ...scope,
                productId,
                variantId,
                isActive: true,
                ...(excludeId ? { id: { not: excludeId } } : {}),
                validFrom: validTo ? { lte: validTo } : undefined,
                OR: [{ validTo: null }, { validTo: { gte: validFrom } }],
            },
            select: { id: true },
        })
        if (overlap)
            throw new ConflictException(
                'The product already has an overlapping active price for this shop.',
            )
    }

    private async assertSource(id: string) {
        const source = await this.prisma.sdSalesSource.findUnique({
            where: { id },
            select: { id: true, isActive: true, code: true },
        })
        if (!source) throw new NotFoundException('Sales source not found.')
        if (source.code.toUpperCase() === 'POS')
            throw new BadRequestException('POS is not an external platform.')
        if (!source.isActive)
            throw new BadRequestException('Sales source is not active.')
    }

    private readonly shopInclude = {
        salesSource: { select: { id: true, code: true, name: true } },
        company: {
            select: { id: true, code: true, name: true, logoUrl: true },
        },
        defaultSettlementTreasuryAccount: {
            select: { id: true, accountCode: true, accountName: true, accountKind: true, status: true, postingBlocked: true },
        },
        marketplaceCustomer: {
            select: {
                id: true,
                customerNumber: true,
                companyName: true,
                status: true,
                ficoCustomerCompanyAccounts: {
                    select: {
                        id: true,
                        companyId: true,
                        reconciliationAccountId: true,
                        paymentTermsId: true,
                        status: true,
                    },
                },
            },
        },
    } as const

    private async assertSettlementTreasuryAccount(id: string, companyId: string) {
        const accounting = await this.prisma.ficoCompanyAccountingSettings.findFirst({
            where: { companyId, status: 'ACTIVE' },
            select: { chartOfAccountsId: true },
        })
        if (!accounting?.chartOfAccountsId) throw new BadRequestException('Configure an active company Chart of Accounts before selecting a default settlement bank.')
        const account = await this.prisma.ficoTreasuryAccount.findFirst({
            where: {
                id,
                companyId,
                accountKind: 'BANK',
                status: 'ACTIVE',
                postingBlocked: false,
                glAccount: {
                    chartOfAccountsId: accounting.chartOfAccountsId,
                    accountType: 'ASSET',
                    status: 'ACTIVE',
                    isPostingAccount: true,
                    allowAutomaticPosting: true,
                    isReconciliationAccount: false,
                    companyAssignments: { some: { companyId, postingEnabled: true } },
                },
            },
            select: { id: true },
        })
        if (!account) throw new BadRequestException('Choose an active company bank account linked to a posting-enabled asset account in the company chart.')
    }

    private readonly feeInclude = {
        salesSource: { select: { id: true, code: true, name: true } },
        shop: { select: { id: true, code: true, name: true } },
        product: {
            select: { id: true, sku: true, name: true, category: true },
        },
        glAccount: {
            select: { id: true, accountCode: true, accountName: true },
        },
        offsetAccount: {
            select: { id: true, accountCode: true, accountName: true },
        },
        taxCode: { select: { id: true, code: true, name: true, status: true } },
    } as const

    private readonly shopPriceInclude = {
        shop: {
            select: { id: true, code: true, name: true, salesSourceId: true },
        },
        product: {
            select: { id: true, sku: true, name: true, category: true },
        },
    } as const

    private serializeShop<T extends Pick<SdExternalPlatformShop, 'defaultPricingValue'>>(row: T) {
        return { ...row, defaultPricingValue: Number(row.defaultPricingValue) }
    }

    private serializeFeeRule<T extends Pick<
        SdExternalPlatformFeeRule,
        'rate' | 'fixedAmount' | 'minimumAmount' | 'maximumAmount' | 'taxRate'
    >>(row: T) {
        return {
            ...row,
            rate: Number(row.rate),
            fixedAmount: Number(row.fixedAmount),
            minimumAmount:
                row.minimumAmount == null ? null : Number(row.minimumAmount),
            maximumAmount:
                row.maximumAmount == null ? null : Number(row.maximumAmount),
            taxRate: Number(row.taxRate),
        }
    }

    private serializeShopPrice<T extends Pick<SdExternalPlatformShopPrice, 'price' | 'validFrom' | 'validTo'>>(row: T) {
        return {
            ...row,
            price: Number(row.price),
            validFrom: dateText(row.validFrom),
            validTo: row.validTo ? dateText(row.validTo) : null,
        }
    }

    private shopAuditValues(row: Pick<
        SdExternalPlatformShop,
        'code' | 'name' | 'companyId' | 'marketplaceCustomerId' | 'defaultSettlementTreasuryAccountId' | 'defaultPricingMethod' | 'defaultPricingValue' | 'isActive'
    >) {
        return {
            code: row.code,
            name: row.name,
            companyId: row.companyId,
            marketplaceCustomerId: row.marketplaceCustomerId,
            defaultSettlementTreasuryAccountId: row.defaultSettlementTreasuryAccountId,
            defaultPricingMethod: row.defaultPricingMethod,
            defaultPricingValue: String(row.defaultPricingValue),
            isActive: row.isActive,
        }
    }

    private feeAuditValues(row: Pick<
        SdExternalPlatformFeeRule,
        | 'code'
        | 'name'
        | 'companyId'
        | 'shopId'
        | 'productId'
        | 'productIds'
        | 'classification'
        | 'calculationMethod'
        | 'calculationBasis'
        | 'applicationScope'
        | 'rate'
        | 'fixedAmount'
        | 'taxTreatment'
        | 'taxRate'
        | 'glAccountId'
        | 'offsetDeterminationKey'
        | 'offsetAccountId'
        | 'taxCodeId'
        | 'taxCalculationMethod'
        | 'recognitionPolicy'
        | 'recognitionMode'
        | 'settlementDeductible'
        | 'configurationVersion'
        | 'validFrom'
        | 'validTo'
        | 'isActive'
    >) {
        return {
            code: row.code,
            name: row.name,
            companyId: row.companyId,
            shopId: row.shopId,
            productId: row.productId,
            productIds: row.productIds,
            classification: row.classification,
            calculationMethod: row.calculationMethod,
            calculationBasis: row.calculationBasis,
            applicationScope: row.applicationScope,
            rate: String(row.rate),
            fixedAmount: String(row.fixedAmount),
            taxTreatment: row.taxTreatment,
            taxRate: String(row.taxRate),
            glAccountId: row.glAccountId,
            offsetDeterminationKey: row.offsetDeterminationKey,
            offsetAccountId: row.offsetAccountId,
            taxCodeId: row.taxCodeId,
            taxCalculationMethod: row.taxCalculationMethod,
            recognitionPolicy: row.recognitionPolicy,
            recognitionMode: row.recognitionMode,
            settlementDeductible: row.settlementDeductible,
            configurationVersion: row.configurationVersion,
            validFrom: row.validFrom,
            validTo: row.validTo,
            isActive: row.isActive,
        }
    }

    private async auditShop(
        db: Db,
        input: {
            shopId: string
            salesSourceId: string
            action: string
            previousValues?: unknown
            newValues?: unknown
            performedBy?: string
        },
    ) {
        await db.sdExternalPlatformShopAuditLog.create({
            data: {
                id: randomUUID(),
                shopId: input.shopId,
                salesSourceId: input.salesSourceId,
                action: input.action,
                previousValues: input.previousValues as
                    | Prisma.InputJsonValue
                    | undefined,
                newValues: input.newValues as Prisma.InputJsonValue | undefined,
                performedBy: input.performedBy ?? null,
            },
        })
    }

    private async auditFee(
        db: Db,
        input: {
            feeRuleId: string
            salesSourceId: string
            shopId: string | null
            action: string
            previousValues?: unknown
            newValues?: unknown
            performedBy?: string
        },
    ) {
        await db.sdExternalPlatformFeeAuditLog.create({
            data: {
                id: randomUUID(),
                feeRuleId: input.feeRuleId,
                salesSourceId: input.salesSourceId,
                shopId: input.shopId,
                action: input.action,
                previousValues: input.previousValues as
                    | Prisma.InputJsonValue
                    | undefined,
                newValues: input.newValues as Prisma.InputJsonValue | undefined,
                performedBy: input.performedBy ?? null,
            },
        })
    }

    private async auditShopPrice(
        db: Db,
        row: Pick<SdExternalPlatformShopPrice, 'id' | 'shopId' | 'productId' | 'price' | 'pricingMethod' | 'validFrom' | 'validTo' | 'isActive'>,
        action: string,
        previous: Pick<SdExternalPlatformShopPrice, 'id' | 'shopId' | 'productId' | 'price' | 'pricingMethod' | 'validFrom' | 'validTo' | 'isActive'> | undefined,
        performedBy?: string,
    ) {
        await db.sdExternalPlatformShopPriceAuditLog.create({
            data: {
                id: randomUUID(),
                priceId: row.id,
                shopId: row.shopId,
                productId: row.productId,
                action,
                previousValues: previous
                    ? (this.shopPriceAuditValues(
                          previous,
                      ) as Prisma.InputJsonValue)
                    : undefined,
                newValues: this.shopPriceAuditValues(
                    row,
                ) as Prisma.InputJsonValue,
                performedBy: performedBy ?? null,
            },
        })
    }

    private shopPriceAuditValues(row: Pick<SdExternalPlatformShopPrice, 'shopId' | 'productId' | 'price' | 'pricingMethod' | 'validFrom' | 'validTo' | 'isActive'>) {
        return {
            shopId: row.shopId,
            productId: row.productId,
            price: String(row.price),
            pricingMethod: row.pricingMethod,
            validFrom: row.validFrom,
            validTo: row.validTo,
            isActive: row.isActive,
        }
    }
}
