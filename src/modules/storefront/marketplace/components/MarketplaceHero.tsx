'use client'

import Image from 'next/image'
import { ArrowRight, BadgeCheck, Sparkles } from 'lucide-react'
import Button from '@/components/ui/Button'
import { PRIMARY_BUTTON, PRIMARY_BUTTON_CLASS } from '../marketplaceUi'

type MarketplaceHeroProps = {
    productCount: number
    storeCount: number
    categoryCount: number
    onShopAll: () => void
    onExploreStores: () => void
}

const HERO_PHOTOS = [
    {
        src: '/images/marketplace/awic-family-cooking-1.jpg',
        alt: 'AWIC wellness products for the family',
    },
    {
        src: '/images/marketplace/lpg-delivery-2.jpg',
        alt: 'LPG refill delivered to a home',
    },
    {
        src: '/images/marketplace/mconpinco-family-fridge-1.jpg',
        alt: 'MCONPINCO home appliance in a family kitchen',
    },
]

/** New landing hero: brand story, two clear actions and live catalogue proof. */
export default function MarketplaceHero({
    productCount,
    storeCount,
    categoryCount,
    onShopAll,
    onExploreStores,
}: MarketplaceHeroProps) {
    const stats = [
        { value: productCount, label: 'Products' },
        { value: storeCount, label: 'Official stores' },
        { value: categoryCount, label: 'Categories' },
    ]

    return (
        <section
            aria-labelledby="shop-hero-title"
            className="relative isolate overflow-hidden rounded-[28px] bg-shop-950 shadow-[0_24px_60px_-32px_rgba(6,43,89,0.65)]"
        >
            <div
                aria-hidden
                className="pointer-events-none absolute inset-0 bg-[linear-gradient(to_right,#ffffff0d_1px,transparent_1px),linear-gradient(to_bottom,#ffffff0d_1px,transparent_1px)] bg-[size:3rem_3rem]"
            />
            <div
                aria-hidden
                className="pointer-events-none absolute -left-24 -top-28 h-80 w-80 rounded-full bg-shop-600/30 blur-3xl"
            />
            <div
                aria-hidden
                className="pointer-events-none absolute -bottom-40 -right-20 h-96 w-96 rounded-full bg-leaf-500/20 blur-3xl"
            />

            <div className="relative grid items-center gap-10 px-6 py-12 sm:px-10 lg:grid-cols-[1.05fr_0.95fr] lg:gap-6 lg:px-14 lg:py-16">
                <div className="animate-fade-up motion-reduce:animate-none">
                    <span className="inline-flex items-center gap-2 rounded-full bg-white/10 px-3 py-1.5 text-[11px] font-semibold uppercase tracking-[0.18em] text-white/90 ring-1 ring-inset ring-white/20">
                        <BadgeCheck aria-hidden className="h-3.5 w-3.5" />
                        Three official stores · One cart
                    </span>

                    <h1
                        id="shop-hero-title"
                        className="mt-5 max-w-xl text-4xl font-bold leading-[1.08] tracking-tight text-white sm:text-5xl lg:text-[3.5rem]"
                    >
                        Everything your home needs,{' '}
                        <span className="text-leaf-300">in one place.</span>
                    </h1>

                    <p className="mt-5 max-w-lg text-base leading-relaxed text-slate-300">
                        Wellness essentials, LPG refills and home appliances
                        from verified official stores. Add everything to one
                        cart and pay on delivery.
                    </p>

                    <div className="mt-8 flex flex-wrap gap-3">
                        <Button
                            className={PRIMARY_BUTTON_CLASS}
                            customColorClass={PRIMARY_BUTTON}
                            icon={
                                <ArrowRight aria-hidden className="h-4 w-4" />
                            }
                            onClick={onShopAll}
                        >
                            Shop all products
                        </Button>
                        <Button
                            className={PRIMARY_BUTTON_CLASS}
                            customColorClass={() =>
                                'bg-white/10 text-white ring-1 ring-inset ring-white/30 transition-colors hover:bg-white/20'
                            }
                            onClick={onExploreStores}
                        >
                            Explore stores
                        </Button>
                    </div>

                    <dl className="mt-10 grid grid-cols-3 gap-4 border-t border-white/15 pt-6">
                        {stats.map((stat) => (
                            <div key={stat.label}>
                                <dt className="sr-only">{stat.label}</dt>
                                <dd className="text-2xl font-semibold tabular-nums text-white sm:text-3xl">
                                    {stat.value}
                                </dd>
                                <p
                                    aria-hidden
                                    className="mt-1 text-[11px] font-medium uppercase tracking-wider text-slate-400 sm:text-xs"
                                >
                                    {stat.label}
                                </p>
                            </div>
                        ))}
                    </dl>
                </div>

                <div className="relative h-64 w-full sm:h-80 lg:h-[26rem]">
                    <div className="absolute inset-y-0 right-0 w-[68%] overflow-hidden rounded-3xl shadow-2xl ring-1 ring-white/20">
                        <Image
                            src={HERO_PHOTOS[0]!.src}
                            alt={HERO_PHOTOS[0]!.alt}
                            fill
                            priority
                            sizes="(max-width: 1024px) 70vw, 30vw"
                            decoding="async"
                            className="object-cover"
                        />
                    </div>
                    <div className="absolute bottom-0 left-0 h-[46%] w-[55%] overflow-hidden rounded-2xl shadow-xl ring-1 ring-white/20">
                        <Image
                            src={HERO_PHOTOS[1]!.src}
                            alt={HERO_PHOTOS[1]!.alt}
                            fill
                            sizes="(max-width: 1024px) 55vw, 22vw"
                            decoding="async"
                            className="object-cover"
                        />
                    </div>
                    <div className="absolute -bottom-3 right-3 h-[38%] w-[42%] overflow-hidden rounded-2xl shadow-xl ring-1 ring-white/20 sm:bottom-4 sm:right-6">
                        <Image
                            src={HERO_PHOTOS[2]!.src}
                            alt={HERO_PHOTOS[2]!.alt}
                            fill
                            sizes="(max-width: 1024px) 42vw, 18vw"
                            decoding="async"
                            className="object-cover"
                        />
                    </div>
                    <span className="absolute left-2 top-3 inline-flex items-center gap-1.5 rounded-full bg-white/95 px-3 py-2 text-xs font-semibold text-shop-800 shadow-lg sm:left-4 sm:top-5">
                        <Sparkles
                            aria-hidden
                            className="h-3.5 w-3.5 text-leaf-600"
                        />
                        Curated for every home
                    </span>
                </div>
            </div>
        </section>
    )
}
