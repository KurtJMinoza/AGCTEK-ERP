'use client'

import classNames from '@/utils/classNames'

/**
 * Local company logo asset. `src/app/icon.png` is Next.js' app icon and is
 * served at `/icon.png`, so no duplicate copy in `public/` is needed.
 */
export const COMPANY_LOGO_URL = '/icon.png'

type CompanyLogoProps = {
    className?: string
    /** Delay before the pop-in animation starts, in milliseconds. */
    delayMs?: number
    alt?: string
}

/** Shared company logo used in page headers and organization tables. */
export default function CompanyLogo({
    className,
    delayMs = 0,
    alt = 'Company logo',
}: CompanyLogoProps) {
    return (
        <img
            src={COMPANY_LOGO_URL}
            alt={alt}
            style={{ animationDelay: delayMs > 0 ? `${delayMs}ms` : undefined }}
            className={classNames(
                'shrink-0 rounded-lg border border-gray-200 bg-white object-contain shadow-sm dark:border-gray-600',
                'animate-mm-icon-pop motion-reduce:animate-none',
                className,
            )}
        />
    )
}
