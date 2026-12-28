import { BadRequestException, Injectable } from '@nestjs/common'
import { Decimal } from '@prisma/client/runtime/library'
import {
    atpPairKey,
    InventoryAvailabilityService,
} from '../mm/inventory/inventory-availability.service'
import { UomConversionsService } from '../mm/uom-conversions/uom-conversions.service'
import { PrismaService } from '../prisma/prisma.service'
import { SdIntegrationService } from '../mm/integration/sd/sd-integration.service'
import { MaterialResolutionService } from './material-resolution.service'
import { FulfillmentDeterminationService } from './fulfillment-determination.service'
import { SD_MM_ERROR, SdMmIntegrationException } from './sd-integration.errors'
import type { MarketplaceCheckoutLineDto } from './dto/sales-order.dto'

export type CommercialAvailability = {
    productId: string
    materialId: string | null
    warehouseId: string | null
    availableBaseQty: number
    state: 'IN_STOCK' | 'LOW_STOCK' | 'OUT_OF_STOCK' | 'NOT_MAPPED' | 'NON_INVENTORY'
    lowStockThreshold?: number
}

export type CompanyMaterialLedger = {
    onHandQty: number
    availableQty: number
    reservedQty: number
}

/**
 * Indicative stock for one quotation line: company-wide pickable quantity (MM on hand − reserved)
 * against the line quantity, both in the material base UOM. Never reserves and never blocks.
 * NOT_TRACKED = service product or no material linked; UNKNOWN = the read failed.
 */
export type QuotationLineStock = {
    productId: string
    quantity: number
    state: 'OK' | 'LOW' | 'NONE' | 'NOT_TRACKED' | 'UNKNOWN'
    availableBaseQty: number | null
    requiredBaseQty: number | null
}

/**
 * Live MM ledger quantities for one material at one warehouse. The values are
 * in the material base UOM; callers that present sales quantities must convert
 * them through UomConversionsService.
 */
export type WarehouseMaterialLedger = CompanyMaterialLedger & {
    warehouseId: string
}

@Injectable()
export class CommercialAvailabilityService {
    constructor(
        private materialResolution: MaterialResolutionService,
        private fulfillmentDetermination: FulfillmentDeterminationService,
        private sdIntegration: SdIntegrationService,
        private inventoryAtp: InventoryAvailabilityService,
        private uom: UomConversionsService,
        private prisma: PrismaService,
    ) {}

    /** Commercial stock (material master on hand − reserved) — catalog & storefront ATP. */
    async getCompanyMaterialLedger(
        materialId: string,
        companyId: string,
    ): Promise<CompanyMaterialLedger> {
        const totals = await this.inventoryAtp.getPickableMaterialTotals(
            companyId,
            materialId,
        )
        return {
            onHandQty: totals.onHandQty,
            availableQty: totals.availableQty,
            reservedQty: totals.reservedQty,
        }
    }

    /**
     * Company totals for MANY materials in one ledger read. The POS terminal
     * polls this for the whole cart instead of one query per cart line.
     */
    /**
     * Pickable ATP for many materials in one warehouse (bin-assigned stock only).
     */
    async assertWarehouseMaterialAvailable(input: {
        companyId: string
        warehouseId: string
        materialId: string
        quantity: number
        batchId?: string | null
    }) {
        return this.inventoryAtp.assertAvailable(
            input.companyId,
            input.warehouseId,
            input.materialId,
            input.quantity,
            { batchId: input.batchId ?? undefined },
        )
    }

    async getWarehouseMaterialLedgerBatch(
        companyId: string,
        warehouseId: string,
        materialIds: string[],
    ): Promise<Map<string, CompanyMaterialLedger>> {
        const unique = [...new Set(materialIds.filter(Boolean))]
        const result = new Map<string, CompanyMaterialLedger>()
        if (!unique.length) return result
        const availability = await this.inventoryAtp.getPickableAvailabilityBatch(
            companyId,
            unique.map((materialId) => ({ warehouseId, materialId })),
        )
        for (const materialId of unique) {
            const totals = availability.get(atpPairKey(warehouseId, materialId))
            result.set(materialId, {
                onHandQty: totals?.onHand ?? 0,
                availableQty: Math.max(0, totals?.available ?? 0),
                reservedQty: totals?.reserved ?? 0,
            })
        }
        return result
    }

    async getCompanyMaterialLedgerBatch(
        companyId: string,
        materialIds: string[],
    ): Promise<Map<string, CompanyMaterialLedger>> {
        const totals = await this.inventoryAtp.getPickableMaterialTotalsBatch(
            companyId,
            materialIds,
        )
        const result = new Map<string, CompanyMaterialLedger>()
        for (const [materialId, value] of totals) {
            result.set(materialId, {
                onHandQty: value.onHandQty,
                availableQty: value.availableQty,
                reservedQty: value.reservedQty,
            })
        }
        return result
    }

    /**
     * The same MM ATP/ledger authority as getCompanyMaterialLedger, split by
     * an already-authorized warehouse scope. This lets Product Catalog show a
     * default warehouse when configured, or an honest active-warehouse
     * aggregate, without querying material-master cache columns.
     */
    async getCompanyMaterialLedgerByWarehouses(
        materialId: string,
        companyId: string,
        warehouseIds: string[],
    ): Promise<WarehouseMaterialLedger[]> {
        const uniqueWarehouseIds = [
            ...new Set(warehouseIds.map((id) => id.trim()).filter(Boolean)),
        ]
        if (!uniqueWarehouseIds.length) return []

        const availability = await this.inventoryAtp.getPickableAvailabilityBatch(
            companyId,
            uniqueWarehouseIds.map((warehouseId) => ({
                warehouseId,
                materialId,
            })),
        )

        return uniqueWarehouseIds.map((warehouseId) => {
            const totals = availability.get(atpPairKey(warehouseId, materialId))
            return {
                warehouseId,
                onHandQty: totals?.onHand ?? 0,
                reservedQty: totals?.reserved ?? 0,
                availableQty: Math.max(0, totals?.available ?? 0),
            }
        })
    }

    /**
     * Checkout is the last commercial gate before an SO is persisted. Resolve
     * sellable stock lines to their MM material/base quantity, combine duplicate
     * material requirements, then ask MM ATP for the fulfillment warehouse.
     *
     * Used by both checkout channels: ECOMMERCE (marketplace cart) and POS
     * (counter sale). A storefront quantity is only a request — this is where
     * the live MM ATP decides whether the sale may happen.
     *
     * This is a preflight only. The SD→MM reservation remains the concurrency
     * authority and rechecks ATP before it reserves stock.
     */
    async assertCheckoutAvailability(args: {
        companyId: string
        lines: ReadonlyArray<MarketplaceCheckoutLineDto>
        channel?: string
        branchId?: string | null
    }): Promise<void> {
        const requiredByMaterialWarehouse = new Map<
            string,
            {
                companyId: string
                materialId: string
                warehouseId: string
                requiredQty: Decimal
                description: string
            }
        >()

        for (const line of args.lines) {
            // Company that owns the stock: the product's ACTIVE assignment
            // wins over the store/order default (AWIC or AGCTEK cart against an
            // M.CONPINCO-assigned product must ATP against M.CONPINCO stock).
            let resolvedCompanyId = args.companyId
            const product = await this.materialResolution.findProductByDivisionSku(
                line.divisionId,
                line.sku,
            )
            if (!product) {
                throw new BadRequestException(
                    `Product ${line.sku} is no longer available. Please refresh your cart.`,
                )
            }
            if (product.productType !== 'STOCK_ITEM') continue

            let materialId: string | null = null
            let salesUomId: string | null = null

            if (line.variantId) {
                const variant = await this.prisma.sdProductVariant.findFirst({
                    where: {
                        id: line.variantId,
                        productId: product.id,
                        isActive: true,
                    },
                    select: {
                        materialId: true,
                        companyId: true,
                        salesUomId: true,
                        materialUomId: true,
                    },
                })
                if (!variant) {
                    throw new BadRequestException(
                        `Selected variant for ${product.name} is no longer available. Please refresh your cart.`,
                    )
                }
                if (!variant.materialId) {
                    // The variant owns its material and has none linked: the
                    // parent product holds no stock, so this combination cannot
                    // be sold. Never fall back to the parent's material.
                    throw new BadRequestException(
                        `Selected option combination for ${product.name} is not available for sale.`,
                    )
                }
                materialId = variant.materialId
                // Marketplace checkout defaults to AGCTEK, while catalog stock
                // often sits on AWIC / M.CONPINCO. Use the variant's owning
                // company for ATP — never reject a sellable AWIC SKU just
                // because the storefront resolved a different default company.
                resolvedCompanyId = variant.companyId ?? args.companyId
                salesUomId = variant.salesUomId ?? variant.materialUomId
            } else if (!materialId) {
                // Legacy line without a variant: the parent product's
                // assignment resolves the stock item.
                const resolved =
                    await this.materialResolution.resolveMaterialForProduct({
                        productId: product.id,
                        companyId: args.companyId,
                        divisionId: line.divisionId,
                        channel: args.channel ?? 'ECOMMERCE',
                    })
                if (!resolved.atpRelevant) continue
                materialId = resolved.materialId
                resolvedCompanyId = resolved.companyId ?? args.companyId
                salesUomId =
                    resolved.salesUomId ??
                    resolved.materialUomId ??
                    resolved.baseUomId
            }

            const material = await this.prisma.mmMaterial.findUnique({
                where: { id: materialId },
                select: { baseUomId: true },
            })
            if (!material) {
                throw new BadRequestException(
                    `${product.name} is unavailable because its stock item is no longer configured.`,
                )
            }

            const baseQty = await this.toBaseQuantity(
                materialId,
                salesUomId ?? material.baseUomId,
                line.quantity,
            )
            const { warehouseId } =
                await this.fulfillmentDetermination.determineWarehouse({
                    companyId: resolvedCompanyId,
                    channel: args.channel ?? 'ECOMMERCE',
                    branchId: args.branchId,
                    divisionId: line.divisionId,
                    materialId,
                })
            const key = atpPairKey(warehouseId, materialId)
            const existing = requiredByMaterialWarehouse.get(key)
            if (existing) {
                existing.requiredQty = existing.requiredQty.plus(baseQty)
            } else {
                requiredByMaterialWarehouse.set(key, {
                    companyId: resolvedCompanyId,
                    materialId,
                    warehouseId,
                    requiredQty: baseQty,
                    description: product.name,
                })
            }
        }

        const requirements = [...requiredByMaterialWarehouse.values()]
        // ATP is company-scoped: batch per owning company of each requirement.
        const availabilityByPair = new Map<
            string,
            { available: number }
        >()
        for (const companyId of new Set(
            requirements.map((r) => r.companyId),
        )) {
            const pairs = requirements
                .filter((r) => r.companyId === companyId)
                .map(({ warehouseId, materialId }) => ({
                    warehouseId,
                    materialId,
                }))
            const batch =
                await this.inventoryAtp.getPickableAvailabilityBatch(
                    companyId,
                    pairs,
                )
            for (const [key, value] of batch) {
                availabilityByPair.set(key, value)
            }
        }

        for (const requirement of requirements) {
            const available =
                availabilityByPair.get(
                    atpPairKey(requirement.warehouseId, requirement.materialId),
                )?.available ?? 0
            if (requirement.requiredQty.gt(available)) {
                throw new BadRequestException(
                    `${requirement.description} is out of stock. Available: ${available}; requested: ${requirement.requiredQty.toString()}. Please update your cart.`,
                )
            }
        }
    }

    private async toBaseQuantity(
        materialId: string,
        salesUomId: string,
        quantity: number,
    ): Promise<Decimal> {
        try {
            return (await this.uom.toBaseUom(materialId, salesUomId, quantity))
                .quantity
        } catch (error) {
            // Match the SD→MM pipeline's legacy retail fallback until every
            // catalog assignment has an explicit UOM conversion.
            if (
                error instanceof Error &&
                /No UOM conversion found/i.test(error.message)
            ) {
                return new Decimal(quantity)
            }
            throw error
        }
    }

    /**
     * Ecommerce ATP uses the warehouse with the highest unrestricted available qty
     * (same sellable qty shown as Stock available in Product Catalog).
     */
    private async resolveFulfillmentWarehouse(args: {
        companyId: string
        materialId: string
        channel?: string
        branchId?: string | null
        divisionId?: string | null
    }): Promise<string> {
        const channel = args.channel ?? 'ECOMMERCE'
        if (args.branchId) {
            const resolved = await this.fulfillmentDetermination.determineWarehouse({
                companyId: args.companyId,
                channel,
                branchId: args.branchId,
                divisionId: args.divisionId,
                materialId: args.materialId,
            })
            return resolved.warehouseId
        }

        if (channel === 'ECOMMERCE') {
            const warehouses = await this.prisma.warehouse.findMany({
                where: {
                    companyId: args.companyId,
                    status: 'ACTIVE',
                    deletedAt: null,
                },
                orderBy: { code: 'asc' },
            })
            if (warehouses.length) {
                const batch =
                    await this.inventoryAtp.getPickableAvailabilityBatch(
                        args.companyId,
                        warehouses.map((w) => ({
                            warehouseId: w.id,
                            materialId: args.materialId,
                        })),
                    )
                let bestId = warehouses[0].id
                let bestAvail = -1
                for (const wh of warehouses) {
                    const avail =
                        batch.get(atpPairKey(wh.id, args.materialId))?.available ?? 0
                    if (avail > bestAvail) {
                        bestAvail = avail
                        bestId = wh.id
                    }
                }
                return bestId
            }
        }

        const resolved = await this.fulfillmentDetermination.determineWarehouse({
            companyId: args.companyId,
            channel,
            branchId: args.branchId,
            divisionId: args.divisionId,
            materialId: args.materialId,
        })
        return resolved.warehouseId
    }

    async getForProduct(args: {
        productId: string
        companyId: string
        divisionId?: string | null
        branchId?: string | null
        channel?: string
        quantity?: number
    }): Promise<CommercialAvailability> {
        /**
         * VARIABLE products: the variant owns the material (the parent holds no
         * stock). Resolve the default variant so the product-level view matches
         * the storefront, which shows the default variant until a shopper picks
         * a combination. SIMPLE products have one hidden default variant and
         * therefore travel the same path.
         */
        const variant = await this.prisma.sdProductVariant.findFirst({
            where: { productId: args.productId, isActive: true },
            orderBy: [{ isDefault: 'desc' }, { sortOrder: 'asc' }],
            select: { id: true, materialId: true, companyId: true },
        })
        if (variant) {
            if (!variant.materialId) {
                return {
                    productId: args.productId,
                    materialId: null,
                    warehouseId: null,
                    availableBaseQty: 0,
                    state: 'NOT_MAPPED',
                }
            }
            const companyId = variant.companyId ?? args.companyId
            const ledger = await this.getCompanyMaterialLedger(
                variant.materialId,
                companyId,
            )
            const available = ledger.availableQty
            let state: CommercialAvailability['state'] = 'IN_STOCK'
            if (available <= 0) state = 'OUT_OF_STOCK'
            else if (available < 10) state = 'LOW_STOCK'
            let warehouseId: string | null = null
            try {
                warehouseId = await this.resolveFulfillmentWarehouse({
                    companyId,
                    materialId: variant.materialId,
                    channel: args.channel,
                    branchId: args.branchId,
                    divisionId: args.divisionId,
                })
            } catch {
                warehouseId = null
            }
            return {
                productId: args.productId,
                materialId: variant.materialId,
                warehouseId,
                availableBaseQty: available,
                state,
                lowStockThreshold: 10,
            }
        }

        // Legacy product without any variant — the parent assignment resolves
        // the stock item.
        try {
            const resolved = await this.materialResolution.resolveMaterialForProduct({
                productId: args.productId,
                companyId: args.companyId,
                divisionId: args.divisionId,
                channel: args.channel,
            })
            if (!resolved.atpRelevant) {
                return {
                    productId: args.productId,
                    materialId: resolved.materialId,
                    warehouseId: null,
                    availableBaseQty: 0,
                    state: 'NON_INVENTORY',
                }
            }
            const ledger = await this.getCompanyMaterialLedger(
                resolved.materialId,
                resolved.companyId ?? args.companyId,
            )
            const available = ledger.availableQty
            let state: CommercialAvailability['state'] = 'IN_STOCK'
            if (available <= 0) state = 'OUT_OF_STOCK'
            else if (available < 10) state = 'LOW_STOCK'
            let warehouseId: string | null = null
            try {
                warehouseId = await this.resolveFulfillmentWarehouse({
                    companyId: resolved.companyId ?? args.companyId,
                    materialId: resolved.materialId,
                    channel: args.channel,
                    branchId: args.branchId,
                    divisionId: args.divisionId,
                })
            } catch {
                warehouseId = null
            }
            return {
                productId: args.productId,
                materialId: resolved.materialId,
                warehouseId,
                availableBaseQty: available,
                state,
                lowStockThreshold: 10,
            }
        } catch (err) {
            if (
                err instanceof SdMmIntegrationException &&
                (err.code === SD_MM_ERROR.PRODUCT_MATERIAL_MAPPING_MISSING ||
                    err.code === SD_MM_ERROR.NON_INVENTORY_PRODUCT)
            ) {
                return {
                    productId: args.productId,
                    materialId: null,
                    warehouseId: null,
                    availableBaseQty: 0,
                    state:
                        err.code === SD_MM_ERROR.NON_INVENTORY_PRODUCT
                            ? 'NON_INVENTORY'
                            : 'NOT_MAPPED',
                }
            }
            throw err
        }
    }

    /**
     * Soft stock signal for quotation lines (CRM compose / view). Stock is the checkout company's,
     * all active warehouses combined — the figure Product Catalog shows as stock available. Each
     * line is read independently; a failed read is UNKNOWN, never NONE.
     */
    async getQuotationLineStock(
        lines: ReadonlyArray<{ productId: string; quantity: number }>,
    ): Promise<QuotationLineStock[]> {
        let companyId: string | null = null
        try {
            companyId = await this.fulfillmentDetermination.defaultCompanyId()
        } catch {
            companyId = null
        }
        const out: QuotationLineStock[] = []
        for (const line of lines) {
            const base = { productId: line.productId, quantity: line.quantity }
            try {
                if (!companyId) throw new Error('No checkout company configured')
                const item = await this.quotationStockItem(line.productId, companyId)
                if (!item) {
                    out.push({ ...base, state: 'NOT_TRACKED', availableBaseQty: null, requiredBaseQty: null })
                    continue
                }
                const [ledger, required] = await Promise.all([
                    this.getCompanyMaterialLedger(item.materialId, item.companyId),
                    this.toBaseQuantity(item.materialId, item.salesUomId, line.quantity),
                ])
                const available = ledger.availableQty
                out.push({
                    ...base,
                    state: available <= 0 ? 'NONE' : required.gt(available) ? 'LOW' : 'OK',
                    availableBaseQty: available,
                    requiredBaseQty: required.toNumber(),
                })
            } catch {
                out.push({ ...base, state: 'UNKNOWN', availableBaseQty: null, requiredBaseQty: null })
            }
        }
        return out
    }

    /** Stock item behind a catalog product (default variant first, then the legacy assignment). */
    private async quotationStockItem(productId: string, companyId: string) {
        const variant = await this.prisma.sdProductVariant.findFirst({
            where: { productId, isActive: true },
            orderBy: [{ isDefault: 'desc' }, { sortOrder: 'asc' }],
            select: { materialId: true, companyId: true, salesUomId: true, materialUomId: true },
        })
        const material = async (materialId: string) =>
            (
                await this.prisma.mmMaterial.findUniqueOrThrow({
                    where: { id: materialId },
                    select: { baseUomId: true },
                })
            ).baseUomId
        if (variant) {
            if (!variant.materialId) return null
            return {
                materialId: variant.materialId,
                companyId: variant.companyId ?? companyId,
                salesUomId: variant.salesUomId ?? variant.materialUomId ?? (await material(variant.materialId)),
            }
        }
        const product = await this.prisma.sdProduct.findUnique({
            where: { id: productId },
            select: { productType: true, divisionId: true },
        })
        if (!product || product.productType !== 'STOCK_ITEM') return null
        try {
            const resolved = await this.materialResolution.resolveMaterialForProduct({
                productId,
                companyId,
                divisionId: product.divisionId,
                channel: 'ECOMMERCE',
            })
            if (!resolved.atpRelevant) return null
            return {
                materialId: resolved.materialId,
                companyId: resolved.companyId ?? companyId,
                salesUomId:
                    resolved.salesUomId ??
                    resolved.materialUomId ??
                    resolved.baseUomId ??
                    (await material(resolved.materialId)),
            }
        } catch (err) {
            if (
                err instanceof SdMmIntegrationException &&
                (err.code === SD_MM_ERROR.PRODUCT_MATERIAL_MAPPING_MISSING ||
                    err.code === SD_MM_ERROR.NON_INVENTORY_PRODUCT)
            ) {
                return null
            }
            throw err
        }
    }

    /** ATP for a material before an SD product exists (Product Catalog → Add product). */
    async getForLinkedMaterial(args: {
        materialId: string
        companyId: string
        divisionId?: string | null
        branchId?: string | null
        channel?: string
        quantity?: number
    }): Promise<Omit<CommercialAvailability, 'productId'>> {
        const ledger = await this.getCompanyMaterialLedger(
            args.materialId,
            args.companyId,
        )
        const available = ledger.availableQty
        let state: CommercialAvailability['state'] = 'IN_STOCK'
        if (available <= 0) state = 'OUT_OF_STOCK'
        else if (available < 10) state = 'LOW_STOCK'

        let warehouseId: string | null = null
        try {
            warehouseId = await this.resolveFulfillmentWarehouse({
                companyId: args.companyId,
                materialId: args.materialId,
                channel: args.channel,
                branchId: args.branchId,
                divisionId: args.divisionId,
            })
        } catch {
            warehouseId = null
        }

        return {
            materialId: args.materialId,
            warehouseId,
            availableBaseQty: available,
            state,
            lowStockThreshold: 10,
        }
    }
}
