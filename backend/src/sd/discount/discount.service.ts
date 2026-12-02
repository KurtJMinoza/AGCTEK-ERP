import {
    BadRequestException,
    Injectable,
    NotFoundException,
} from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { Decimal } from '@prisma/client/runtime/library'
import { PrismaService } from '../../prisma/prisma.service'
import { normalizeCategoryCode } from './discount-engine'
import { DiscountResolutionService } from './discount-resolution.service'
import type {
    AssignCategoriesDto,
    AssignProductsDto,
    CreateDiscountTemplateDto,
    DiscountListQueryDto,
    ExcludeProductsFromCategoryDto,
    PreviewDiscountDto,
    ResolveDiscountDto,
    SetDiscountStatusDto,
    UpdateDiscountTemplateDto,
} from './dto/discount.dto'

type Actor = { id?: string; name?: string | null }

/**
 * The minimal product shape used to apply the same category ownership rule as
 * the resolver: an active MM material category wins; the commercial product
 * category is only the fallback for non-stock / unmapped products.
 */
type ProductAssignmentTarget = {
    id: string
    sku: string
    name: string
    category: string | null
    materialAssignments: Array<{
        material: { materialCategory: { name: string } | null } | null
    }>
    variants: Array<{
        material: { materialCategory: { name: string } | null } | null
    }>
}

@Injectable()
export class DiscountService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly resolution: DiscountResolutionService,
    ) {}

    async listTemplates(query: DiscountListQueryDto) {
        const page = query.page ?? 1
        const pageSize = query.pageSize ?? 25
        const where = {
            companyId: query.companyId,
            ...(query.status ? { status: query.status } : {}),
            ...(query.search?.trim()
                ? {
                      OR: [
                          {
                              code: {
                                  contains: query.search.trim(),
                                  mode: 'insensitive' as const,
                              },
                          },
                          {
                              name: {
                                  contains: query.search.trim(),
                                  mode: 'insensitive' as const,
                              },
                          },
                      ],
                  }
                : {}),
        }
        const [data, total] = await Promise.all([
            this.prisma.sdDiscountTemplate.findMany({
                where,
                include: {
                    branches: {
                        include: {
                            branch: { select: { id: true, code: true, name: true } },
                        },
                    },
                    categoryAssignments: {
                        select: { categoryCode: true },
                    },
                    _count: {
                        select: {
                            productAssignments: true,
                            categoryAssignments: true,
                        },
                    },
                },
                orderBy: [{ updatedAt: 'desc' }, { code: 'asc' }],
                skip: (page - 1) * pageSize,
                take: pageSize,
            }),
            this.prisma.sdDiscountTemplate.count({ where }),
        ])
        return { data, total, page, pageSize }
    }

    async getTemplate(id: string) {
        const template = await this.prisma.sdDiscountTemplate.findUnique({
            where: { id },
            include: {
                branches: {
                    include: {
                        branch: { select: { id: true, code: true, name: true } },
                    },
                },
                productAssignments: {
                    include: {
                        product: {
                            select: {
                                id: true,
                                sku: true,
                                name: true,
                                price: true,
                                category: true,
                            },
                        },
                    },
                },
                categoryAssignments: {
                    include: {
                        exclusions: {
                            include: {
                                product: {
                                    select: { id: true, sku: true, name: true },
                                },
                            },
                        },
                    },
                },
            },
        })
        if (!template) throw new NotFoundException('Discount template not found.')
        return template
    }

    async createTemplate(dto: CreateDiscountTemplateDto, user: Actor) {
        this.assertValue(dto.discountType, dto.value)
        await this.assertCompany(dto.companyId)
        if (dto.branchIds?.length) {
            await this.assertBranches(dto.companyId, dto.branchIds)
        }
        const code = await this.nextCode()
        const template = await this.prisma.$transaction(async (tx) => {
            const created = await tx.sdDiscountTemplate.create({
                data: {
                    code,
                    name: dto.name.trim(),
                    description: dto.description?.trim() ?? '',
                    discountType: dto.discountType,
                    value: new Decimal(dto.value),
                    companyId: dto.companyId,
                    status: dto.status ?? 'ACTIVE',
                    validFrom: dto.validFrom ? new Date(dto.validFrom) : null,
                    validTo: dto.validTo ? new Date(dto.validTo) : null,
                    createdBy: user.id ?? null,
                    updatedBy: user.id ?? null,
                    branches: dto.branchIds?.length
                        ? {
                              create: dto.branchIds.map((branchId) => ({
                                  branchId,
                              })),
                          }
                        : undefined,
                },
            })
            await this.writeAudit(tx, {
                companyId: dto.companyId,
                templateId: created.id,
                action: 'TEMPLATE_CREATE',
                entityType: 'SdDiscountTemplate',
                entityId: created.id,
                previousValues: null,
                newValues: created,
                performedBy: user.id ?? null,
            })
            return created
        })
        return this.getTemplate(template.id)
    }

    async updateTemplate(
        id: string,
        dto: UpdateDiscountTemplateDto,
        user: Actor,
    ) {
        const existing = await this.prisma.sdDiscountTemplate.findUnique({
            where: { id },
            include: { branches: true },
        })
        if (!existing) throw new NotFoundException('Discount template not found.')
        if (existing.status === 'ARCHIVED') {
            throw new BadRequestException('Archived templates cannot be edited.')
        }
        const discountType = dto.discountType ?? (existing.discountType as
            | 'PERCENT'
            | 'FIXED_AMOUNT')
        const value = dto.value ?? Number(existing.value)
        this.assertValue(discountType, value)
        if (dto.branchIds) {
            await this.assertBranches(existing.companyId, dto.branchIds)
        }

        await this.prisma.$transaction(async (tx) => {
            if (dto.branchIds) {
                await tx.sdDiscountTemplateBranch.deleteMany({
                    where: { templateId: id },
                })
                if (dto.branchIds.length) {
                    await tx.sdDiscountTemplateBranch.createMany({
                        data: dto.branchIds.map((branchId) => ({
                            templateId: id,
                            branchId,
                        })),
                    })
                }
            }
            const updated = await tx.sdDiscountTemplate.update({
                where: { id },
                data: {
                    ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
                    ...(dto.description !== undefined
                        ? { description: dto.description.trim() }
                        : {}),
                    ...(dto.discountType !== undefined
                        ? { discountType: dto.discountType }
                        : {}),
                    ...(dto.value !== undefined
                        ? { value: new Decimal(dto.value) }
                        : {}),
                    ...(dto.validFrom !== undefined
                        ? {
                              validFrom: dto.validFrom
                                  ? new Date(dto.validFrom)
                                  : null,
                          }
                        : {}),
                    ...(dto.validTo !== undefined
                        ? {
                              validTo: dto.validTo
                                  ? new Date(dto.validTo)
                                  : null,
                          }
                        : {}),
                    updatedBy: user.id ?? null,
                },
            })
            await this.writeAudit(tx, {
                companyId: existing.companyId,
                templateId: id,
                action: 'TEMPLATE_UPDATE',
                entityType: 'SdDiscountTemplate',
                entityId: id,
                previousValues: existing,
                newValues: updated,
                performedBy: user.id ?? null,
            })
        })
        return this.getTemplate(id)
    }

    async setStatus(id: string, dto: SetDiscountStatusDto, user: Actor) {
        const existing = await this.prisma.sdDiscountTemplate.findUnique({
            where: { id },
        })
        if (!existing) throw new NotFoundException('Discount template not found.')
        const updated = await this.prisma.$transaction(async (tx) => {
            const row = await tx.sdDiscountTemplate.update({
                where: { id },
                data: { status: dto.status, updatedBy: user.id ?? null },
            })
            await this.writeAudit(tx, {
                companyId: existing.companyId,
                templateId: id,
                action: 'TEMPLATE_STATUS',
                entityType: 'SdDiscountTemplate',
                entityId: id,
                previousValues: { status: existing.status },
                newValues: { status: dto.status },
                performedBy: user.id ?? null,
            })
            return row
        })
        return updated
    }

    async assignProducts(
        templateId: string,
        dto: AssignProductsDto,
        user: Actor,
    ) {
        const template = await this.requireTemplate(templateId, dto.companyId)
        const productIds = [...new Set(dto.productIds)]
        const products = await this.prisma.sdProduct.findMany({
            where: { id: { in: productIds }, isActive: true },
            select: {
                id: true,
                sku: true,
                name: true,
                category: true,
                // This mirrors DiscountResolutionService exactly. A category
                // assignment must be checked against the category which will
                // actually drive POS / sales-order pricing, not a stale SD
                // display fallback.
                materialAssignments: {
                    where: {
                        status: 'ACTIVE',
                        companyId: dto.companyId,
                    },
                    orderBy: { effectiveFrom: 'desc' },
                    take: 1,
                    select: {
                        material: {
                            select: {
                                materialCategory: { select: { name: true } },
                            },
                        },
                    },
                },
                variants: {
                    where: {
                        isActive: true,
                        OR: [
                            { companyId: dto.companyId },
                            { material: { companyId: dto.companyId } },
                        ],
                    },
                    orderBy: { sortOrder: 'asc' },
                    take: 1,
                    select: {
                        material: {
                            select: {
                                materialCategory: { select: { name: true } },
                            },
                        },
                    },
                },
            },
        })
        if (products.length !== productIds.length) {
            throw new BadRequestException('One or more products were not found.')
        }

        const categoryAssignments =
            await this.prisma.sdDiscountCategoryAssignment.findMany({
                where: { templateId, companyId: dto.companyId },
                select: {
                    categoryCode: true,
                    exclusions: {
                        where: { productId: { in: productIds } },
                        select: { productId: true },
                    },
                },
            })
        const redundant = (products as ProductAssignmentTarget[])
            .map((product) => {
                const categoryCode = this.productCategoryCode(product)
                const categoryAssignment = categoryAssignments.find(
                    (assignment) =>
                        assignment.categoryCode === categoryCode &&
                        !assignment.exclusions.some(
                            (exclusion) => exclusion.productId === product.id,
                        ),
                )
                return categoryAssignment
                    ? { product, categoryCode: categoryAssignment.categoryCode }
                    : null
            })
            .filter(
                (
                    value,
                ): value is {
                    product: ProductAssignmentTarget
                    categoryCode: string
                } => value !== null,
            )

        if (redundant.length) {
            const productsLabel = redundant
                .map(
                    ({ product, categoryCode }) =>
                        `${product.sku} (${categoryCode})`,
                )
                .join(', ')
            throw new BadRequestException(
                `${productsLabel} already inherit${
                    redundant.length === 1 ? 's' : ''
                } ${template.code} through ${
                    redundant.length === 1 ? 'its category rule' : 'category rules'
                }. New products in those categories are included automatically; use a different template only when a product-level override is intended.`,
            )
        }

        await this.prisma.$transaction(async (tx) => {
            for (const productId of productIds) {
                await tx.sdDiscountProductAssignment.upsert({
                    where: {
                        templateId_productId: { templateId, productId },
                    },
                    create: {
                        templateId,
                        productId,
                        createdBy: user.id ?? null,
                    },
                    update: {},
                })
            }
            await this.writeAudit(tx, {
                companyId: template.companyId,
                templateId,
                action: 'PRODUCT_ASSIGN',
                entityType: 'SdDiscountProductAssignment',
                entityId: templateId,
                previousValues: null,
                newValues: { productIds },
                performedBy: user.id ?? null,
            })
        })
        return this.getTemplate(templateId)
    }

    async unassignProduct(
        templateId: string,
        productId: string,
        companyId: string,
        user: Actor,
    ) {
        const template = await this.requireTemplate(templateId, companyId)
        await this.prisma.$transaction(async (tx) => {
            await tx.sdDiscountProductAssignment.deleteMany({
                where: { templateId, productId },
            })
            await this.writeAudit(tx, {
                companyId: template.companyId,
                templateId,
                action: 'PRODUCT_UNASSIGN',
                entityType: 'SdDiscountProductAssignment',
                entityId: productId,
                previousValues: { productId },
                newValues: null,
                performedBy: user.id ?? null,
            })
        })
        return this.getTemplate(templateId)
    }

    async assignCategories(
        templateId: string,
        dto: AssignCategoriesDto,
        user: Actor,
    ) {
        const template = await this.requireTemplate(templateId, dto.companyId)
        const codes = [
            ...new Set(
                dto.categoryCodes
                    .map((c) => normalizeCategoryCode(c))
                    .filter(Boolean),
            ),
        ]
        if (!codes.length) {
            throw new BadRequestException('Select at least one category.')
        }
        await this.prisma.$transaction(async (tx) => {
            for (const categoryCode of codes) {
                await tx.sdDiscountCategoryAssignment.upsert({
                    where: {
                        templateId_companyId_categoryCode: {
                            templateId,
                            companyId: dto.companyId,
                            categoryCode,
                        },
                    },
                    create: {
                        templateId,
                        companyId: dto.companyId,
                        categoryCode,
                        createdBy: user.id ?? null,
                    },
                    update: {},
                })
            }
            await this.writeAudit(tx, {
                companyId: template.companyId,
                templateId,
                action: 'CATEGORY_ASSIGN',
                entityType: 'SdDiscountCategoryAssignment',
                entityId: templateId,
                previousValues: null,
                newValues: { categoryCodes: codes },
                performedBy: user.id ?? null,
            })
        })
        return this.getTemplate(templateId)
    }

    async unassignCategory(
        templateId: string,
        categoryCodeRaw: string,
        companyId: string,
        user: Actor,
    ) {
        const template = await this.requireTemplate(templateId, companyId)
        const categoryCode = normalizeCategoryCode(categoryCodeRaw)
        await this.prisma.$transaction(async (tx) => {
            await tx.sdDiscountCategoryAssignment.deleteMany({
                where: { templateId, companyId, categoryCode },
            })
            await this.writeAudit(tx, {
                companyId: template.companyId,
                templateId,
                action: 'CATEGORY_UNASSIGN',
                entityType: 'SdDiscountCategoryAssignment',
                entityId: categoryCode,
                previousValues: { categoryCode },
                newValues: null,
                performedBy: user.id ?? null,
            })
        })
        return this.getTemplate(templateId)
    }

    async excludeProductsFromCategory(
        assignmentId: string,
        dto: ExcludeProductsFromCategoryDto,
        user: Actor,
    ) {
        const assignment =
            await this.prisma.sdDiscountCategoryAssignment.findUnique({
                where: { id: assignmentId },
            })
        if (!assignment) {
            throw new NotFoundException('Category assignment not found.')
        }
        await this.prisma.$transaction(async (tx) => {
            for (const productId of dto.productIds) {
                await tx.sdDiscountCategoryExclusion.upsert({
                    where: {
                        assignmentId_productId: { assignmentId, productId },
                    },
                    create: {
                        assignmentId,
                        productId,
                        createdBy: user.id ?? null,
                    },
                    update: {},
                })
            }
            await this.writeAudit(tx, {
                companyId: assignment.companyId,
                templateId: assignment.templateId,
                action: 'CATEGORY_EXCLUDE',
                entityType: 'SdDiscountCategoryExclusion',
                entityId: assignmentId,
                previousValues: null,
                newValues: { productIds: dto.productIds },
                performedBy: user.id ?? null,
            })
        })
        return this.getTemplate(assignment.templateId)
    }

    async resolve(dto: ResolveDiscountDto) {
        return this.resolution.resolveForProduct({
            companyId: dto.companyId,
            branchId: dto.branchId,
            productId: dto.productId,
            listUnitPrice: dto.listUnitPrice,
            unitCost: dto.unitCost,
            belowCostApproved: dto.belowCostApproved,
            at: dto.at ? new Date(dto.at) : undefined,
        })
    }

    async preview(dto: PreviewDiscountDto) {
        const rows = []
        for (const productId of dto.productIds) {
            const resolved = await this.resolution.resolveForProduct({
                companyId: dto.companyId,
                branchId: dto.branchId,
                productId,
            })
            rows.push({ productId, ...resolved })
        }
        return rows
    }

    async listHistory(companyId: string, page = 1, pageSize = 50) {
        const [data, total] = await Promise.all([
            this.prisma.sdDiscountAuditLog.findMany({
                where: { companyId },
                include: {
                    template: { select: { id: true, code: true, name: true } },
                },
                orderBy: { createdAt: 'desc' },
                skip: (page - 1) * pageSize,
                take: pageSize,
            }),
            this.prisma.sdDiscountAuditLog.count({ where: { companyId } }),
        ])
        return { data, total, page, pageSize }
    }

    private assertValue(type: 'PERCENT' | 'FIXED_AMOUNT', value: number) {
        if (!(value > 0)) {
            throw new BadRequestException('Discount value must be greater than zero.')
        }
        if (type === 'PERCENT' && value > 100) {
            throw new BadRequestException('Percentage discounts must not exceed 100%.')
        }
    }

    private async assertCompany(companyId: string) {
        const company = await this.prisma.company.findUnique({
            where: { id: companyId },
            select: { id: true },
        })
        if (!company) throw new BadRequestException('Company not found.')
    }

    private productCategoryCode(product: ProductAssignmentTarget) {
        const material =
            product.materialAssignments[0]?.material ??
            product.variants[0]?.material ??
            null
        return normalizeCategoryCode(
            material?.materialCategory?.name ?? product.category,
        )
    }

    private async assertBranches(companyId: string, branchIds: string[]) {
        const count = await this.prisma.branch.count({
            where: {
                companyId,
                id: { in: branchIds },
                deletedAt: null,
            },
        })
        if (count !== branchIds.length) {
            throw new BadRequestException(
                'One or more branches are invalid for this company.',
            )
        }
    }

    private async requireTemplate(id: string, companyId: string) {
        const template = await this.prisma.sdDiscountTemplate.findFirst({
            where: { id, companyId },
        })
        if (!template) throw new NotFoundException('Discount template not found.')
        if (template.status === 'ARCHIVED') {
            throw new BadRequestException('Archived templates cannot be assigned.')
        }
        return template
    }

    private async nextCode() {
        const latest = await this.prisma.sdDiscountTemplate.findFirst({
            where: { code: { startsWith: 'DSC-' } },
            orderBy: { code: 'desc' },
            select: { code: true },
        })
        const seq = latest?.code?.match(/^DSC-(\d+)$/)?.[1]
        const next = (seq ? Number(seq) + 1 : 1).toString().padStart(6, '0')
        return `DSC-${next}`
    }

    private async writeAudit(
        tx: Prisma.TransactionClient,
        data: {
            companyId: string
            templateId: string | null
            action: string
            entityType: string
            entityId: string
            previousValues: unknown
            newValues: unknown
            performedBy: string | null
        },
    ) {
        await tx.sdDiscountAuditLog.create({
            data: {
                companyId: data.companyId,
                templateId: data.templateId,
                action: data.action,
                entityType: data.entityType,
                entityId: data.entityId,
                previousValues:
                    data.previousValues === undefined
                        ? undefined
                        : (data.previousValues as Prisma.InputJsonValue),
                newValues:
                    data.newValues === undefined
                        ? undefined
                        : (data.newValues as Prisma.InputJsonValue),
                performedBy: data.performedBy,
            },
        })
    }
}
