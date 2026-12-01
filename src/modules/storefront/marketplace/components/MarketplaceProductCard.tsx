'use client'

import { BadgeCheck, Eye, Heart, ShoppingBag, Tag } from 'lucide-react'
import Button from '@/components/ui/Button'
import Card from '@/components/ui/Card'
import classNames from '@/utils/classNames'
import { productSellerLabel } from '@/modules/sd/utils/productSellerLabel'
import { productReviews } from './product/productContent'
import { productImageGallery } from '@/modules/sd/services/productCatalogService'
import type { SdProductRecord } from '@/modules/sd/services/productCatalogService'
import {
    PRIMARY_BUTTON,
    PRIMARY_BUTTON_CLASS,
    ProductImage,
    QuantityStepper,
    StarRating,
    SURFACE,
    CompanyLogo,
    divisionTheme,
    formatPrice,
} from '../marketplaceUi'
import {
    useEffect,
    useState,
    type KeyboardEvent,
    type MouseEvent,
} from 'react'

type MarketplaceProductCardProps = {
    product: SdProductRecord
    quantity: number
    favorite: boolean
    onOpen: () => void
    /** First add from the card (gated by sign-in and a confirmation). */
    onAdd: () => void
    /** "+" on a product already in the cart. */
    onIncrease: () => void
    onDecrease: () => void
    onToggleFavorite: () => void
    /** Optional promo code to check for condition discount. */
    promoCode?: string
    /** Optional customer type to determine which conditions apply. */
    customerType?: 'RETAIL' | 'B2B' | 'ALL'
}

/** Calculate discount percent from original price and current price. */
export const discountPercent = (product: SdProductRecord) =>
    product.originalPrice !== null && product.originalPrice > product.price
        ? Math.round((1 - product.price / product.originalPrice) * 100)
        : null

const stopCardClick = {
    onClick: (event: MouseEvent) => event.stopPropagation(),
    onKeyDown: (event: KeyboardEvent) => event.stopPropagation(),
}

const usePricingResolve = ({
    product,
    promoCode,
    customerType,
}: {
    product: SdProductRecord
    promoCode?: string
    customerType?: 'RETAIL' | 'B2B' | 'ALL'
}) => {
    const [resolved, setResolved] = useState<{
        baseUnitPrice: number
        unitPrice: number
        discountPerUnit: number
        hasActiveCondition: boolean
        appliedConditionId: string | null
        appliedConditionCode: string | null
        appliedValueType: 'PERCENT_OFF' | 'FIXED_PRICE' | null
        appliedValue: number | null
    } | null>(null)

    const [loading, setLoading] = useState(true)

    useEffect(() => {
        let cancelled = false

        const resolve = async () => {
            if (!product.sku) {
                setResolved(null)
                setLoading(false)
                return
            }

            setLoading(true)
            try {
                const response = await fetch(
                    '/api/v1/sd/pricing-conditions/resolve',
                    {
                        method: 'POST',
                        headers: {
                            'Content-Type': 'application/json',
                        },
                        body: JSON.stringify({
                            productId: product.id,
                            sku: product.sku,
                            quantity: 1,
                            customerType: customerType ?? 'RETAIL',
                            promoCode,
                        }),
                    }
                )

                if (!response.ok) {
                    throw new Error('Failed to resolve pricing')
                }
                const data = await response.json()
                if (!cancelled) {
                    setResolved(data)
                    setLoading(false)
                }
            } catch {
                if (!cancelled) {
                    setResolved(null)
                    setLoading(false)
                }
            }
        }

        resolve()

        return () => {
            cancelled = true
        }
    }, [product.id, product.sku, promoCode, customerType])

    return { resolved, loading }
}

const MarketplaceProductCard = ({
    product,
    quantity,
    favorite,
    onOpen,
    onAdd,
    onIncrease,
    onDecrease,
    onToggleFavorite,
    promoCode,
    customerType,
}: MarketplaceProductCardProps) => {
    const { resolved, loading } = usePricingResolve({
        product,
        promoCode,
        customerType,
    })
    const discount = discountPercent(product)
    const reviews = productReviews(product)
    const averageRating = reviews.length
        ? reviews.reduce((sum, review) => sum + review.rating, 0) / reviews.length
        : null
    // Hover swap only exists when the product has multiple photos.
    const gallery = productImageGallery(product)
    const hoverImage = gallery.length > 1 ? gallery[1] : null
    const IMAGE_SIZES =
        '(max-width: 640px) 90vw, (max-width: 1024px) 45vw, 380px'

    // Determine the charge price: resolved if conditions apply, otherwise catalog price
    const chargePrice = resolved?.unitPrice ?? product.price
    const basePrice = resolved?.baseUnitPrice ?? product.price
    const hasActiveCondition = resolved?.hasActiveCondition ?? false
    const appliedConditionCode = resolved?.appliedConditionCode

    const compareAt = hasActiveCondition ? basePrice : product.originalPrice
    const onSale = Boolean(compareAt && compareAt > chargePrice)
    const savings = onSale && compareAt ? compareAt - chargePrice : 0
    const seller = productSellerLabel(product)
    const theme = divisionTheme(product.divisionId)

    return (
        <Card
            clickable
            role="button"
            tabIndex={0}
            aria-label={`View ${product.name}`}
            bodyClass="flex h-full flex-col gap-4 p-4 sm:p-5"
            className={classNames(
                'group/card h-full rounded-2xl border border-gray-100 transition-all duration-300 hover:-translate-y-1 hover:border-shop-200 hover:shadow-xl',
                SURFACE,
            )}
            onClick={onOpen}
            onKeyDown={(event) => {
                if (
                    event.target === event.currentTarget &&
                    (event.key === 'Enter' || event.key === ' ')
                ) {
                    event.preventDefault()
                    onOpen()
                }
            }}
        >
            {/* ── Media stage ─────────────────────────────────────────────── */}
            <div className="group/media relative overflow-hidden rounded-xl bg-gradient-to-br from-gray-50 via-white to-shop-50/40 p-4 ring-1 ring-inset ring-gray-100">
                <ProductImage
                    product={product}
                    fit="contain"
                    sizes={IMAGE_SIZES}
                    className="aspect-square w-full !bg-transparent transition-transform duration-500 group-hover/media:scale-[1.04]"
                />
                {/* Second photo fades in on hover when the product has a gallery. */}
                {hoverImage ? (
                    <div
                        aria-hidden
                        className="pointer-events-none absolute inset-0 p-4 opacity-0 transition-opacity duration-300 group-hover/media:opacity-100"
                    >
                        <ProductImage
                            product={{ imageUrl: hoverImage, name: product.name }}
                            fit="contain"
                            sizes={IMAGE_SIZES}
                            className="aspect-square w-full !bg-transparent"
                        />
                    </div>
                ) : null}

                {product.badge ? (
                    <span className="absolute left-3 top-3 max-w-[70%] truncate rounded-md bg-gradient-to-r from-rose-500 to-orange-500 px-2 py-0.5 text-[11px] font-semibold text-white shadow-sm">
                        {product.badge}
                    </span>
                ) : discount ? (
                    <span className="absolute left-3 top-3 rounded-md bg-gradient-to-r from-rose-500 to-orange-500 px-2 py-0.5 text-[11px] font-semibold text-white shadow-sm">
                        −{discount}% OFF
                    </span>
                ) : null}

                <div className="absolute right-3 top-3" {...stopCardClick}>
                    <Button
                        size="xs"
                        shape="circle"
                        aria-pressed={favorite}
                        aria-label={
                            favorite
                                ? `Remove ${product.name} from favourites`
                                : `Add ${product.name} to favourites`
                        }
                        className="!h-8 !w-8 border border-gray-100 bg-white/95 shadow-sm backdrop-blur"
                        customColorClass={() =>
                            'text-gray-400 hover:text-rose-500'
                        }
                        icon={
                            <Heart
                                aria-hidden
                                className={classNames(
                                    'h-4 w-4',
                                    favorite && 'fill-rose-500 text-rose-500',
                                )}
                            />
                        }
                        onClick={onToggleFavorite}
                    />
                </div>

                {gallery.length > 1 ? (
                    <span className="pointer-events-none absolute left-1/2 top-3 flex -translate-x-1/2 gap-1">
                        {gallery.slice(0, 4).map((_, index) => (
                            <span
                                key={index}
                                className={classNames(
                                    'h-1.5 rounded-full transition-all',
                                    index === 0
                                        ? 'w-3 bg-shop-500'
                                        : 'w-1.5 bg-gray-300',
                                )}
                            />
                        ))}
                    </span>
                ) : null}

                {/* Quick view + category float above the photo on hover. */}
                <div className="pointer-events-none absolute inset-x-3 bottom-3 flex items-end justify-between gap-2">
                    {product.category ? (
                        <span className="max-w-[70%] truncate rounded-md bg-white/95 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-gray-600 shadow-sm backdrop-blur">
                            {product.category}
                        </span>
                    ) : (
                        <span />
                    )}
                    <span
                        className="pointer-events-auto opacity-0 transition-opacity duration-200 group-hover/card:opacity-100 focus-within:opacity-100"
                        {...stopCardClick}
                    >
                        <Button
                            size="xs"
                            shape="circle"
                            aria-label={`Quick view ${product.name}`}
                            className="!h-8 !w-8 border border-gray-100 bg-white/95 shadow-sm backdrop-blur"
                            customColorClass={() =>
                                'text-shop-600 hover:bg-shop-600 hover:text-white'
                            }
                            icon={<Eye aria-hidden className="h-4 w-4" />}
                            onClick={onOpen}
                        />
                    </span>
                </div>
            </div>

            {/* ── Details ─────────────────────────────────────────────────── */}
            <div className="flex min-w-0 flex-1 flex-col gap-3">
                <span className="flex min-w-0 items-center gap-1.5">
                    <span
                        className={classNames(
                            'inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-full border px-2 py-1 text-[11px] font-medium',
                            theme.tile,
                        )}
                    >
                        {product.company ? (
                            <CompanyLogo company={product.company} size={16} />
                        ) : null}
                        <span className="truncate">{seller}</span>
                        {product.company ? (
                            <BadgeCheck
                                aria-label="Official store"
                                className="h-3.5 w-3.5 shrink-0 text-shop-600"
                            />
                        ) : null}
                    </span>
                    {product.productType === 'SERVICE' ? (
                        <span className="shrink-0 rounded-full bg-gray-100 px-2 py-0.5 text-[10px] font-medium text-gray-500">
                            Service
                        </span>
                    ) : null}
                </span>

                <h3 className="line-clamp-2 min-h-[2.5rem] text-[15px] font-semibold leading-snug text-gray-900 transition-colors group-hover/card:text-shop-700">
                    {product.name}
                </h3>
                {product.description ? (
                    <p className="line-clamp-2 text-xs leading-relaxed text-gray-500">
                        {product.description}
                    </p>
                ) : null}
                {product.variants?.length ? (
                    <div className="flex flex-wrap items-center gap-1.5">
                        {product.variants.slice(0, 3).map((variant) => (
                            <span
                                key={variant.id}
                                title={variant.sku}
                                className="max-w-[9rem] truncate rounded-full border border-gray-200 bg-white px-2 py-0.5 text-[11px] font-medium text-gray-600 transition-colors group-hover/card:border-shop-200"
                            >
                                {variant.name}
                            </span>
                        ))}
                        {product.variants.length > 3 ? (
                            <span className="text-[11px] font-medium text-gray-400">
                                +{product.variants.length - 3} more
                            </span>
                        ) : null}
                    </div>
                ) : null}

                <div className="mt-auto flex flex-col gap-3 pt-1">
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        {averageRating !== null ? (
                            <>
                                <StarRating rating={averageRating} />
                                <span className="text-xs font-semibold text-gray-700">
                                    {averageRating.toFixed(1)}
                                </span>
                                <span className="text-xs text-gray-400">
                                    ({reviews.length} review
                                    {reviews.length === 1 ? '' : 's'})
                                </span>
                            </>
                        ) : (
                            <span className="text-xs text-gray-400">
                                No reviews yet
                            </span>
                        )}
                    </span>

                    <div className="rounded-xl border border-gray-100 bg-gradient-to-br from-white to-gray-50/80 p-3">
                        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                            <span
                                className={classNames(
                                    'text-xl font-bold tracking-tight',
                                    onSale ? 'text-rose-600' : 'text-gray-900',
                                )}
                            >
                                {formatPrice(chargePrice)}
                            </span>
                            {onSale && compareAt ? (
                                <span className="text-sm text-gray-400 line-through">
                                    {formatPrice(compareAt)}
                                </span>
                            ) : null}
                            {loading ? (
                                <span className="ml-auto text-[10px] text-gray-400">
                                    Checking price…
                                </span>
                            ) : null}
                        </div>
                        {onSale && savings > 0 ? (
                            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                                <span className="inline-flex items-center gap-1 rounded-md bg-rose-50 px-1.5 py-0.5 text-[11px] font-semibold text-rose-600">
                                    <Tag aria-hidden className="h-3 w-3" />
                                    {hasActiveCondition && discount === null
                                        ? 'PROMO'
                                        : `−${discount ?? Math.round((savings / compareAt!) * 100)}%`}
                                </span>
                                <span className="text-[11px] font-medium text-shop-700">
                                    Save {formatPrice(savings)}
                                </span>
                            </div>
                        ) : null}
                        {appliedConditionCode ? (
                            <p className="mt-1 text-[11px] text-gray-500">
                                Promo{' '}
                                <span className="font-semibold text-shop-700">
                                    {appliedConditionCode}
                                </span>{' '}
                                applied
                            </p>
                        ) : null}
                    </div>
                </div>
            </div>

            {/* ── Cart action ─────────────────────────────────────────────── */}
            <div {...stopCardClick}>
                {quantity > 0 ? (
                    <div className="flex w-full items-center justify-between rounded-xl border border-shop-100 bg-shop-50 px-2.5 py-1.5">
                        <span className="flex items-center gap-1.5 text-xs font-semibold text-shop-700">
                            <span className="h-1.5 w-1.5 rounded-full bg-shop-500" />
                            In cart
                        </span>
                        <QuantityStepper
                            quantity={quantity}
                            label={product.name}
                            onDecrease={onDecrease}
                            onIncrease={onIncrease}
                        />
                    </div>
                ) : (
                    <Button
                        block
                        className={PRIMARY_BUTTON_CLASS}
                        customColorClass={PRIMARY_BUTTON}
                        icon={<ShoppingBag aria-hidden className="h-4 w-4" />}
                        aria-label={`Add ${product.name} to cart`}
                        onClick={onAdd}
                    >
                        Add to Cart
                    </Button>
                )}
            </div>
        </Card>
    )
}

export default MarketplaceProductCard
