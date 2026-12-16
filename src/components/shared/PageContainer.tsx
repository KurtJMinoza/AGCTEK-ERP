import classNames from '@/utils/classNames'
import type { ReactNode, Ref } from 'react'

/**
 * Lightweight content wrapper for module pages.
 * App shell containment already comes from `components/template/PageContainer`
 * via route `meta.pageContainerType` — do not nest another Container here.
 */
type PageContainerProps = {
    children: ReactNode
    className?: string
    ref?: Ref<HTMLDivElement>
}

const PageContainer = ({ children, className, ref }: PageContainerProps) => {
    return (
        <div ref={ref} className={classNames('h-full', className)}>
            {children}
        </div>
    )
}

export default PageContainer
