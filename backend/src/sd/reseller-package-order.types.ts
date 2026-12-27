import type { Decimal } from '@prisma/client/runtime/library'

/** Payment methods CRM verifies by hand for reseller packages and upgrades. */
export type ResellerPackagePaymentMethod = 'CASH' | 'GCASH' | 'BANK_TRANSFER' | 'OTHER'

/** Order source of a reseller package or tier upgrade sold through SD. */
export const RESELLER_PACKAGE_ORDER_SOURCE = 'RESELLER_PACKAGE'

export type ResellerPackageOrderInput = {
    /** reseller-package:<registrationId> or reseller-upgrade:<upgradeId>. */
    idempotencyKey: string
    companyId: string
    customerId: string
    productId: string
    description: string
    /** Price fixed when the reseller signed; not re-priced from the catalog. */
    unitPrice: Decimal
    shippingAmount: Decimal
    shipTo: { fullName: string; phone: string; addressLine1: string }
    payment: {
        method: ResellerPackagePaymentMethod
        reference: string | null
        paidAt: Date
    }
    createdBy: string
}

export type ResellerPackageOrderResult = {
    salesOrderId: string
    orderNumber: string
    /** The paid order exists but could not be reserved yet. */
    fulfillmentError: string | null
}
