import { BadRequestException, Injectable } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { PrismaService } from '../prisma/prisma.service'
import { EXTERNAL_PLATFORM_PRICING_METHODS } from './external-platform-configuration.constants'

const Decimal = Prisma.Decimal

/**
 * Resolves external selling prices without a platform-level price list.
 * Company/platform prices are defaults, connected-shop prices override them,
 * and the catalog SRP remains the final fallback.
 */
@Injectable()
export class ExternalPlatformPricingService {
    constructor(private readonly prisma: PrismaService) {}

    static calculatePrice(
        base: Prisma.Decimal,
        method: string,
        value: Prisma.Decimal | number,
    ) {
        if (!(EXTERNAL_PLATFORM_PRICING_METHODS as readonly string[]).includes(method)) {
            throw new BadRequestException(`Unsupported external platform pricing method: ${method}`)
        }
        const amount = new Decimal(value)
        switch (method) {
            case 'FIXED':
            case 'MANUAL':
                return amount
            case 'PERCENT_MARKUP':
                return base.plus(base.mul(amount).div(100))
            case 'FIXED_MARKUP':
                return base.plus(amount)
            case 'PERCENT_DISCOUNT':
                return Decimal.max(base.minus(base.mul(amount).div(100)), new Decimal(0))
            case 'FIXED_DISCOUNT':
                return Decimal.max(base.minus(amount), new Decimal(0))
            default:
                return base
        }
    }

    static lineKey(productId: string, variantId?: string | null) {
        return `${productId}:${variantId ?? ''}`
    }

    async resolveForLines(
        salesSourceId: string | undefined,
        shopId: string | undefined,
        companyId: string | undefined,
        transactionDate: string,
        lines: Array<{
            productId: string
            variantId?: string | null
            originalSrp: Prisma.Decimal | number
        }>,
    ) {
        const result = new Map<
            string,
            {
                price: Prisma.Decimal
                configured: Prisma.Decimal | null
                source: string
                ruleId: string | null
                templateId: string | null
                templateVersion: number | null
                templateName: string | null
            }
        >()
        if (!salesSourceId || !lines.length) return result

        const date = new Date(`${transactionDate.slice(0, 10)}T00:00:00.000Z`)
        if (Number.isNaN(date.getTime())) {
            throw new BadRequestException(
                `Invalid calendar date: ${transactionDate}`,
            )
        }
        const productIds = [...new Set(lines.map((line) => line.productId))]
        const variantIds = [...new Set(lines.flatMap((line) => line.variantId ? [line.variantId] : []))]
        const [shop, shopPrices, assignments] = await Promise.all([
            shopId
                ? this.prisma.sdExternalPlatformShop.findUnique({
                      where: { id: shopId },
                      select: {
                          salesSourceId: true,
                          companyId: true,
                          isActive: true,
                          defaultPricingMethod: true,
                          defaultPricingValue: true,
                      },
                  })
                : Promise.resolve(null),
            companyId
                ? this.prisma.sdExternalPlatformShopPrice.findMany({
                      where: {
                          salesSourceId,
                          companyId,
                          OR: [{ shopId: null }, ...(shopId ? [{ shopId }] : [])],
                          productId: { in: productIds },
                          isActive: true,
                          validFrom: { lte: date },
                          AND: [
                              { OR: [
                                  { variantId: null },
                                  ...(variantIds.length ? [{ variantId: { in: variantIds } }] : []),
                              ] },
                              { OR: [{ validTo: null }, { validTo: { gte: date } }] },
                          ],
                      },
                      orderBy: { validFrom: 'desc' },
                      select: {
                          shopId: true,
                          productId: true,
                          variantId: true,
                          id: true,
                          price: true,
                          pricingMethod: true,
                      },
                  })
                : Promise.resolve([]),
            companyId
                ? this.prisma.sdExternalPlatformPricingTemplateAssignment.findMany({
                      where: {
                          companyId,
                          salesSourceId,
                          ...(shopId ? { OR: [{ shopId }, { shopId: null }] } : { shopId: null }),
                          productId: { in: productIds },
                          status: 'ACTIVE',
                          validFrom: { lte: date },
                          AND: [
                              { OR: [{ validTo: null }, { validTo: { gte: date } }] },
                              { template: { status: 'ACTIVE' } },
                          ],
                      },
                      include: { template: { select: { id: true, name: true } } },
                      orderBy: [{ validFrom: 'desc' }, { updatedAt: 'desc' }],
                  })
                : Promise.resolve([]),
        ])

        if (shop && shop.salesSourceId !== salesSourceId) {
            throw new BadRequestException(
                'The selected shop does not belong to the selected external platform.',
            )
        }
        if (shop && !shop.isActive) {
            throw new BadRequestException('The selected connected shop is inactive.')
        }
        if (shop && companyId && shop.companyId !== companyId) {
            throw new BadRequestException('The selected shop does not belong to the selected company.')
        }
        assignments.sort((a, b) =>
            Number(b.shopId === shopId) - Number(a.shopId === shopId) ||
            b.validFrom.getTime() - a.validFrom.getTime() ||
            b.updatedAt.getTime() - a.updatedAt.getTime(),
        )

        for (const line of lines) {
            const base = new Decimal(line.originalSrp)
            const effective = shopPrices.filter((row) => row.productId === line.productId &&
                (row.variantId === line.variantId || row.variantId === null))
            effective.sort((a, b) =>
                Number(b.shopId === shopId) - Number(a.shopId === shopId) ||
                Number(Boolean(b.variantId)) - Number(Boolean(a.variantId)),
            )
            const override = effective[0]
            if (override) {
                const price = ExternalPlatformPricingService.calculatePrice(
                    base,
                    override.pricingMethod,
                    override.price,
                )
                result.set(ExternalPlatformPricingService.lineKey(line.productId, line.variantId), {
                    price,
                    configured: price,
                    source: override.shopId ? 'SHOP_PRICE' : 'COMPANY_PRICE',
                    ruleId: override.id,
                    templateId: null,
                    templateVersion: null,
                    templateName: null,
                })
                continue
            }

            const assignment = assignments.find((row) => row.productId === line.productId)
            if (assignment) {
                const price = ExternalPlatformPricingService.calculatePrice(base, assignment.pricingMethod, assignment.pricingValue)
                result.set(ExternalPlatformPricingService.lineKey(line.productId, line.variantId), {
                    price,
                    configured: price,
                    source: 'PRICING_TEMPLATE',
                    ruleId: null,
                    templateId: assignment.templateId,
                    templateVersion: assignment.templateVersion,
                    templateName: assignment.template.name,
                })
                continue
            }

            const usesShopDefault =
                shop?.defaultPricingMethod &&
                shop.defaultPricingMethod !== 'STANDARD_SRP'
            if (usesShopDefault) {
                const price = ExternalPlatformPricingService.calculatePrice(
                    base,
                    shop.defaultPricingMethod,
                    shop.defaultPricingValue,
                )
                result.set(ExternalPlatformPricingService.lineKey(line.productId, line.variantId), {
                    price,
                    configured: price,
                    source: 'SHOP_DEFAULT',
                    ruleId: null,
                    templateId: null,
                    templateVersion: null,
                    templateName: null,
                })
                continue
            }

            result.set(ExternalPlatformPricingService.lineKey(line.productId, line.variantId), {
                price: base,
                configured: null,
                source: 'DEFAULT_SRP',
                ruleId: null,
                templateId: null,
                templateVersion: null,
                templateName: null,
            })
        }
        return result
    }

}
