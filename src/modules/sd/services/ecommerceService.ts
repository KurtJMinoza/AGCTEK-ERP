import {
    EcommerceOrderSchema,
    type EcommerceOrder,
    type EcommerceOrderItem,
} from '../types/ecommerce.schema'
import {
    SALES_DIVISION_IDS,
    loadPricingCatalog,
    priceLines,
    roundMoney,
    type PricedLine,
    type SalesDivisionId,
} from './pricingEngine'
import {
    createMarketplaceCheckout,
    newIdempotencyKey,
    type SalesOrderRecord,
} from './salesOrderDashboardService'

export type PricingItem = EcommerceOrderItem

/** One seller's share of the cart: its lines, discount and freight. */
export type DivisionCartPricing = {
    divisionId: SalesDivisionId
    lines: PricedLine[]
    promoCode: string | null
    subtotal: number
    discountAmount: number
    shipping: number
    grandTotal: number
}

export type CartPricing = {
    divisions: DivisionCartPricing[]
    promoCode: string | null
    subtotal: number
    discountAmount: number
    shipping: number
    grandTotal: number
}

export type EcommerceOrderResult = CartPricing & {
    checkoutId: string
    /** Business number of the single master sales order (SO-000001). */
    salesOrderId: string
    /** Authoritative payment snapshot from the Sales Order. */
    payment: SalesOrderRecord['payment']
    status: 'PENDING_DELIVERY'
    message: string
}

const sumMoney = (values: number[]) =>
    roundMoney(values.reduce((sum, value) => sum + value, 0))

/**
 * SD cart totals for Lane B (client preview).
 * Line unit prices are catalog list prices; Discount Management templates are
 * applied server-side at checkout. Hardcoded promo codes are retired.
 */
export function calculateCartPricing(
    items: ReadonlyArray<PricingItem>,
    discountCode?: string | null,
): CartPricing {
    const code = discountCode?.trim().toUpperCase() || null
    const groups = SALES_DIVISION_IDS.map((divisionId) => ({
        divisionId,
        items: items.filter((item) => item.divisionId === divisionId),
    })).filter((group) => group.items.length > 0)

    const divisions = groups.map<DivisionCartPricing>(
        ({ divisionId, items: groupItems }) => {
            const { lines, subtotal } = priceLines(groupItems, divisionId)
            const shipping = ECOMMERCE_FREIGHT_PHP
            return {
                divisionId,
                lines,
                promoCode: null,
                subtotal,
                discountAmount: 0,
                shipping,
                grandTotal: roundMoney(subtotal + shipping),
            }
        },
    )

    return {
        divisions,
        // Kept for API compatibility; no longer drives money math.
        promoCode: code,
        subtotal: sumMoney(divisions.map((d) => d.subtotal)),
        discountAmount: sumMoney(divisions.map((d) => d.discountAmount)),
        shipping: sumMoney(divisions.map((d) => d.shipping)),
        grandTotal: sumMoney(divisions.map((d) => d.grandTotal)),
    }
}

/**
 * E-commerce standard flow (Lane B): SD pricing → ONE persisted master SD
 * sales order (pending delivery) whose lines carry their division → MM splits
 * fulfillment, ATP + soft reservation. No PGI or billing here.
 */

/** Flat e-commerce delivery fee per seller (division) in Philippine pesos.
 *  Server-authoritative: the backend re-verifies this rate at checkout so the
 *  storefront can never submit its own freight. Override with env. */
export const ECOMMERCE_FREIGHT_PHP = Number(
    process.env.NEXT_PUBLIC_ECOMMERCE_FREIGHT_PHP ?? 50,
)

export async function processEcommerceOrder(
    payload: EcommerceOrder,
    sessionToken: string,
): Promise<EcommerceOrderResult> {
    const order = EcommerceOrderSchema.parse(payload)
    const divisionIds = [...new Set(order.items.map((item) => item.divisionId))]
    await Promise.all(divisionIds.map(loadPricingCatalog))
    const pricing = calculateCartPricing(order.items, order.discountCode)
    const checkoutId = order.checkoutId ?? newIdempotencyKey('web')
    const { email, ...shippingAddress } = order.shipping

    const saved = await createMarketplaceCheckout({
        checkoutId,
        customerId: order.customerId,
        customerName: shippingAddress.fullName,
        customerEmail: email,
        shippingAddress,
        cartItems: pricing.divisions.flatMap((division) =>
            division.lines.map((line) => ({
                ...line,
                divisionId: division.divisionId,
            })),
        ),
        subtotal: pricing.subtotal,
        discountAmount: pricing.discountAmount,
        promoCode: pricing.promoCode,
        shippingAmount: pricing.shipping,
        totalAmount: pricing.grandTotal,
        paymentMethod: order.paymentMethod,
        paymentProvider: order.paymentProvider,
        cardDemoSimulateFailure: order.cardDemoSimulateFailure,
    }, sessionToken)

    console.info(
        'Triggering MM 2: Availability Check (ATP) & Soft Reservation',
        {
            checkoutId,
            salesOrderId: saved.orderId,
            items: saved.lines.map(({ divisionId, sku, quantity }) => ({
                divisionId,
                sku,
                quantity,
            })),
        },
    )

    return {
        ...pricing,
        grandTotal: saved.totalAmount,
        checkoutId,
        salesOrderId: saved.orderId,
        payment: saved.payment,
        status: 'PENDING_DELIVERY',
        message: `Sales order ${saved.orderId} created — pending delivery.`,
    }
}
