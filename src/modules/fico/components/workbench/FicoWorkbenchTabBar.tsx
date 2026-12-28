'use client'

import type { KeyboardEvent, ReactNode } from 'react'
import { components } from 'react-select'
import Select from '@/components/ui/Select'
import Tabs from '@/components/ui/Tabs'
import classNames from '@/utils/classNames'

export type FicoWorkbenchTab = {
    value: string
    label: string
    icon?: ReactNode
}

type Props = {
    value: string
    onChange: (value: string) => void
    tabs: FicoWorkbenchTab[]
    actions?: ReactNode
    className?: string
    /** Give the actions a separate row and use a labelled picker on narrow panels. */
    responsiveLabel?: string
}

// Only the current view is a tab stop. Arrow keys move within the list.
function handleTabKey(event: KeyboardEvent<HTMLDivElement>) {
    const target = event.currentTarget
    const list = target.closest('[role="tablist"]')
    if (!list) return
    const items = Array.from(list.querySelectorAll<HTMLElement>('[role="tab"]'))
    const index = items.indexOf(target)
    const next = {
        ArrowLeft: (index + items.length - 1) % items.length,
        ArrowRight: (index + 1) % items.length,
        Home: 0,
        End: items.length - 1,
        Enter: index,
        ' ': index,
    }[event.key]
    if (next === undefined) return
    event.preventDefault()
    items[next].focus()
    items[next].click()
}

export default function FicoWorkbenchTabBar({
    value,
    onChange,
    tabs,
    actions,
    className,
    responsiveLabel,
}: Props) {
    if (responsiveLabel) {
        return (
            <div className={classNames('@container', className)}>
                {actions}
                <div className="mt-3 @min-[58rem]:hidden">
                    <Select<FicoWorkbenchTab>
                        aria-label={responsiveLabel}
                        size="sm"
                        isSearchable={false}
                        menuPlacement="auto"
                        maxMenuHeight={380}
                        components={{ Option: components.Option }}
                        styles={{ option: () => ({}) }}
                        classNames={{
                            option: ({ isSelected, isFocused }) =>
                                classNames(
                                    'select-option',
                                    isSelected && 'bg-primary-subtle text-primary-deep dark:text-blue-300',
                                    isFocused && 'ring-2 ring-inset ring-primary',
                                ),
                        }}
                        options={tabs}
                        value={tabs.find((tab) => tab.value === value) ?? null}
                        onChange={(tab) => tab && onChange(tab.value)}
                        formatOptionLabel={(tab) => (
                            <span className="flex items-center gap-2 whitespace-normal">
                                <span aria-hidden className="shrink-0 text-lg text-primary">{tab.icon}</span>
                                {tab.label}
                            </span>
                        )}
                    />
                </div>
                <div className="mt-3 hidden @min-[58rem]:block">
                    <Tabs value={value} onChange={onChange} variant="underline">
                        <Tabs.TabList
                            aria-label={responsiveLabel}
                            className="[&_.tab-nav-icon]:hidden @min-[72rem]:[&_.tab-nav-icon]:block"
                        >
                            {tabs.map((tab) => (
                                <Tabs.TabNav
                                    key={tab.value}
                                    {...{
                                        value: tab.value,
                                        icon: tab.icon,
                                        tabIndex: value === tab.value ? 0 : -1,
                                        onKeyDown: handleTabKey,
                                    }}
                                    className="flex-auto shrink-0 whitespace-nowrap rounded-t-lg !px-2 !py-3 text-[13px] !font-semibold hover:bg-gray-50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary aria-selected:!border-primary aria-selected:bg-primary-subtle aria-selected:!text-primary-deep dark:hover:bg-gray-800 dark:aria-selected:!text-blue-300"
                                >
                                    {tab.label}
                                </Tabs.TabNav>
                            ))}
                        </Tabs.TabList>
                    </Tabs>
                </div>
            </div>
        )
    }

    return (
        <div
            className={classNames(
                'flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between',
                className,
            )}
        >
            <Tabs value={value} onChange={onChange} variant="pill" className="min-w-0">
                <Tabs.TabList className="inline-flex max-w-full flex-wrap gap-1">
                    {tabs.map((tab) => (
                        <Tabs.TabNav key={tab.value} value={tab.value}>
                            {tab.label}
                        </Tabs.TabNav>
                    ))}
                </Tabs.TabList>
            </Tabs>
            {actions ? <div className="flex shrink-0 flex-wrap gap-2">{actions}</div> : null}
        </div>
    )
}
