'use client'

import { useMemo, useState } from 'react'
import { Search } from 'lucide-react'
import Checkbox from '@/components/ui/Checkbox'
import classNames from '@/utils/classNames'
import { CompanyLogo } from '../marketplaceUi'

export type FilterOption = {
    value: string
    label: string
    count: number
    /** MM company logo, when the option represents a company. */
    logoUrl?: string | null
}

type MarketplaceFiltersProps = {
    companies: FilterOption[]
    categories: FilterOption[]
    selectedCompanies: string[]
    selectedCategories: string[]
    onCompaniesChange: (values: string[]) => void
    onCategoriesChange: (values: string[]) => void
    onReset: () => void
}

/** Long category lists stay compact until the shopper asks for the rest. */
const COLLAPSED_LIMIT = 8

type FilterSectionProps = {
    title: string
    options: FilterOption[]
    selected: string[]
    onChange: (values: string[]) => void
    emptyText: string
    /** Adds a small search field when there are more options than the limit. */
    searchable?: boolean
}

const FilterSection = ({
    title,
    options,
    selected,
    onChange,
    emptyText,
    searchable = false,
}: FilterSectionProps) => {
    const [query, setQuery] = useState('')
    const [expanded, setExpanded] = useState(false)

    const matching = useMemo(() => {
        const term = query.trim().toLowerCase()
        return term
            ? options.filter((option) =>
                  option.label.toLowerCase().includes(term),
              )
            : options
    }, [options, query])

    const showingAll = expanded || query.trim().length > 0
    const visible = showingAll ? matching : matching.slice(0, COLLAPSED_LIMIT)
    const hiddenCount = matching.length - visible.length

    return (
        <section className="border-b border-gray-100 pb-5 last:border-b-0 last:pb-0">
            <h3 className="mb-3 text-[13px] font-semibold text-gray-900">
                {title}
            </h3>

            {searchable && options.length > COLLAPSED_LIMIT ? (
                <div className="relative mb-2">
                    <Search
                        aria-hidden
                        className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-gray-400"
                    />
                    <input
                        type="search"
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                        aria-label={`Search ${title.toLowerCase()}`}
                        placeholder="Search categories"
                        className="w-full rounded-md border border-gray-200 bg-white py-1.5 pl-8 pr-2.5 text-xs text-gray-700 placeholder:text-gray-400 focus:border-shop-400 focus:outline-none focus:ring-1 focus:ring-shop-200"
                    />
                </div>
            ) : null}

            {options.length === 0 ? (
                <p className="text-xs leading-relaxed text-gray-400">
                    {emptyText}
                </p>
            ) : matching.length === 0 ? (
                <p className="text-xs text-gray-400">No matches found.</p>
            ) : (
                <Checkbox.Group
                    vertical
                    value={selected}
                    className="gap-0.5"
                    checkboxClass="text-shop-600"
                    onChange={(values) => onChange(values.map(String))}
                >
                    {visible.map((option) => {
                        const active = selected.includes(option.value)
                        const logoUrl = searchable
                            ? ''
                            : option.logoUrl?.trim() ?? ''
                        return (
                            <Checkbox
                                key={option.value}
                                value={option.value}
                                className={classNames(
                                    '!flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 transition-colors hover:!bg-gray-50',
                                    active && '!bg-shop-50/60',
                                )}
                            >
                                <span className="flex min-w-0 flex-1 items-center gap-2">
                                    {logoUrl ? (
                                        <CompanyLogo
                                            company={{
                                                name: option.label,
                                                logoUrl,
                                            }}
                                            size={18}
                                        />
                                    ) : null}
                                    <span
                                        className={classNames(
                                            'truncate text-[13px]',
                                            active
                                                ? 'font-medium text-shop-800'
                                                : 'text-gray-600',
                                        )}
                                    >
                                        {option.label}
                                    </span>
                                </span>
                                <span className="shrink-0 text-[11px] tabular-nums text-gray-400">
                                    {option.count}
                                </span>
                            </Checkbox>
                        )
                    })}
                </Checkbox.Group>
            )}

            {!query.trim() && hiddenCount > 0 ? (
                <button
                    type="button"
                    onClick={() => setExpanded(true)}
                    className="mt-2 text-xs font-medium text-shop-600 hover:text-shop-800 focus:outline-none focus-visible:underline"
                >
                    Show {hiddenCount} more
                </button>
            ) : null}
            {!query.trim() && expanded && matching.length > COLLAPSED_LIMIT ? (
                <button
                    type="button"
                    onClick={() => setExpanded(false)}
                    className="mt-2 text-xs font-medium text-gray-500 hover:text-gray-700 focus:outline-none focus-visible:underline"
                >
                    Show less
                </button>
            ) : null}
        </section>
    )
}

/** Left-hand marketplace filters. Nothing ticked in a section means "all". */
const MarketplaceFilters = ({
    companies,
    categories,
    selectedCompanies,
    selectedCategories,
    onCompaniesChange,
    onCategoriesChange,
    onReset,
}: MarketplaceFiltersProps) => {
    const activeCount = selectedCompanies.length + selectedCategories.length

    return (
        <div className="flex flex-col gap-5 px-4 py-4">
            <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-gray-900">Filters</h2>
                {activeCount > 0 ? (
                    <button
                        type="button"
                        onClick={onReset}
                        className="text-xs font-medium text-gray-500 hover:text-shop-700 focus:outline-none focus-visible:underline"
                    >
                        Clear all
                    </button>
                ) : null}
            </div>

            <FilterSection
                title="Shop by Company"
                options={companies}
                selected={selectedCompanies}
                onChange={onCompaniesChange}
                emptyText="No companies have published products yet."
            />
            <FilterSection
                title="Category"
                options={categories}
                selected={selectedCategories}
                onChange={onCategoriesChange}
                emptyText="No categories for the current company and store filters."
                searchable
            />
        </div>
    )
}

export default MarketplaceFilters
