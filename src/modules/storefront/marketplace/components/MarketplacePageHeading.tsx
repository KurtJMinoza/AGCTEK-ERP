'use client'

import Link from 'next/link'
import { ArrowLeft } from 'lucide-react'
import type { ReactNode } from 'react'
import classNames from '@/utils/classNames'
import { MARKETPLACE_PATH } from '../host'

type MarketplacePageHeadingProps = {
    eyebrow?: string
    title: string
    subtitle?: ReactNode
    actions?: ReactNode
    /** Defaults to the shop home. Pass null to hide the back link. */
    backHref?: string | null
    backLabel?: string
    className?: string
}

/** Shared page header for every shop screen except Account. */
export default function MarketplacePageHeading({
    eyebrow,
    title,
    subtitle,
    actions,
    backHref = MARKETPLACE_PATH,
    backLabel = 'Back to shop',
    className,
}: MarketplacePageHeadingProps) {
    return (
        <div
            className={classNames(
                'mb-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between',
                className,
            )}
        >
            <div className="min-w-0">
                {backHref ? (
                    <Link
                        href={backHref}
                        className="mb-3 inline-flex min-h-11 items-center gap-1.5 rounded-lg text-sm font-medium text-shop-600 transition-colors hover:text-shop-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-shop-500 focus-visible:ring-offset-2"
                    >
                        <ArrowLeft aria-hidden className="h-4 w-4" />
                        {backLabel}
                    </Link>
                ) : null}
                {eyebrow ? (
                    <p className="text-xs font-semibold uppercase tracking-[0.18em] text-shop-600">
                        {eyebrow}
                    </p>
                ) : null}
                <h1 className="mt-1 text-2xl font-semibold tracking-tight text-shop-900 sm:text-3xl">
                    {title}
                </h1>
                {subtitle ? (
                    <div className="mt-1.5 text-sm leading-relaxed text-shop-500">
                        {subtitle}
                    </div>
                ) : null}
            </div>
            {actions ? (
                <div className="flex shrink-0 flex-wrap items-center gap-2">
                    {actions}
                </div>
            ) : null}
        </div>
    )
}
