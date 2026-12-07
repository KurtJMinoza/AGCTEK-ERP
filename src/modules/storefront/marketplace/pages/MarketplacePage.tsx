'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import Button from '@/components/ui/Button'
import { LPG_DIVISION_ID, isLpgAddon } from '@/modules/sd/catalogs/lpgCatalog'
import { APPLIANCES_DIVISION_ID } from '@/modules/sd/catalogs/mconpincoCatalog'
import type { SdProductRecord } from '@/modules/sd/services/productCatalogService'
import { RETAIL_DIVISION_ID } from '@/types/storefront/retail'
import StorefrontCatalogStatus from '@/modules/storefront/shared/components/StorefrontCatalogStatus'
import { fetchStorefrontBrands } from '@/services/storefront/storefrontBrandService'
import MarketplaceCategoryGrid, {
    marketplaceCategories,
    type MarketplaceCategory,
} from '../components/MarketplaceCategoryGrid'
import MarketplaceOfficialStores, {
    storeCardsFromCatalog,
    type MarketplaceStoreCard,
} from '../components/MarketplaceOfficialStores'
import MarketplaceHeader from '../components/MarketplaceHeader'
import MarketplaceHero from '../components/MarketplaceHero'
import {
    MarketplaceFooter,
    ShopFaq,
    ShopHowItWorks,
    ShopValueBar,
    ShopWhyUs,
} from '../components/MarketplaceLandingSections'
import MarketplaceReveal from '../components/MarketplaceReveal'
import { discountPercent } from '../components/MarketplaceProductCard'
import MarketplaceProductRow from '../components/MarketplaceProductRow'
import MarketplaceStoreShowcase, {
    type StorePromo,
} from '../components/MarketplaceStoreShowcase'
import { productsHref } from '../browseQuery'
import { useMarketplace } from '../MarketplaceProvider'
import {
    PRIMARY_BUTTON,
    PRIMARY_BUTTON_CLASS,
    SECTION_SUBTITLE,
    SECTION_TITLE,
    formatPrice,
} from '../marketplaceUi'
import {
    rememberReturnScroll,
    takeReturnScroll,
    useMarketplaceBrowseStore,
} from '../store/useMarketplaceBrowseStore'

const SHELF_SIZE = 12

const PROMO_PHOTOS = '/images/marketplace'

const lowestPrice = (products: SdProductRecord[]) =>
    products.length ? Math.min(...products.map((p) => p.price)) : null

const biggestDiscount = (products: SdProductRecord[]) =>
    Math.max(0, ...products.map((p) => discountPercent(p) ?? 0))

/** Featured-store card copy; offers are read from the live catalogue, never invented. */
const buildStorePromos = (records: SdProductRecord[]): StorePromo[] => {
    const refillFrom = lowestPrice(
        records.filter(
            (p) => p.divisionId === LPG_DIVISION_ID && !isLpgAddon(p),
        ),
    )
    const applianceDiscount = biggestDiscount(
        records.filter((p) => p.divisionId === APPLIANCES_DIVISION_ID),
    )
    return [
        {
            divisionId: RETAIL_DIVISION_ID,
            storeName: 'AWIC',
            eyebrow: 'AWIC Official Store',
            headline: '10% off',
            body: 'Wellness picks. Happier wallet.',
            cta: 'Shop AWIC',
            photos: [1, 2, 3].map(
                (n) => `${PROMO_PHOTOS}/awic-family-cooking-${n}.jpg`,
            ),
            shadeClass: 'from-shop-950/90 via-shop-900/55',
            eyebrowClass: 'text-amber-200',
            buttonClass:
                'bg-white text-shop-700 hover:bg-amber-50 transition-colors',
        },
        {
            divisionId: LPG_DIVISION_ID,
            storeName: 'LPG',
            eyebrow: 'LPG Official Store',
            headline:
                refillFrom !== null
                    ? `LPG from ${formatPrice(refillFrom)}`
                    : 'LPG to your door',
            body: 'Gas refills, brand-new tanks and stove add-ons, delivered to your home. Pay cash on delivery.',
            cta: 'Shop LPG',
            photos: [
                `${PROMO_PHOTOS}/lpg-family-cooking-1.jpg`,
                `${PROMO_PHOTOS}/lpg-delivery-2.jpg`,
            ],
            shadeClass: 'from-orange-950/90 via-orange-900/50',
            eyebrowClass: 'text-orange-200',
            buttonClass:
                'bg-white text-orange-600 hover:bg-orange-50 transition-colors',
        },
        {
            divisionId: APPLIANCES_DIVISION_ID,
            storeName: 'MCONPINCO',
            eyebrow: 'MCONPINCO Official Store',
            headline:
                applianceDiscount > 0
                    ? `Up to ${applianceDiscount}% off`
                    : 'Home appliances',
            body: 'Refrigerators, washing machines and kitchen essentials for every Filipino home.',
            cta: 'Shop MCONPINCO',
            photos: [
                `${PROMO_PHOTOS}/mconpinco-family-fridge-1.jpg`,
                `${PROMO_PHOTOS}/mconpinco-laundry-2.jpg`,
            ],
            shadeClass: 'from-red-950/90 via-red-900/50',
            eyebrowClass: 'text-red-200',
            buttonClass:
                'bg-white text-red-600 hover:bg-red-50 transition-colors',
        },
    ]
}

const byDiscount = (products: SdProductRecord[]) =>
    [...products].sort(
        (a, b) => (discountPercent(b) ?? 0) - (discountPercent(a) ?? 0),
    )

/** Marketplace landing page; every "View all", store, category and search opens /shop/products. */
const MarketplacePage = () => {
    const router = useRouter()
    const {
        catalog,
        renderCard: renderProductCard,
        openProduct,
    } = useMarketplace()
    const setSearch = useMarketplaceBrowseStore((s) => s.setSearch)
    const [brandLogos, setBrandLogos] = useState<Map<string, string>>(new Map())

    useEffect(() => {
        let live = true
        fetchStorefrontBrands()
            .then((rows) => {
                if (live)
                    setBrandLogos(
                        new Map(rows.map((r) => [r.divisionId, r.logoUrl])),
                    )
            })
            .catch(() => {
                // Brand logos are optional; cards keep their division icon.
            })
        return () => {
            live = false
        }
    }, [])

    useEffect(() => {
        setSearch('')
    }, [setSearch])

    const restored = useRef(false)
    useEffect(() => {
        if (!catalog.ready || restored.current) return
        restored.current = true
        const top = takeReturnScroll()
        if (top !== null) requestAnimationFrame(() => window.scrollTo({ top }))
    }, [catalog.ready])

    const shelves = useMemo(() => {
        const ofDivision = (divisionId: string) =>
            catalog.records
                .filter((product) => product.divisionId === divisionId)
                .slice(0, SHELF_SIZE)
        const deals = byDiscount(
            catalog.records.filter((product) => discountPercent(product)),
        ).slice(0, SHELF_SIZE)
        return { deals, ofDivision }
    }, [catalog.records])

    const storePromos = useMemo(
        () => buildStorePromos(catalog.records),
        [catalog.records],
    )

    const shopCategories = useMemo(
        () => marketplaceCategories(catalog.records),
        [catalog.records],
    )

    const storeCounts = useMemo(() => {
        const counts = new Map<string, number>()
        for (const product of catalog.records) {
            if (product.company) {
                const key = `company:${product.company.id}`
                counts.set(key, (counts.get(key) ?? 0) + 1)
            } else {
                counts.set(
                    product.divisionId,
                    (counts.get(product.divisionId) ?? 0) + 1,
                )
            }
        }
        return counts
    }, [catalog.records])

    const storeCards = useMemo(
        () =>
            storeCardsFromCatalog(catalog.records)
                .map((card) => ({
                    ...card,
                    logoUrl:
                        card.logoUrl ||
                        brandLogos.get(card.themeDivisionId ?? card.id) ||
                        null,
                }))
                .filter((card) => (storeCounts.get(card.id) ?? 0) > 0),
        [catalog.records, storeCounts, brandLogos],
    )

    const browse = (query: Parameters<typeof productsHref>[0] = {}) =>
        router.push(productsHref(query))

    const exploreStores = () => {
        const target = document.getElementById('official-stores')
        if (!target) return
        const reduced = window.matchMedia(
            '(prefers-reduced-motion: reduce)',
        ).matches
        target.scrollIntoView({
            behavior: reduced ? 'auto' : 'smooth',
            block: 'start',
        })
    }

    const shopStore = (store: string | MarketplaceStoreCard) => {
        const card =
            typeof store === 'string'
                ? storeCards.find((c) => c.id === store)
                : store
        // Official brand store = one AGC company: browse ONLY that company's
        // products (across every division it sells in).
        if (card?.companyId) {
            browse({ companies: [card.companyId] })
            return
        }
        const themeDivisionId =
            card?.themeDivisionId ??
            (typeof store === 'string' ? store : store.id)
        browse({ stores: [themeDivisionId] })
    }

    const shopCategory = (category: MarketplaceCategory) =>
        browse({
            stores: category.divisionId ? [category.divisionId] : [],
            categories: [category.name],
        })

    /** Opening a product remembers where the shopper was, for the way back. */
    const renderCard = (product: SdProductRecord) =>
        renderProductCard(product, (opened) => {
            rememberReturnScroll()
            openProduct(opened)
        })

    return (
        <div className="min-h-screen bg-shop-50">
            <MarketplaceHeader />

            <main>
                <div className="mx-auto max-w-7xl px-4 pt-6 sm:px-6 lg:px-8">
                    <MarketplaceHero
                        productCount={catalog.records.length}
                        storeCount={storeCards.length}
                        categoryCount={shopCategories.length}
                        onShopAll={() => browse()}
                        onExploreStores={exploreStores}
                    />
                </div>

                <div className="mx-auto max-w-7xl px-4 pt-6 sm:px-6 lg:px-8">
                    <MarketplaceReveal>
                        <ShopValueBar />
                    </MarketplaceReveal>
                </div>

                <div className="mx-auto max-w-7xl space-y-16 px-4 pb-16 pt-16 sm:px-6 lg:px-8">
                    <MarketplaceReveal>
                        <MarketplaceStoreShowcase
                            promos={storePromos}
                            onShop={shopStore}
                        />
                    </MarketplaceReveal>

                    {storeCards.length > 0 ? (
                        <MarketplaceReveal delay={60}>
                            <section
                                id="official-stores"
                                aria-labelledby="official-stores-heading"
                                className="scroll-mt-24"
                            >
                                <div className="mb-6">
                                    <p className="text-xs font-semibold uppercase tracking-[0.18em] text-shop-600">
                                        Official brand stores
                                    </p>
                                    <h2
                                        id="official-stores-heading"
                                        className={SECTION_TITLE}
                                    >
                                        Explore Official Brand Stores
                                    </h2>
                                    <p className={SECTION_SUBTITLE}>
                                        Shop directly from verified brand
                                        divisions.
                                    </p>
                                </div>
                                <MarketplaceOfficialStores
                                    stores={storeCards}
                                    counts={storeCounts}
                                    activeStoreId={null}
                                    onSelect={shopStore}
                                />
                            </section>
                        </MarketplaceReveal>
                    ) : null}

                    <MarketplaceReveal>
                        <section aria-labelledby="categories-heading">
                            <div className="mb-6">
                                <p className="text-xs font-semibold uppercase tracking-[0.18em] text-shop-600">
                                    Browse by category
                                </p>
                                <h2
                                    id="categories-heading"
                                    className={SECTION_TITLE}
                                >
                                    Explore Popular Categories
                                </h2>
                                <p className={SECTION_SUBTITLE}>
                                    Find what you need across every store.
                                </p>
                            </div>
                            <MarketplaceCategoryGrid
                                activeCategory={null}
                                categories={shopCategories}
                                onSelect={shopCategory}
                            />
                        </section>
                    </MarketplaceReveal>

                    <MarketplaceReveal>
                        <MarketplaceProductRow
                            id="deals-heading"
                            title="Today's Best Deals"
                            products={shelves.deals}
                            onViewAll={() => browse({ sort: 'discount' })}
                            renderCard={renderCard}
                        />
                        <MarketplaceProductRow
                            id="appliances-heading"
                            title="Bestsellers In Home Appliances"
                            products={shelves.ofDivision(
                                APPLIANCES_DIVISION_ID,
                            )}
                            onViewAll={() => shopStore(APPLIANCES_DIVISION_ID)}
                            renderCard={renderCard}
                        />
                        <MarketplaceProductRow
                            id="wellness-heading"
                            title="Health & Wellness"
                            products={shelves.ofDivision(RETAIL_DIVISION_ID)}
                            onViewAll={() => shopStore(RETAIL_DIVISION_ID)}
                            renderCard={renderCard}
                        />
                        <MarketplaceProductRow
                            id="energy-heading"
                            title="Energy & Gas Essentials"
                            products={shelves.ofDivision(LPG_DIVISION_ID)}
                            onViewAll={() => shopStore(LPG_DIVISION_ID)}
                            renderCard={renderCard}
                        />
                    </MarketplaceReveal>

                    <MarketplaceReveal>
                        <ShopHowItWorks />
                    </MarketplaceReveal>
                    <MarketplaceReveal>
                        <ShopFaq />
                    </MarketplaceReveal>
                    <MarketplaceReveal>
                        <ShopWhyUs />
                    </MarketplaceReveal>

                    <StorefrontCatalogStatus
                        loading={catalog.loading}
                        error={catalog.error}
                        empty={catalog.ready && catalog.records.length === 0}
                        onRetry={catalog.reload}
                    />

                    {catalog.ready && catalog.records.length > 0 ? (
                        <MarketplaceReveal>
                            <section className="relative isolate overflow-hidden rounded-3xl bg-shop-950 px-6 py-14 text-center shadow-sm">
                                <div
                                    aria-hidden
                                    className="pointer-events-none absolute -left-16 -top-24 h-72 w-72 rounded-full bg-shop-600/30 blur-3xl"
                                />
                                <div
                                    aria-hidden
                                    className="pointer-events-none absolute -bottom-32 -right-10 h-80 w-80 rounded-full bg-leaf-500/20 blur-3xl"
                                />
                                <h2 className="relative text-2xl font-semibold tracking-tight text-white sm:text-3xl">
                                    Looking for something else?
                                </h2>
                                <p className="relative mx-auto mt-3 max-w-lg text-sm leading-relaxed text-slate-300">
                                    Browse all {catalog.records.length} products
                                    from every official store.
                                </p>
                                <div className="relative mt-7 flex justify-center">
                                    <Button
                                        className={PRIMARY_BUTTON_CLASS}
                                        customColorClass={PRIMARY_BUTTON}
                                        onClick={() => browse()}
                                    >
                                        View all products
                                    </Button>
                                </div>
                            </section>
                        </MarketplaceReveal>
                    ) : null}
                </div>
            </main>

            <MarketplaceFooter />
        </div>
    )
}

export default MarketplacePage
