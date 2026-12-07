'use client'

import Image from 'next/image'
import type { ReactNode } from 'react'
import { ArrowUpRight, BadgeCheck } from 'lucide-react'
import Button from '@/components/ui/Button'
import classNames from '@/utils/classNames'
import { PRIMARY_BUTTON_CLASS } from '../marketplaceUi'

export type StorePromo = {
    divisionId: string
    storeName: string
    eyebrow: string
    headline: string
    body: ReactNode
    cta: string
    /** Store photos from the shared marketplace image set. */
    photos: readonly string[]
    shadeClass: string
    eyebrowClass: string
    buttonClass: string
}

type MarketplaceStoreShowcaseProps = {
    promos: readonly StorePromo[]
    onShop: (divisionId: string) => void
}

/** Bento of official stores, replacing the old single rotating promo tile. */
export default function MarketplaceStoreShowcase({
    promos,
    onShop,
}: MarketplaceStoreShowcaseProps) {
    if (promos.length === 0) return null

    return (
        <section aria-labelledby="shop-stores-heading">
            <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
                <div>
                    <p className="text-xs font-semibold uppercase tracking-[0.18em] text-shop-600">
                        Shop by store
                    </p>
                    <h2
                        id="shop-stores-heading"
                        className="mt-2 text-2xl font-semibold tracking-tight text-shop-900 sm:text-3xl"
                    >
                        Trusted names, all in one shop
                    </h2>
                    <p className="mt-1 text-sm text-shop-500">
                        Shop each official store, then check out together.
                    </p>
                </div>
            </div>

            <div className="grid gap-4 md:grid-cols-3">
                {promos.map((promo, index) => (
                    <article
                        key={promo.divisionId}
                        className={classNames(
                            'group relative min-h-[17rem] overflow-hidden rounded-2xl shadow-sm ring-1 ring-shop-200 transition-shadow duration-300 hover:shadow-lg',
                            index === 0 && 'md:min-h-[20rem]',
                        )}
                    >
                        <div aria-hidden className="absolute inset-0">
                            {promo.photos.map((photo) => (
                                <Image
                                    key={photo}
                                    src={photo}
                                    alt=""
                                    fill
                                    loading="lazy"
                                    decoding="async"
                                    sizes="(max-width: 768px) 100vw, 33vw"
                                    className={classNames(
                                        'object-cover transition-transform duration-700 group-hover:scale-105',
                                        photo === promo.photos[0]
                                            ? 'opacity-100'
                                            : 'opacity-0',
                                    )}
                                />
                            ))}
                            <div
                                className={classNames(
                                    'absolute inset-0 bg-gradient-to-t to-transparent',
                                    promo.shadeClass,
                                )}
                            />
                        </div>

                        <div className="relative flex h-full min-h-[17rem] flex-col justify-between p-6">
                            <div>
                                <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-widest text-white/90">
                                    <BadgeCheck
                                        aria-hidden
                                        className="h-4 w-4"
                                    />
                                    {promo.eyebrow}
                                </span>
                                <h3 className="mt-3 text-2xl font-semibold leading-tight tracking-tight text-white sm:text-3xl">
                                    {promo.headline}
                                </h3>
                                <div className="mt-2 max-w-xs text-sm leading-relaxed text-white/85">
                                    {promo.body}
                                </div>
                            </div>
                            <Button
                                className={classNames(
                                    PRIMARY_BUTTON_CLASS,
                                    'mt-6 w-fit !bg-white !text-shop-800 hover:!bg-leaf-50',
                                )}
                                customColorClass={() =>
                                    'bg-white text-shop-800 transition-colors hover:bg-leaf-50'
                                }
                                icon={
                                    <ArrowUpRight
                                        aria-hidden
                                        className="h-4 w-4"
                                    />
                                }
                                aria-label={`Shop ${promo.storeName} products`}
                                onClick={() => onShop(promo.divisionId)}
                            >
                                {promo.cta}
                            </Button>
                        </div>
                    </article>
                ))}
            </div>
        </section>
    )
}
