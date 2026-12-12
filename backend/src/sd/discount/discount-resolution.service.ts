import { BadRequestException, Injectable } from '@nestjs/common'
import { Decimal } from '@prisma/client/runtime/library'
import { PrismaService } from '../../prisma/prisma.service'
import {
    type DiscountCandidate,
    type DiscountType,
    normalizeCategoryCode,
    resolveDiscountAmount,
    type ResolvedDiscount,
} from './discount-engine'

@Injectable()
export class DiscountResolutionService {
    constructor(private readonly prisma: PrismaService) {}

    async resolveForProduct(input: {
        companyId: string
        branchId?: string | null
        productId: string
        listUnitPrice?: number | Decimal | null
        unitCost?: number | Decimal | null
        belowCostApproved?: boolean
        at?: Date
    }): Promise<ResolvedDiscount & { categoryCode: string | null }> {
        const at = input.at ?? new Date()
        const product = await this.prisma.sdProduct.findUnique({
            where: { id: input.productId },
            select: {
                id: true,
                price: true,
                category: true,
                isActive: true,
                materialAssignments: {
                    where: {
                        status: 'ACTIVE',
                        companyId: input.companyId,
                    },
                    orderBy: { effectiveFrom: 'desc' },
                    take: 1,
                    select: {
                        material: {
                            select: {
                                standardCost: true,
                                materialCategory: {
                                    select: { name: true },
                                },
                            },
                        },
                    },
                },
                variants: {
                    where: {
                        isActive: true,
                        OR: [
                            { companyId: input.companyId },
                            { material: { companyId: input.companyId } },
                        ],
                    },
                    orderBy: { sortOrder: 'asc' },
                    take: 1,
                    select: {
                        material: {
                            select: {
                                standardCost: true,
                                materialCategory: {
                                    select: { name: true },
                                },
                            },
                        },
                    },
                },
            },
        })
        if (!product || !product.isActive) {
            throw new BadRequestException('Product not found or inactive.')
        }

        const listUnitPrice = new Decimal(
            input.listUnitPrice ?? product.price ?? 0,
        ).toDecimalPlaces(4)
        const material =
            product.materialAssignments[0]?.material ??
            product.variants[0]?.material ??
            null
        const unitCost = input.unitCost ?? material?.standardCost ?? null
        // Material Master owns stock-item category.  The SD column remains
        // the fallback for service/commercial-only products.
        const categoryCode = normalizeCategoryCode(
            material?.materialCategory?.name ?? product.category,
        )

        const settings =
            await this.prisma.ficoCompanyAccountingSettings.findUnique({
                where: { companyId: input.companyId },
                select: { discountBelowCostPolicy: true },
            })
        const belowCostPolicy =
            (settings?.discountBelowCostPolicy as
                | 'WARN'
                | 'REQUIRE_APPROVAL'
                | undefined) ?? 'WARN'

        const candidates = await this.loadCandidates({
            companyId: input.companyId,
            branchId: input.branchId,
            productId: product.id,
            categoryCode,
            at,
        })

        const resolved = resolveDiscountAmount({
            listUnitPrice,
            unitCost: unitCost ? new Decimal(unitCost) : null,
            candidates,
            belowCostPolicy,
            belowCostApproved: input.belowCostApproved,
        })

        if (resolved.requiresBelowCostApproval) {
            throw new BadRequestException(
                'Discounted selling price is below cost and requires approval for this company.',
            )
        }

        return {
            ...resolved,
            categoryCode: categoryCode || null,
        }
    }

    private async loadCandidates(input: {
        companyId: string
        branchId?: string | null
        productId: string
        categoryCode: string
        at: Date
    }): Promise<DiscountCandidate[]> {
        const day = new Date(
            Date.UTC(
                input.at.getUTCFullYear(),
                input.at.getUTCMonth(),
                input.at.getUTCDate(),
            ),
        )
        const categoryCode = normalizeCategoryCode(input.categoryCode)

        const templates = await this.prisma.sdDiscountTemplate.findMany({
            where: {
                companyId: input.companyId,
                status: 'ACTIVE',
                AND: [
                    { OR: [{ validFrom: null }, { validFrom: { lte: day } }] },
                    { OR: [{ validTo: null }, { validTo: { gte: day } }] },
                ],
                OR: [
                    {
                        productAssignments: {
                            some: { productId: input.productId },
                        },
                    },
                    ...(categoryCode
                        ? [
                              {
                                  categoryAssignments: {
                                      some: {
                                          companyId: input.companyId,
                                          categoryCode,
                                          exclusions: {
                                              none: {
                                                  productId: input.productId,
                                              },
                                          },
                                      },
                                  },
                              },
                          ]
                        : []),
                ],
            },
            include: {
                branches: { select: { branchId: true } },
                productAssignments: {
                    where: { productId: input.productId },
                    select: { id: true },
                },
                categoryAssignments: categoryCode
                    ? {
                          where: {
                              companyId: input.companyId,
                              categoryCode,
                              exclusions: {
                                  none: { productId: input.productId },
                              },
                          },
                          select: { id: true },
                      }
                    : false,
            },
        })

        const candidates: DiscountCandidate[] = []
        for (const template of templates) {
            if (
                template.branches.length > 0 &&
                input.branchId &&
                !template.branches.some((b) => b.branchId === input.branchId)
            ) {
                continue
            }
            if (template.branches.length > 0 && !input.branchId) {
                continue
            }
            const discountType = template.discountType as DiscountType
            if (discountType !== 'PERCENT' && discountType !== 'FIXED_AMOUNT') {
                continue
            }
            if (template.productAssignments.length) {
                candidates.push({
                    templateId: template.id,
                    code: template.code,
                    name: template.name,
                    discountType,
                    value: template.value,
                    priority: 'PRODUCT',
                })
                continue
            }
            if (
                categoryCode &&
                Array.isArray(template.categoryAssignments) &&
                template.categoryAssignments.length
            ) {
                candidates.push({
                    templateId: template.id,
                    code: template.code,
                    name: template.name,
                    discountType,
                    value: template.value,
                    priority: 'CATEGORY',
                })
            }
        }
        return candidates
    }
}
