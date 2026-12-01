import { redirect } from 'next/navigation'

/** Tier/promo pricing UI moved to Discount Management. Base prices remain in Product Catalog. */
export default function PricingConditionsRedirectPage() {
    redirect('/modules/sd/discounts')
}