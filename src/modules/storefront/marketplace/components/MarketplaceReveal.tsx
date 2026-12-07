'use client'

import { useEffect, useRef, type ReactNode } from 'react'
import classNames from '@/utils/classNames'

type MarketplaceRevealProps = {
    children: ReactNode
    className?: string
    /** Stagger in milliseconds, applied only when motion is allowed. */
    delay?: number
}

/**
 * Reveals a section once when it enters the viewport.
 * Falls back to visible when motion is reduced or the observer is unavailable.
 */
export default function MarketplaceReveal({
    children,
    className,
    delay = 0,
}: MarketplaceRevealProps) {
    const ref = useRef<HTMLDivElement>(null)

    useEffect(() => {
        const node = ref.current
        if (!node) return
        const show = () => {
            node.dataset.shown = 'true'
        }
        if (
            typeof IntersectionObserver === 'undefined' ||
            window.matchMedia('(prefers-reduced-motion: reduce)').matches
        ) {
            show()
            return
        }
        const observer = new IntersectionObserver(
            ([entry]) => {
                if (entry?.isIntersecting) {
                    show()
                    observer.disconnect()
                }
            },
            { threshold: 0.12, rootMargin: '0px 0px -8% 0px' },
        )
        observer.observe(node)
        return () => observer.disconnect()
    }, [])

    return (
        <div
            ref={ref}
            data-shown="false"
            style={{ transitionDelay: `${delay}ms` }}
            className={classNames(
                'transition-[opacity,transform,filter] duration-700 ease-out motion-reduce:transition-none',
                'translate-y-6 opacity-0 blur-[6px] data-[shown=true]:translate-y-0 data-[shown=true]:opacity-100 data-[shown=true]:blur-0',
                className,
            )}
        >
            {children}
        </div>
    )
}
