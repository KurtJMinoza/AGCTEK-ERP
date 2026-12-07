'use client'

import Image from 'next/image'
import Link from 'next/link'
import {
    BadgeCheck,
    Banknote,
    ChevronDown,
    ClipboardCheck,
    PackageCheck,
    Search,
    ShoppingCart,
    Truck,
} from 'lucide-react'
import classNames from '@/utils/classNames'
import {
    CART_PATH,
    MARKETPLACE_ACCOUNT_PATH,
    MARKETPLACE_ORDERS_PATH,
    MARKETPLACE_PATH,
    MARKETPLACE_PRODUCTS_PATH,
} from '../host'
import { MARKETPLACE_LOGO_SRC, MARKETPLACE_NAME } from '../marketplaceUi'

const VALUE_ITEMS = [
    {
        icon: BadgeCheck,
        title: 'Official stores only',
        body: 'Shop verified brand divisions.',
    },
    {
        icon: ShoppingCart,
        title: 'One cart, many stores',
        body: 'Check out everything together.',
    },
    {
        icon: Banknote,
        title: 'Cash on delivery',
        body: 'Pay when your order arrives.',
    },
    {
        icon: PackageCheck,
        title: 'Easy order tracking',
        body: 'Follow every order in one place.',
    },
] as const

const STEPS = [
    {
        icon: Search,
        title: 'Find it',
        body: 'Browse products by store, category or search.',
    },
    {
        icon: ShoppingCart,
        title: 'Add to one cart',
        body: 'Mix items from every official store.',
    },
    {
        icon: Truck,
        title: 'Pay on delivery',
        body: 'Choose cash when your order arrives.',
    },
    {
        icon: ClipboardCheck,
        title: 'Track your order',
        body: 'Check status and history anytime.',
    },
] as const

/** Compact promise strip directly below the hero. */
export function ShopValueBar() {
    return (
        <section
            aria-label="Why shop with Amalgated Shop"
            className="grid grid-cols-2 gap-x-4 gap-y-6 rounded-2xl border border-shop-200 bg-white px-5 py-6 shadow-sm sm:px-8 lg:grid-cols-4"
        >
            {VALUE_ITEMS.map(({ icon: Icon, title, body }) => (
                <div key={title} className="flex items-start gap-3">
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-leaf-50 text-leaf-700 ring-1 ring-inset ring-leaf-100">
                        <Icon aria-hidden className="h-5 w-5" />
                    </span>
                    <div className="min-w-0">
                        <h2 className="text-sm font-semibold text-shop-900">
                            {title}
                        </h2>
                        <p className="mt-0.5 text-xs leading-relaxed text-shop-500">
                            {body}
                        </p>
                    </div>
                </div>
            ))}
        </section>
    )
}

/** Four-step explanation of the purchase flow, using real store features. */
export function ShopHowItWorks() {
    return (
        <section aria-labelledby="how-it-works-heading">
            <div className="mb-7 text-center">
                <p className="text-xs font-semibold uppercase tracking-[0.18em] text-shop-600">
                    Simple from start to finish
                </p>
                <h2
                    id="how-it-works-heading"
                    className="mt-2 text-2xl font-semibold tracking-tight text-shop-900 sm:text-3xl"
                >
                    How shopping works
                </h2>
            </div>
            <ol className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                {STEPS.map(({ icon: Icon, title, body }, index) => (
                    <li
                        key={title}
                        className="relative rounded-2xl border border-shop-200 bg-white p-6 shadow-sm"
                    >
                        <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-shop-950 text-leaf-300">
                            <Icon aria-hidden className="h-5 w-5" />
                        </span>
                        <span
                            aria-hidden
                            className="absolute right-5 top-4 text-4xl font-bold leading-none text-shop-100"
                        >
                            {String(index + 1).padStart(2, '0')}
                        </span>
                        <h3 className="mt-5 text-base font-semibold text-shop-900">
                            {title}
                        </h3>
                        <p className="mt-1.5 text-sm leading-relaxed text-shop-500">
                            {body}
                        </p>
                    </li>
                ))}
            </ol>
        </section>
    )
}

/** Editorial split section: real store photo plus verified store promises. */
export function ShopWhyUs() {
    const points = [
        'Three official stores: AWIC, LPG and MCONPINCO.',
        'Product, price and availability come from the ERP catalogue.',
        'One account for your cart, orders and returns.',
    ]

    return (
        <section
            aria-labelledby="why-us-heading"
            className="grid overflow-hidden rounded-[28px] border border-shop-200 bg-white shadow-sm lg:grid-cols-2"
        >
            <div className="relative min-h-72 lg:min-h-[26rem]">
                <Image
                    src="/images/marketplace/awic-family-cooking-2.jpg"
                    alt="Family using wellness products at home"
                    fill
                    loading="lazy"
                    decoding="async"
                    sizes="(max-width: 1024px) 100vw, 50vw"
                    className="object-cover"
                />
            </div>
            <div className="flex flex-col justify-center gap-5 p-8 sm:p-12">
                <p className="text-xs font-semibold uppercase tracking-[0.18em] text-shop-600">
                    Made for everyday life
                </p>
                <h2
                    id="why-us-heading"
                    className="text-2xl font-semibold leading-tight tracking-tight text-shop-900 sm:text-3xl"
                >
                    Real stores. Real products. One simple shop.
                </h2>
                <p className="text-sm leading-relaxed text-shop-500">
                    {MARKETPLACE_NAME} brings the brands you already trust into
                    one place, with a checkout that works across every store.
                </p>
                <ul className="space-y-3">
                    {points.map((point) => (
                        <li
                            key={point}
                            className="flex items-start gap-3 text-sm text-shop-900"
                        >
                            <BadgeCheck
                                aria-hidden
                                className="mt-0.5 h-5 w-5 shrink-0 text-leaf-600"
                            />
                            <span>{point}</span>
                        </li>
                    ))}
                </ul>
                <Link
                    href={MARKETPLACE_PRODUCTS_PATH}
                    className={classNames(
                        'w-fit rounded-lg bg-shop-950 px-5 py-3 text-sm font-semibold text-white transition-colors hover:bg-shop-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-shop-500 focus-visible:ring-offset-2',
                    )}
                >
                    Browse the catalogue
                </Link>
            </div>
        </section>
    )
}

/** Common shopper questions, answered with the flows that actually exist. */
export function ShopFaq() {
    const questions = [
        {
            question: 'How do I pay for my order?',
            answer: 'Choose cash on delivery and pay when your order arrives.',
        },
        {
            question: 'Can I buy from more than one store at once?',
            answer: 'Yes. Add items from every official store to one cart and check out together.',
        },
        {
            question: 'Where can I check my order status?',
            answer: 'Open My Orders from your account, or use the tracking link sent with your order.',
        },
        {
            question: 'How do I request a return?',
            answer: 'Open the order in My Orders and request a cancellation or return where available.',
        },
    ]

    return (
        <section aria-labelledby="shop-faq-heading">
            <div className="mb-7 text-center">
                <p className="text-xs font-semibold uppercase tracking-[0.18em] text-shop-600">
                    Good to know
                </p>
                <h2
                    id="shop-faq-heading"
                    className="mt-2 text-2xl font-semibold tracking-tight text-shop-900 sm:text-3xl"
                >
                    Frequently asked questions
                </h2>
            </div>
            <div className="mx-auto grid max-w-4xl gap-3">
                {questions.map(({ question, answer }) => (
                    <details
                        key={question}
                        className="group rounded-2xl border border-shop-200 bg-white px-5 py-4 shadow-sm open:shadow-md"
                    >
                        <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-4 rounded-lg text-sm font-semibold text-shop-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-shop-500 focus-visible:ring-offset-2 [&::-webkit-details-marker]:hidden">
                            {question}
                            <ChevronDown
                                aria-hidden
                                className="h-4 w-4 shrink-0 text-shop-500 transition-transform duration-200 group-open:rotate-180 motion-reduce:transition-none"
                            />
                        </summary>
                        <p className="mt-3 text-sm leading-relaxed text-shop-500">
                            {answer}
                        </p>
                    </details>
                ))}
            </div>
            <div className="mx-auto mt-5 flex max-w-4xl flex-wrap items-center justify-center gap-x-6 gap-y-2 text-sm">
                <Link
                    href={MARKETPLACE_ORDERS_PATH}
                    className="rounded font-medium text-shop-600 underline-offset-4 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-shop-500 focus-visible:ring-offset-2"
                >
                    View my orders
                </Link>
                <Link
                    href={MARKETPLACE_ACCOUNT_PATH}
                    className="rounded font-medium text-shop-600 underline-offset-4 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-shop-500 focus-visible:ring-offset-2"
                >
                    Manage my account
                </Link>
            </div>
        </section>
    )
}

/** Shop footer with primary routes and brand mark. */
export function MarketplaceFooter() {
    const links = [
        { href: MARKETPLACE_PATH, label: 'Home' },
        { href: MARKETPLACE_PRODUCTS_PATH, label: 'All products' },
        { href: CART_PATH, label: 'Cart' },
        { href: MARKETPLACE_ORDERS_PATH, label: 'My orders' },
        { href: MARKETPLACE_ACCOUNT_PATH, label: 'Account' },
    ]

    return (
        <footer className="border-t border-shop-200 bg-white">
            <div className="mx-auto flex max-w-7xl flex-col gap-8 px-4 py-12 sm:px-6 lg:flex-row lg:items-center lg:justify-between lg:px-8">
                <div className="flex items-center gap-3">
                    <Image
                        src={MARKETPLACE_LOGO_SRC}
                        alt=""
                        width={48}
                        height={48}
                        decoding="async"
                        className="h-12 w-12 rounded-full object-contain"
                    />
                    <div>
                        <p className="text-base font-semibold tracking-tight text-shop-900">
                            {MARKETPLACE_NAME}
                        </p>
                        <p className="mt-0.5 text-xs text-shop-500">
                            Official stores, one simple shop.
                        </p>
                    </div>
                </div>
                <nav
                    aria-label="Shop footer"
                    className="flex flex-wrap gap-x-6 gap-y-3"
                >
                    {links.map((link) => (
                        <Link
                            key={link.href}
                            href={link.href}
                            className="rounded text-sm text-shop-500 transition-colors hover:text-shop-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-shop-500 focus-visible:ring-offset-2"
                        >
                            {link.label}
                        </Link>
                    ))}
                </nav>
            </div>
            <div className="border-t border-shop-100 px-4 py-5 text-center text-xs text-shop-400">
                © {new Date().getFullYear()} {MARKETPLACE_NAME}. All rights
                reserved.
            </div>
        </footer>
    )
}
