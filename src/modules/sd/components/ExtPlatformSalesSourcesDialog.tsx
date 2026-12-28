'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import {
    HiOutlineCalculator,
    HiOutlineCog,
    HiOutlineCurrencyDollar,
    HiOutlinePencil,
    HiOutlinePlus,
    HiOutlineSearch,
    HiOutlineTag,
    HiOutlineTrash,
} from 'react-icons/hi'
import ConfirmDialog from '@/components/shared/ConfirmDialog'
import FormDialog from '@/components/shared/FormDialog'
import Button from '@/components/ui/Button'
import Input from '@/components/ui/Input'
import Pagination from '@/components/ui/Pagination'
import Select from '@/components/ui/Select'
import Notification from '@/components/ui/Notification'
import toast from '@/components/ui/toast'
import { orgService } from '@/modules/mm/material-master/services/referenceService'
import { ficoAccountDeterminationRuleService } from '@/modules/fico/services/accountDeterminationService'
import type { FicoDeterminationEligibleGlAccount } from '@/modules/fico/accountDeterminationTypes'
import { isExternalPlatformSource, SourceIcon } from './extPlatformUi'
import { listProducts } from '../services/productCatalogService'
import {
    bulkSaveExternalPlatformFeeRules,
    bulkSaveExternalPlatformShopPrices,
    deleteExternalPlatformFeeRule,
    deleteExternalPlatformShopPrice,
    fetchExternalPlatformFeeRules,
    previewExternalPlatformFees,
    fetchExternalPlatformShopPrices,
    fetchExternalPlatformShops,
    fetchSalesSources,
} from '../services/extPlatformService'
import type {
    ExternalPlatformFeeRule,
    ExternalPlatformShop,
    ExternalPlatformShopPrice,
    SalesSource,
} from '../types/extPlatform'

type Company = {
    id: string
    code: string
    name: string
    logoUrl?: string | null
}
type Product = {
    id: string
    sku: string
    name: string
    price: number | null
    category?: string
    variants?: Array<{ id: string; name: string; sku: string; price: number | null }>
}
type FeeDraft = {
    previewAmount: string
    companyId: string
    glAccountId: string
    offsetAccountId: string
    productId?: string
    code: string
    name: string
    classification: string
    calculationMethod: string
    calculationBasis: string
    applicationScope: string
    rate: string
    fixedAmount: string
    recognitionPolicy: string
    recognitionMode: string
    settlementDeductible: boolean
    validFrom: string
    validTo?: string | null
    isActive: boolean
}
type FeeErrors = Partial<
    Record<
        | 'code'
        | 'name'
        | 'rate'
        | 'fixedAmount'
        | 'validFrom'
        | 'validTo'
        | 'companyId'
        | 'glAccountId'
        | 'offsetAccountId'
        | 'productId',
        string
    >
>
type ShopPriceDraft = {
    companyId: string
    productId: string
    variantId: string
    price: string
    validFrom: string
}
type ShopFeePreview = {
    total: number
    expectedSettlement: number
    breakdown: Array<{ code: string; name: string; estimatedAmount: number | string }>
}
const today = () => {
    const date = new Date()
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}
const blankFee = (): FeeDraft => ({
    previewAmount: '1550',
    companyId: '',
    glAccountId: '',
    offsetAccountId: '',
    productId: '',
    code: '',
    name: '',
    classification: 'COMMISSION',
    calculationMethod: 'PERCENTAGE',
    calculationBasis: 'DISCOUNTED_AMOUNT',
    applicationScope: 'PER_ITEM',
    rate: '0',
    fixedAmount: '0',
    recognitionPolicy: 'AT_SETTLEMENT',
    recognitionMode: 'ESTIMATED',
    settlementDeductible: true,
    validFrom: today(),
    isActive: true,
})
const blankShopPrice = (): ShopPriceDraft => ({
    companyId: '',
    productId: '',
    variantId: '',
    price: '',
    validFrom: today(),
})
const FEE_NAME_OPTIONS = [
    'Commission Fee',
    'Transaction Fee',
    'Service Fee',
    'Payment Processing Fee',
    'Shipping Fee',
    'Affiliate Commission',
    'Advertising Fee',
    'Platform Fee',
    'Withholding Tax',
    'Custom Fee',
]
const shopForCompany = (
    shops: Record<string, ExternalPlatformShop[]>,
    sourceId: string,
    companyId: string,
) => (shops[sourceId] ?? []).find((shop) => shop.companyId === companyId)
const asNumber = (value: string) => Number(value || 0)
const previewFeeAmounts = (fee: FeeDraft, previewSellingPrice = asNumber(fee.previewAmount)) => {
    const calculationBase = fee.calculationBasis === 'QUANTITY'
        ? 1
        : fee.calculationBasis === 'PREVIOUS_FEES'
          ? 0
          : previewSellingPrice
    const base = fee.calculationMethod === 'PERCENTAGE'
        ? calculationBase * asNumber(fee.rate) / 100
        : asNumber(fee.fixedAmount)
    return { calculationBase, base, tax: 0, total: base, expense: base }
}
const humanizeCode = (value: string) =>
    value
        .toLowerCase()
        .split('_')
        .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
        .join(' ')

const LIST_PAGE_SIZE_OPTIONS = [10, 25, 50]

function SearchablePaginationControls({
    label,
    search,
    onSearchChange,
    placeholder,
    total,
    page,
    pageSize,
    onPageChange,
    onPageSizeChange,
}: {
    label: string
    search: string
    onSearchChange: (value: string) => void
    placeholder: string
    total: number
    page: number
    pageSize: number
    onPageChange: (value: number) => void
    onPageSizeChange: (value: number) => void
}) {
    const pageCount = Math.max(1, Math.ceil(total / pageSize))
    const currentPage = Math.min(page, pageCount)
    const first = total === 0 ? 0 : (currentPage - 1) * pageSize + 1
    const last = Math.min(currentPage * pageSize, total)

    return (
        <div className="mb-3 flex flex-col gap-3 rounded-lg border border-gray-200 bg-gray-50/70 p-3 dark:border-gray-700 dark:bg-gray-900/30 sm:flex-row sm:items-center sm:justify-between">
            <Input
                className="sm:max-w-md"
                prefix={<HiOutlineSearch className="text-base" />}
                aria-label={label}
                placeholder={placeholder}
                value={search}
                onChange={(event) => onSearchChange(event.target.value)}
            />
            <div className="flex flex-wrap items-center justify-between gap-3 sm:justify-end">
                <label className="flex items-center gap-2 text-xs text-gray-500">
                    Rows
                    <select
                        aria-label={`${label} rows per page`}
                        className="rounded-md border border-gray-300 bg-white px-2 py-1.5 text-xs text-gray-700 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-200"
                        value={pageSize}
                        onChange={(event) => onPageSizeChange(Number(event.target.value))}
                    >
                        {LIST_PAGE_SIZE_OPTIONS.map((size) => (
                            <option key={size} value={size}>{size}</option>
                        ))}
                    </select>
                </label>
                <span className="text-xs tabular-nums text-gray-500">
                    {first}–{last} of {total}
                </span>
                {total > pageSize ? (
                    <Pagination
                        currentPage={currentPage}
                        pageSize={pageSize}
                        total={total}
                        onChange={onPageChange}
                    />
                ) : null}
            </div>
        </div>
    )
}

const feeClassificationForName = (name: string) => {
    const normalized = name.toLowerCase()
    if (normalized.includes('withholding')) return 'WITHHOLDING_TAX'
    if (normalized.includes('vat')) return 'VAT_ON_PLATFORM_FEE'
    if (normalized.includes('commission')) return normalized.includes('affiliate') ? 'AFFILIATE_COMMISSION' : 'COMMISSION'
    if (normalized.includes('transaction')) return 'TRANSACTION_FEE'
    if (normalized.includes('service')) return 'SERVICE_FEE'
    if (normalized.includes('payment')) return 'PAYMENT_PROCESSING_FEE'
    if (normalized.includes('shipping')) return 'SHIPPING_FEE'
    if (normalized.includes('advertising')) return 'PROMOTIONAL_FEE'
    return 'OTHER'
}

const validateFeeDraft = (fee: FeeDraft): FeeErrors => {
    const errors: FeeErrors = {}
    if (!fee.name.trim()) errors.name = 'Fee name is required.'
    if (!fee.validFrom) errors.validFrom = 'Choose an effective start date.'
    if (!fee.companyId) errors.companyId = 'Choose a company for this fee rule.'
    if (!fee.glAccountId) errors.glAccountId = 'Choose the fee debit G/L account.'
    if (!fee.offsetAccountId) errors.offsetAccountId = 'Choose the fee credit / clearing G/L account.'
    if (!fee.productId) errors.productId = 'Choose a product.'
    if (fee.validTo && fee.validFrom && fee.validTo < fee.validFrom) {
        errors.validTo = 'End date must be on or after the start date.'
    }
    if (fee.calculationMethod === 'PERCENTAGE') {
        if (!fee.rate.trim()) errors.rate = 'Enter a percentage rate.'
        else if (asNumber(fee.rate) < 0 || asNumber(fee.rate) > 100) {
            errors.rate = 'Rate must be between 0 and 100.'
        }
    } else {
        if (!fee.fixedAmount.trim())
            errors.fixedAmount = 'Enter a fixed amount.'
        else if (asNumber(fee.fixedAmount) < 0) {
            errors.fixedAmount = 'Amount cannot be negative.'
        }
    }
    return errors
}

type DropdownOption = { value: string; label: string }

function Field({
    label,
    error,
    hint,
    className = '',
    children,
}: {
    label: string
    error?: string
    hint?: string
    className?: string
    children: React.ReactNode
}) {
    return (
        <label
            className={`block min-w-0 text-xs font-medium text-gray-600 dark:text-gray-300 ${className}`}
        >
            <span className="mb-1 block">{label}</span>
            {children}
            {hint && !error ? (
                <span className="mt-1 block text-[11px] font-normal text-gray-400">
                    {hint}
                </span>
            ) : null}
            {error ? (
                <span className="mt-1 block text-[11px] font-normal text-red-600">
                    {error}
                </span>
            ) : null}
        </label>
    )
}

function PlatformDropdown({
    label,
    value,
    options,
    onChange,
    className = '',
    disabled = false,
    error,
    hint,
}: {
    label: string
    value: string
    options: DropdownOption[]
    onChange: (value: string) => void
    className?: string
    disabled?: boolean
    error?: string
    hint?: string
}) {
    return (
        <Field label={label} error={error} hint={hint} className={className}>
            <Select
                size="sm"
                isDisabled={disabled}
                invalid={Boolean(error)}
                options={options}
                value={options.find((option) => option.value === value) ?? null}
                onChange={(option) => onChange(option?.value ?? '')}
            />
        </Field>
    )
}

function TextField({
    label,
    value,
    onChange,
    className = '',
    error,
    hint,
    placeholder,
    type = 'text',
    min,
    step,
    disabled = false,
}: {
    label: string
    value: string
    onChange: (value: string) => void
    className?: string
    error?: string
    hint?: string
    placeholder?: string
    type?: 'text' | 'number' | 'date'
    min?: number | string
    step?: number | string
    disabled?: boolean
}) {
    return (
        <Field label={label} error={error} hint={hint} className={className}>
            <Input
                size="sm"
                type={type}
                value={value}
                placeholder={placeholder}
                min={min}
                step={step}
                disabled={disabled}
                invalid={Boolean(error)}
                onChange={(event) => onChange(event.target.value)}
            />
        </Field>
    )
}

type Props = {
    isOpen: boolean
    onClose: () => void
    onSaved?: (sources: SalesSource[]) => void
}

export default function ExtPlatformSalesSourcesDialog({
    isOpen,
    onClose,
    onSaved,
}: Props) {
    const [sources, setSources] = useState<SalesSource[]>([])
    const [companies, setCompanies] = useState<Company[]>([])
    const [products, setProducts] = useState<Product[]>([])
    const [shops, setShops] = useState<Record<string, ExternalPlatformShop[]>>(
        {},
    )
    const [fees, setFees] = useState<Record<string, ExternalPlatformFeeRule[]>>(
        {},
    )
    const [shopPrices, setShopPrices] = useState<
        Record<string, ExternalPlatformShopPrice[]>
    >({})
    const [shopPriceSearch, setShopPriceSearch] = useState<Record<string, string>>({})
    const [shopPricePage, setShopPricePage] = useState<Record<string, number>>({})
    const [shopPricePageSize, setShopPricePageSize] = useState<Record<string, number>>({})
    const [feeRuleSearch, setFeeRuleSearch] = useState<Record<string, string>>({})
    const [feeRulePage, setFeeRulePage] = useState<Record<string, number>>({})
    const [feeRulePageSize, setFeeRulePageSize] = useState<Record<string, number>>({})
    const [feeDraft, setFeeDraft] = useState<Record<string, FeeDraft[]>>({})
    const [feeErrors, setFeeErrors] = useState<Record<string, FeeErrors[]>>({})
    const [shopPriceDraft, setShopPriceDraft] = useState<
        Record<string, ShopPriceDraft>
    >({})
    const [shopFeePreview, setShopFeePreview] = useState<Record<string, ShopFeePreview | null>>({})
    const [loading, setLoading] = useState(false)
    const [saving, setSaving] = useState<string | null>(null)
    const [deletingShopPrice, setDeletingShopPrice] =
        useState<ExternalPlatformShopPrice | null>(null)
    const [deletingFeeRule, setDeletingFeeRule] =
        useState<ExternalPlatformFeeRule | null>(null)
    const [deleting, setDeleting] = useState(false)
    const [activeSourceId, setActiveSourceId] = useState('')
    const [activeFeeIndex, setActiveFeeIndex] = useState(0)
    const [activeSection, setActiveSection] = useState<'shop-prices' | 'fees'>('shop-prices')
    const [feeGlAccounts, setFeeGlAccounts] = useState<FicoDeterminationEligibleGlAccount[]>([])
    const [feeGlLoading, setFeeGlLoading] = useState(false)

    const selectedFeeCompanyId = feeDraft[activeSourceId]?.[0]?.companyId ?? ''
    useEffect(() => {
        if (!isOpen || !selectedFeeCompanyId) {
            setFeeGlAccounts([])
            return
        }
        let current = true
        setFeeGlLoading(true)
        Promise.all(
            (['ASSET', 'LIABILITY', 'EXPENSE'] as const).map((accountType) =>
                ficoAccountDeterminationRuleService.eligibleGlAccounts({
                    companyId: selectedFeeCompanyId,
                    accountType,
                }),
            ),
        )
            .then((accountGroups) => {
                if (!current) return
                setFeeGlAccounts(accountGroups.flat().filter((account) =>
                    account.status === 'ACTIVE' && account.companyAssignment && account.postingEligible,
                ))
            })
            .catch(() => {
                if (current) setFeeGlAccounts([])
            })
            .finally(() => {
                if (current) setFeeGlLoading(false)
            })
        return () => { current = false }
    }, [isOpen, selectedFeeCompanyId])

    const load = useCallback(async () => {
        setLoading(true)
        try {
            const [allSources, companyRows, productRows] = await Promise.all([
                fetchSalesSources(),
                orgService.companies(),
                listProducts({ activeOnly: true }),
            ])
            const active = allSources.filter(
                (source) => source.isActive && isExternalPlatformSource(source),
            )
            const [shopRows, feeRows] = await Promise.all([
                fetchExternalPlatformShops(),
                Promise.all(
                    active.map((source) =>
                        fetchExternalPlatformFeeRules({
                            salesSourceId: source.id,
                        }),
                    ),
                ),
            ])
            const typedCompanies = companyRows as Company[]
            const pricesBySource = await Promise.all(active.map(async (source) => ({
                sourceId: source.id,
                prices: (await Promise.all(typedCompanies.map((company) =>
                    fetchExternalPlatformShopPrices({ salesSourceId: source.id, companyId: company.id }),
                ))).flat(),
            })))
            setSources(active)
            onSaved?.(active)
            setActiveSourceId((current) =>
                current && active.some((source) => source.id === current)
                    ? current
                    : (active[0]?.id ?? ''),
            )
            setCompanies(typedCompanies)
            setProducts(
                productRows.map((product) => ({
                    id: product.id,
                    sku: product.sku,
                    name: product.name,
                    price: product.price,
                    category: product.category,
                })),
            )
            setShops(
                Object.fromEntries(
                    active.map((source) => [
                        source.id,
                        shopRows.filter(
                            (shop) => shop.salesSourceId === source.id,
                        ),
                    ]),
                ),
            )
            setFees(
                Object.fromEntries(
                    active.map((source, index) => [source.id, feeRows[index]]),
                ),
            )
            setShopPrices(
                Object.fromEntries(
                    active.map((source) => [
                        source.id,
                        pricesBySource.find(({ sourceId }) => sourceId === source.id)?.prices ?? [],
                    ]),
                ),
            )
            setFeeDraft(
                Object.fromEntries(
                    active.map((source) => [source.id, [blankFee()]]),
                ),
            )
            setFeeErrors(Object.fromEntries(active.map((source) => [source.id, [{}]])))
            setActiveFeeIndex(0)
            setShopPriceDraft(
                Object.fromEntries(
                    active.map((source) => [source.id, blankShopPrice()]),
                ),
            )
        } catch (error) {
            toast.push(
                <Notification
                    type="danger"
                    title="Unable to load configuration"
                >
                    {error instanceof Error
                        ? error.message
                        : 'Please try again.'}
                </Notification>,
            )
        } finally {
            setLoading(false)
        }
    }, [onSaved])

    useEffect(() => {
        if (isOpen) void load()
    }, [isOpen, load])

    const addShopPrice = async (source: SalesSource) => {
        const value = shopPriceDraft[source.id]
        if (!value?.companyId || !value?.productId || !value.price) {
            toast.push(
                <Notification type="danger" title="Platform price not saved">
                    Choose a company, product, and selling price.
                </Notification>,
            )
            return
        }
        setSaving(`${source.id}:shop-price`)
        try {
            const saved = await bulkSaveExternalPlatformShopPrices({
                salesSourceId: source.id,
                companyId: value.companyId,
                validFrom: value.validFrom,
                items: [
                    {
                        productId: value.productId,
                        variantId: value.variantId || undefined,
                        price: asNumber(value.price),
                    },
                ],
            })
            const savedPrice = saved.data[0]
            if (savedPrice) {
                setShopPrices((current) => ({
                    ...current,
                    [source.id]: [
                        ...(current[source.id] ?? []).filter(
                            (price) => price.id !== savedPrice.id,
                        ),
                        savedPrice,
                    ],
                }))
            }
            setShopPriceDraft((current) => ({
                ...current,
                [source.id]: {
                    ...blankShopPrice(),
                    companyId: value.companyId,
                    validFrom: value.validFrom,
                },
            }))
            toast.push(
                <Notification type="success" title="Platform price saved">
                    The product price will apply to this platform and company.
                </Notification>,
            )
        } catch (error) {
            toast.push(
                <Notification type="danger" title="Price not saved">
                    {error instanceof Error
                        ? error.message
                        : 'Unable to save platform price.'}
                </Notification>,
            )
        } finally {
            setSaving(null)
        }
    }

    const addFee = async (source: SalesSource) => {
        const values = feeDraft[source.id] ?? []
        if (!values.length) return
        const errors = values.map((value) => validateFeeDraft(value))
        setFeeErrors((current) => ({ ...current, [source.id]: errors }))
        if (errors.some((row) => Object.keys(row).length > 0)) return
        setSaving(`${source.id}:fee`)
        try {
            const occupiedCodes = new Set(
                (fees[source.id] ?? [])
                    .filter((existing) => existing.productId === values[0].productId && existing.companyId === values[0].companyId)
                    .map((existing) => existing.code.toUpperCase()),
            )
            const submittedCodes = new Set<string>()
            const saved = await bulkSaveExternalPlatformFeeRules({
                salesSourceId: source.id,
                companyId: values[0].companyId || undefined,
                items: values.map((value, index) => {
                    const classification = value.classification || feeClassificationForName(value.name)
                    const baseCode = value.code.trim() || (classification === 'OTHER'
                        ? value.name.normalize('NFKD').replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_|_$/g, '').toUpperCase()
                        : classification)
                    let code = baseCode.slice(0, 40) || `FEE_${index + 1}`
                    let suffix = 2
                    while (!value.code.trim() && (occupiedCodes.has(code) || submittedCodes.has(code))) {
                        const tail = `_${suffix++}`
                        code = `${baseCode.slice(0, 40 - tail.length)}${tail}`
                    }
                    submittedCodes.add(code.toUpperCase())
                    return {
                        code,
                        name: value.name,
                        classification,
                        companyId: value.companyId,
                        productId: value.productId,
                        glAccountId: value.glAccountId,
                        offsetDeterminationKey: 'PAYMENT_CLEARING',
                        offsetAccountId: value.offsetAccountId,
                        calculationMethod: value.calculationMethod,
                        rate: asNumber(value.rate),
                        fixedAmount: asNumber(value.fixedAmount),
                        validFrom: value.validFrom,
                        validTo: value.validTo || undefined,
                        isActive: value.isActive,
                        recognitionPolicy: 'AT_SETTLEMENT',
                        recognitionMode: 'ESTIMATED',
                        settlementDeductible: true,
                    }
                }),
            })
            setFees((current) => ({
                ...current,
                [source.id]: [
                    ...(current[source.id] ?? []).filter(
                        (fee) =>
                            !saved.data.some(
                                (savedFee) => savedFee.id === fee.id,
                            ),
                    ),
                    ...saved.data,
                ],
            }))
            setFeeDraft((current) => ({ ...current, [source.id]: [blankFee()] }))
            setFeeErrors((current) => ({ ...current, [source.id]: [{}] }))
            toast.push(
                <Notification type="success" title="Fee rules saved">
                    {saved.count} fee rules for the selected product will populate transaction previews and snapshots.
                </Notification>,
            )
        } catch (error) {
            toast.push(
                <Notification type="danger" title="Fee not saved">
                    {error instanceof Error
                        ? error.message
                        : 'Unable to save fee rule.'}
                </Notification>,
            )
        } finally {
            setSaving(null)
        }
    }

    const editFee = (source: SalesSource, item: ExternalPlatformFeeRule) => {
        const productId = item.productId ?? ''
        const companyId = item.companyId ?? ''
        setActiveFeeIndex(0)
        setFeeDraft((current) => ({
            ...current,
            [source.id]: [{
                ...blankFee(),
                productId,
                companyId,
                glAccountId: item.glAccountId ?? '',
                offsetAccountId: item.offsetAccountId ?? '',
                code: item.code,
                name: item.name,
                classification: item.classification,
                calculationMethod: item.calculationMethod,
                calculationBasis: item.calculationBasis ?? 'DISCOUNTED_AMOUNT',
                applicationScope: item.applicationScope ?? 'PER_ITEM',
                rate: String(item.rate ?? 0),
                fixedAmount: String(item.fixedAmount ?? 0),
                recognitionPolicy: item.recognitionPolicy ?? 'AT_SETTLEMENT',
                recognitionMode: 'ESTIMATED',
                settlementDeductible: item.settlementDeductible ?? true,
                validFrom: item.validFrom.slice(0, 10),
                validTo: item.validTo?.slice(0, 10) ?? null,
                isActive: item.isActive,
            }],
        }))
        setFeeErrors((current) => ({ ...current, [source.id]: [{}] }))
    }

    useEffect(() => {
        for (const source of sources) {
            const companyIds = [...new Set((shops[source.id] ?? []).map((shop) => shop.companyId))]
            if (companyIds.length === 1 && !feeDraft[source.id]?.[0]?.companyId) {
                const companyId = companyIds[0]
                setFeeDraft((current) => ({
                    ...current,
                    [source.id]: (current[source.id] ?? [blankFee()]).map((draft) => ({ ...draft, companyId })),
                }))
            }
        }
        // Source and shop data change only when this dialog reloads.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [shops, sources])

    useEffect(() => {
        let current = true
        const timer = setTimeout(() => {
            void Promise.all(sources.map(async (source) => {
                const draft = shopPriceDraft[source.id]
                const shop = draft?.companyId ? shopForCompany(shops, source.id, draft.companyId) : undefined
                if (!draft?.companyId || !draft?.productId || !draft.price || Number(draft.price) < 0) {
                    if (current) setShopFeePreview((previous) => ({ ...previous, [source.id]: null }))
                    return
                }
                const product = products.find((item) => item.id === draft.productId)
                try {
                    const result = await previewExternalPlatformFees({
                        salesSourceId: source.id,
                        shopId: shop?.id ?? '',
                        companyId: draft.companyId,
                        transactionDate: draft.validFrom,
                        lines: [{
                            productId: draft.productId,
                            productCategory: product?.category,
                            quantity: 1,
                            unitPrice: Number(draft.price),
                            lineSubtotal: Number(draft.price),
                            grossAmount: Number(draft.price),
                        }],
                    })
                    if (current) setShopFeePreview((previous) => ({ ...previous, [source.id]: { total: Number(result.total), expectedSettlement: Number(result.expectedSettlement), breakdown: result.breakdown } }))
                } catch {
                    if (current) setShopFeePreview((previous) => ({ ...previous, [source.id]: null }))
                }
            }))
        }, 350)
        return () => { current = false; clearTimeout(timer) }
    }, [products, shopPriceDraft, shops, sources])

    const removeShopPrice = async () => {
        if (!deletingShopPrice) return
        setDeleting(true)
        try {
            await deleteExternalPlatformShopPrice(deletingShopPrice.id)
            setShopPrices((current) =>
                Object.fromEntries(
                    Object.entries(current).map(([sourceId, prices]) => [
                        sourceId,
                        prices.filter(
                            (price) => price.id !== deletingShopPrice.id,
                        ),
                    ]),
                ),
            )
            toast.push(
                <Notification type="success" title="Platform price removed">
                    New external transactions will use the catalog SRP unless
                    another active rule applies.
                </Notification>,
            )
            setDeletingShopPrice(null)
        } catch (error) {
            toast.push(
                <Notification type="danger" title="Unable to remove price">
                    {error instanceof Error
                        ? error.message
                        : 'Please try again.'}
                </Notification>,
            )
        } finally {
            setDeleting(false)
        }
    }

    const removeFeeRule = async () => {
        if (!deletingFeeRule) return
        const sourceId = deletingFeeRule.salesSourceId
        const feeId = deletingFeeRule.id
        setDeleting(true)
        try {
            await deleteExternalPlatformFeeRule(feeId)
            setFees((current) => ({
                ...current,
                [sourceId]: (current[sourceId] ?? []).filter(
                    (fee) => fee.id !== feeId,
                ),
            }))
            toast.push(
                <Notification type="success" title="Fee rule removed">
                    {deletingFeeRule.code} is no longer applied to new external
                    platform transactions.
                </Notification>,
            )
            setDeletingFeeRule(null)
        } catch (error) {
            toast.push(
                <Notification type="danger" title="Unable to delete fee rule">
                    {error instanceof Error
                        ? error.message
                        : 'Please try again.'}
                </Notification>,
            )
        } finally {
            setDeleting(false)
        }
    }

    const companyOptions = useMemo(
        () =>
            companies.map((company) => ({
                value: company.id,
                label: `${company.code} - ${company.name}`,
            })),
        [companies],
    )
    const productOptions = useMemo(
        () =>
            products.map((product) => ({
                value: product.id,
                label: `${product.sku} - ${product.name}`,
            })),
        [products],
    )
    return (
        <>
            <FormDialog
                isOpen={isOpen}
                onClose={onClose}
                width={1180}
                icon={<HiOutlineCog />}
                title="External platform pricing & fees"
                description="Manage company-level external selling prices and marketplace fees."
                bodyClassName="bg-gray-50 dark:bg-gray-900/40"
                footer={null}
            >
                {loading ? (
                    <p className="py-10 text-center text-sm text-gray-500">
                        Loading platform configuration...
                    </p>
                ) : (
                    <div className="min-w-0 space-y-5">
                        <p className="text-xs text-gray-500">Configure prices and fees by platform. New transactions use the saved company rules.</p>
                        {sources.length > 0 && (
                            <div className="rounded-2xl border border-gray-200 bg-white p-3 shadow-sm dark:border-gray-700 dark:bg-gray-800/60 sm:p-4">
                                <div className="mb-3 flex flex-col gap-1 sm:flex-row sm:items-end sm:justify-between">
                                    <div>
                                        <p className="text-xs font-semibold uppercase tracking-wider text-gray-500">
                                            Configure a platform
                                        </p>
                                        <p className="mt-1 text-sm text-gray-600 dark:text-gray-300">
                                            Choose one platform to keep its
                                            pricing and fee forms focused.
                                        </p>
                                    </div>
                                    <span className="text-xs text-gray-400">
                                        {sources.length} active platform
                                        {sources.length === 1 ? '' : 's'}
                                    </span>
                                </div>
                                <div className="grid min-w-0 gap-2 sm:grid-cols-2 xl:grid-cols-4">
                                    {sources.map((item) => {
                                        const itemPrices =
                                            shopPrices[item.id] ?? []
                                        const itemFees = fees[item.id] ?? []
                                        const isSelected =
                                            item.id === activeSourceId
                                        return (
                                            <button
                                                key={item.id}
                                                type="button"
                                                aria-pressed={isSelected}
                                                onClick={() =>
                                                    setActiveSourceId(item.id)
                                                }
                                                className={`min-w-0 rounded-xl border p-3 text-left transition focus:outline-none focus:ring-2 focus:ring-primary/40 ${
                                                    isSelected
                                                        ? 'border-primary bg-primary/[0.06] shadow-sm'
                                                        : 'border-gray-200 bg-gray-50 hover:border-primary/50 hover:bg-white dark:border-gray-700 dark:bg-gray-900/40 dark:hover:bg-gray-800'
                                                }`}
                                            >
                                                <div className="flex min-w-0 items-start justify-between gap-2">
                                                    <div className="flex min-w-0 items-center gap-2">
                                                        <span
                                                            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${isSelected ? 'bg-white shadow-sm dark:bg-gray-800' : 'bg-white dark:bg-gray-800'}`}
                                                        >
                                                            <SourceIcon
                                                                code={item.code}
                                                                className="h-5 w-5"
                                                            />
                                                        </span>
                                                        <span className="min-w-0 truncate text-sm font-semibold heading-text">
                                                            {item.name}
                                                        </span>
                                                    </div>
                                                    <span
                                                        className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${isSelected ? 'bg-primary text-white' : 'bg-gray-200 text-gray-600 dark:bg-gray-700 dark:text-gray-300'}`}
                                                    >
                                                        {isSelected
                                                            ? 'Selected'
                                                            : 'Open'}
                                                    </span>
                                                </div>
                                                <p className="mt-2 truncate pl-11 text-[11px] font-medium uppercase tracking-wide text-gray-500">
                                                    {item.code} - external sales
                                                </p>
                                                <div className="mt-3 grid grid-cols-2 gap-2 border-t border-gray-200/70 pt-2 text-[11px] text-gray-500 dark:border-gray-700"><span><strong className="block text-sm text-gray-800 dark:text-gray-100">{itemPrices.length}</strong>price rules</span><span><strong className="block text-sm text-gray-800 dark:text-gray-100">{itemFees.length}</strong>fee rules</span></div>
                                            </button>
                                        )
                                    })}
                                </div>
                            </div>
                        )}
                        {sources
                            .filter((source) => source.id === activeSourceId)
                            .map((source) => {
                                const sourcePrices = shopPrices[source.id] ?? []
                                const sourceFees = fees[source.id] ?? []
                                const priceQuery = (shopPriceSearch[source.id] ?? '').trim().toLowerCase()
                                const feeQuery = (feeRuleSearch[source.id] ?? '').trim().toLowerCase()
                                const filteredPrices = sourcePrices.filter((price) =>
                                    !priceQuery || [
                                        price.product?.sku,
                                        price.product?.name,
                                        price.variant?.sku,
                                        price.variant?.variantName,
                                        price.shop?.name,
                                        companies.find((company) => company.id === price.companyId)?.name,
                                        price.price,
                                        price.validFrom,
                                        price.validTo,
                                    ].some((value) => String(value ?? '').toLowerCase().includes(priceQuery)),
                                )
                                const filteredFeeRules = sourceFees.filter((item) =>
                                    !feeQuery || [
                                        item.code,
                                        item.name,
                                        item.classification,
                                        item.applicationScope,
                                        item.product?.sku,
                                        item.product?.name,
                                        item.productCategory,
                                        item.rate,
                                        item.fixedAmount,
                                        item.glAccountCode,
                                        item.glAccount?.accountCode,
                                        item.glAccount?.accountName,
                                        item.offsetAccount?.accountCode,
                                        item.offsetAccount?.accountName,
                                        item.offsetDeterminationKey,
                                        item.taxTreatment,
                                        item.taxCode?.code,
                                        item.validFrom,
                                        item.validTo,
                                    ].some((value) => String(value ?? '').toLowerCase().includes(feeQuery)),
                                )
                                const pricePageSize = shopPricePageSize[source.id] ?? 10
                                const feePageSize = feeRulePageSize[source.id] ?? 10
                                const pricePageCount = Math.max(1, Math.ceil(filteredPrices.length / pricePageSize))
                                const feePageCount = Math.max(1, Math.ceil(filteredFeeRules.length / feePageSize))
                                const currentPricePage = Math.min(shopPricePage[source.id] ?? 1, pricePageCount)
                                const currentFeePage = Math.min(feeRulePage[source.id] ?? 1, feePageCount)
                                const visiblePrices = filteredPrices.slice((currentPricePage - 1) * pricePageSize, currentPricePage * pricePageSize)
                                const visibleFeeRules = filteredFeeRules.slice((currentFeePage - 1) * feePageSize, currentFeePage * feePageSize)
                                const feeRows = feeDraft[source.id] ?? [blankFee()]
                                const feeIndex = Math.min(activeFeeIndex, Math.max(feeRows.length - 1, 0))
                                const fee = feeRows[feeIndex] ?? blankFee()
                                const shopPrice =
                                    shopPriceDraft[source.id] ??
                                    blankShopPrice()
                                const feeErrorRows = feeErrors[source.id] ?? []
                                const currentFeeErrors = feeErrorRows[feeIndex] ?? {}
                                const hasFeeErrors = feeErrorRows.some((errors) => Object.keys(errors).length > 0)
                                const selectedPreviewProduct = products.find((product) => product.id === fee.productId)
                                const previewToday = today()
                                const applicablePriceRows = (shopPrices[source.id] ?? [])
                                    .filter((price) => price.isActive && price.companyId === fee.companyId && price.productId === fee.productId && price.validFrom.slice(0, 10) <= previewToday && (!price.validTo || price.validTo.slice(0, 10) >= previewToday) && price.shopId === null)
                                    .sort((a, b) => b.validFrom.localeCompare(a.validFrom))
                                const applicablePrice = applicablePriceRows[0]
                                const previewSellingPrice = applicablePrice
                                    ? asNumber(String(applicablePrice.price))
                                    : selectedPreviewProduct?.price ?? asNumber(fee.previewAmount)
                                const previewPriceSource = applicablePrice
                                    ? applicablePrice.shopId ? 'Connected shop price' : 'Company marketplace price'
                                    : selectedPreviewProduct?.price != null ? 'Catalog SRP' : 'Sample selling price'
                                const feePreview = previewFeeAmounts(fee, previewSellingPrice)
                                const accountPurposeName = (account: FicoDeterminationEligibleGlAccount) =>
                                    `${account.accountName} ${account.accountGroupCode}`
                                const feeDebitAccounts = feeGlAccounts.filter((account) => {
                                    const allowedType = ['WITHHOLDING_TAX', 'VAT_ON_PLATFORM_FEE'].includes(fee.classification) ? 'ASSET' : 'EXPENSE'
                                    return account.accountType.toUpperCase() === allowedType &&
                                        !(allowedType === 'EXPENSE' && /cost.of.goods|inventory|shrinkage|write.off/i.test(accountPurposeName(account)))
                                })
                                const feeCreditAccounts = feeGlAccounts.filter((account) =>
                                    ['ASSET', 'LIABILITY'].includes(account.accountType.toUpperCase()) &&
                                    !account.isReconciliationAccount &&
                                    !/receivable|inventory|input.tax|withholding|cost.of.goods|shrinkage|write.off/i.test(accountPurposeName(account)),
                                )
                                const updateFee = (next: Partial<FeeDraft>, index = feeIndex) => {
                                    const companyChanged = next.companyId !== undefined && next.companyId !== fee.companyId
                                    const sharedChange = next.companyId !== undefined || next.productId !== undefined
                                    const nextRows = feeRows.map((row, rowIndex) => {
                                        const changes = rowIndex === index || sharedChange
                                            ? next
                                            : {}
                                        return {
                                            ...row,
                                            ...changes,
                                            ...(companyChanged ? { glAccountId: '', offsetAccountId: '' } : {}),
                                        }
                                    })
                                    setFeeDraft((current) => ({
                                        ...current,
                                        [source.id]: nextRows,
                                    }))
                                    setFeeErrors((current) => ({
                                        ...current,
                                        [source.id]: nextRows.map(validateFeeDraft),
                                    }))
                                }
                                const addFeeDraft = () => {
                                    const context = feeRows[0] ?? blankFee()
                                    const nextRows = [...feeRows, { ...blankFee(), companyId: context.companyId, productId: context.productId }]
                                    setFeeDraft((current) => ({ ...current, [source.id]: nextRows }))
                                    setFeeErrors((current) => ({ ...current, [source.id]: [...feeErrorRows, validateFeeDraft(nextRows[nextRows.length - 1])] }))
                                    setActiveFeeIndex(nextRows.length - 1)
                                }
                                const removeFeeDraft = (index: number) => {
                                    const nextRows = feeRows.filter((_, rowIndex) => rowIndex !== index)
                                    if (!nextRows.length) nextRows.push(blankFee())
                                    setFeeDraft((current) => ({ ...current, [source.id]: nextRows }))
                                    setFeeErrors((current) => ({ ...current, [source.id]: nextRows.map(validateFeeDraft) }))
                                    setActiveFeeIndex(Math.max(0, Math.min(index, nextRows.length - 1)))
                                }
                                const updateShopPrice = (
                                    next: Partial<ShopPriceDraft>,
                                ) =>
                                    setShopPriceDraft((current) => ({
                                        ...current,
                                        [source.id]: { ...shopPrice, ...next },
                                    }))
                                return (
                                    <section
                                        key={source.id}
                                        className="min-w-0 overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm dark:border-gray-700 dark:bg-gray-800/60"
                                    >
                                        <header className="flex flex-col gap-3 border-b border-gray-100 px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-5 dark:border-gray-700">
                                            <div className="flex min-w-0 items-start gap-3">
                                                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-primary/[0.08] ring-1 ring-primary/15">
                                                    <SourceIcon
                                                        code={source.code}
                                                        className="h-6 w-6"
                                                    />
                                                </span>
                                                <div className="min-w-0">
                                                    <div className="flex flex-wrap items-center gap-2">
                                                        <h3 className="truncate text-base font-semibold heading-text">
                                                            {source.name}
                                                        </h3>
                                                        <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300">
                                                            Active
                                                        </span>
                                                    </div>
                                                    <p className="mt-0.5 text-[11px] font-medium uppercase tracking-wide text-gray-500">
                                                        {source.code} - external
                                                        sales configuration
                                                    </p>
                                                    <p className="mt-1 text-xs text-gray-500">
                                                        Configure shop
                                                        connections,
                                                        platform and company pricing,
                                                        and deduction rules
                                                        without changing POS or
                                                        catalog SRP.
                                                    </p>
                                                </div>
                                            </div>
                                        </header>
                                        <div className="border-b border-gray-100 bg-gray-50/80 px-3 py-3 dark:border-gray-700 dark:bg-gray-900/30 sm:px-5">
                                            <div className="grid gap-2 sm:grid-cols-2">
                                                {[
                                                    {
                                                        key: 'shop-prices' as const,
                                                        label: 'Company product pricing',
                                                        helper: 'Platform-specific prices',
                                                        icon: (
                                                            <HiOutlineCurrencyDollar />
                                                        ),
                                                    },
                                                    {
                                                        key: 'fees' as const,
                                                        label: 'Fees & taxes',
                                                        helper: 'Deductions and GL',
                                                        icon: (
                                                            <HiOutlineCalculator />
                                                        ),
                                                    },
                                                ].map(
                                                    ({
                                                        key,
                                                        label,
                                                        helper,
                                                        icon,
                                                    }) => {
                                                        const isSelected =
                                                            activeSection ===
                                                            key
                                                        return (
                                                            <button
                                                                key={key}
                                                                type="button"
                                                                aria-pressed={
                                                                    isSelected
                                                                }
                                                                onClick={() =>
                                                                    setActiveSection(
                                                                        key as typeof activeSection,
                                                                    )
                                                                }
                                                                className={`rounded-xl border px-3 py-2 text-left transition focus:outline-none focus:ring-2 focus:ring-primary/40 ${
                                                                    isSelected
                                                                        ? 'border-primary bg-white shadow-sm dark:bg-gray-800'
                                                                        : 'border-transparent text-gray-600 hover:border-gray-200 hover:bg-white dark:text-gray-300 dark:hover:border-gray-700 dark:hover:bg-gray-800/60'
                                                                }`}
                                                            >
                                                                <span className="flex items-start gap-2">
                                                                    <span
                                                                        className={`mt-0.5 shrink-0 text-base ${isSelected ? 'text-primary' : 'text-gray-400'}`}
                                                                    >
                                                                        {icon}
                                                                    </span>
                                                                    <span className="min-w-0">
                                                                        <span
                                                                            className={`block truncate text-xs font-semibold ${isSelected ? 'text-primary' : 'heading-text'}`}
                                                                        >
                                                                            {
                                                                                label
                                                                            }
                                                                        </span>
                                                                        <span className="mt-0.5 block truncate text-[11px] text-gray-500">
                                                                            {
                                                                                helper
                                                                            }
                                                                        </span>
                                                                    </span>
                                                                </span>
                                                            </button>
                                                        )
                                                    },
                                                )}
                                            </div>
                                        </div>
                                        <div className="space-y-6 p-4 sm:p-5">
                                            <section
                                                className={`border-t border-gray-100 pt-5 dark:border-gray-700 ${activeSection === 'shop-prices' ? '' : 'hidden'}`}
                                            >
                                                <div className="mb-3">
  <h4 className="text-sm font-semibold heading-text">Company product pricing</h4>
  <p className="mt-1 text-xs text-gray-500">Set an external selling price for a product under a company.</p>
</div>
<div className="grid min-w-0 gap-3 rounded-lg border border-gray-200 bg-white p-4 sm:grid-cols-2 lg:grid-cols-3 dark:border-gray-700 dark:bg-gray-800/60">
  <PlatformDropdown label="Company" value={shopPrice.companyId} options={[{value:'',label:'Choose company'},...companyOptions]} onChange={(companyId)=>updateShopPrice({companyId})} />
  <PlatformDropdown label="Product / SKU" value={shopPrice.productId} options={[{value:'',label:'Choose product'},...productOptions]} className="lg:col-span-2" onChange={(productId)=>updateShopPrice({productId,variantId:''})} />
  <PlatformDropdown label="Variant" value={shopPrice.variantId} options={[{value:'',label:'All variants / product fallback'},...(products.find((product)=>product.id===shopPrice.productId)?.variants ?? []).map((variant)=>({value:variant.id,label:`${variant.sku} - ${variant.name}`}))]} disabled={!shopPrice.productId} onChange={(variantId)=>updateShopPrice({variantId})} />
  <TextField label="Selling price" type="number" min={0} step="0.01" placeholder="0.00" value={shopPrice.price} onChange={(price)=>updateShopPrice({price})} />
  <TextField label="Effective from" type="date" value={shopPrice.validFrom} onChange={(validFrom)=>updateShopPrice({validFrom})} />
  <div className="flex items-end sm:col-span-2 lg:col-span-3">
    <Button size="sm" variant="solid" className="w-full sm:w-auto" icon={<HiOutlinePlus />} loading={saving === `${source.id}:shop-price`} onClick={()=>void addShopPrice(source)}>Save price</Button>
  </div>
</div>{shopFeePreview[source.id] && <div className="mt-3 rounded-md bg-gray-50 px-3 py-2 text-xs text-gray-600 dark:bg-gray-800 dark:text-gray-300"><div className="mb-1 font-medium">Estimated marketplace deductions for this product and shop</div>{shopFeePreview[source.id]?.breakdown.map((fee) => <div key={fee.code} className="flex justify-between gap-3"><span>{fee.name}</span><span>₱{Number(fee.estimatedAmount).toLocaleString('en-PH',{minimumFractionDigits:2})}</span></div>)}<div className="mt-1 flex justify-between border-t border-gray-200 pt-1 font-semibold dark:border-gray-700"><span>Estimated deductions</span><span>₱{shopFeePreview[source.id]?.total.toLocaleString('en-PH',{minimumFractionDigits:2})}</span></div><div className="flex justify-between font-semibold"><span>Estimated net settlement</span><span>₱{shopFeePreview[source.id]?.expectedSettlement.toLocaleString('en-PH',{minimumFractionDigits:2})}</span></div></div>}
                                                <div className="mt-4 rounded-xl border border-gray-200 bg-white p-3 shadow-sm dark:border-gray-700 dark:bg-gray-800/60 sm:p-4">
                                                    <div className="mb-3 flex items-start justify-between gap-3">
                                                        <div className="flex min-w-0 items-center gap-2.5">
                                                            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/[0.08] text-primary ring-1 ring-primary/15">
                                                                <HiOutlineTag className="h-5 w-5" />
                                                            </span>
                                                            <div className="min-w-0">
                                                                <p className="text-sm font-semibold text-gray-900 dark:text-gray-100">
                                                                    Active
                                                                    product
                                                                    prices
                                                                </p>
                                                                <p className="mt-0.5 text-xs text-gray-500">
                                                                    Applied to new sales for this platform and company.
                                                                </p>
                                                            </div>
                                                        </div>
                                                        <span className="shrink-0 rounded-full bg-primary/[0.08] px-2.5 py-1 text-xs font-semibold text-primary">
                                                            {
                                                                (
                                                                    shopPrices[
                                                                        source
                                                                            .id
                                                                    ] ?? []
                                                                ).length
                                                            }{' '}
                                                            {(
                                                                shopPrices[
                                                                    source.id
                                                                ] ?? []
                                                            ).length === 1
                                                                ? 'rule'
                                                                : 'rules'}
                                                        </span>
                                                    </div>
                                                    {sourcePrices.length === 0 ? (
                                                        <div className="rounded-lg border border-dashed border-gray-300 bg-gray-50 px-3 py-4 text-xs text-gray-500 dark:border-gray-600 dark:bg-gray-900/40">
                                                            No active product
                                                            overrides for this
                                                            platform yet.
                                                            Catalog SRP remains
                                                            the fallback.
                                                        </div>
                                                    ) : (
                                                        <>
                                                            <SearchablePaginationControls
                                                                label="Search active product prices"
                                                                search={shopPriceSearch[source.id] ?? ''}
                                                                placeholder="Search product, SKU, variant, company or price..."
                                                                total={filteredPrices.length}
                                                                page={currentPricePage}
                                                                pageSize={pricePageSize}
                                                                onSearchChange={(value) => {
                                                                    setShopPriceSearch((current) => ({ ...current, [source.id]: value }))
                                                                    setShopPricePage((current) => ({ ...current, [source.id]: 1 }))
                                                                }}
                                                                onPageChange={(page) => setShopPricePage((current) => ({ ...current, [source.id]: page }))}
                                                                onPageSizeChange={(pageSize) => {
                                                                    setShopPricePageSize((current) => ({ ...current, [source.id]: pageSize }))
                                                                    setShopPricePage((current) => ({ ...current, [source.id]: 1 }))
                                                                }}
                                                            />
                                                            {filteredPrices.length === 0 ? (
                                                                <div className="rounded-lg border border-dashed border-gray-300 px-3 py-5 text-center text-xs text-gray-500 dark:border-gray-700">
                                                                    No active prices match this search.
                                                                </div>
                                                            ) : (
                                                                <div className="grid min-w-0 gap-3 xl:grid-cols-2">
                                                            {visiblePrices.map((price) => (
                                                                <div
                                                                    key={
                                                                        price.id
                                                                    }
                                                                    className="group min-w-0 rounded-xl border border-gray-200 bg-gray-50 p-3 transition hover:border-primary/40 hover:shadow-sm dark:border-gray-700 dark:bg-gray-900/40"
                                                                >
                                                                    <div className="flex min-w-0 items-start justify-between gap-3">
                                                                        <div className="flex min-w-0 items-start gap-2.5">
                                                                            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white text-gray-500 shadow-sm ring-1 ring-gray-200 dark:bg-gray-800 dark:ring-gray-700">
                                                                                <HiOutlineCurrencyDollar className="h-4 w-4" />
                                                                            </span>
                                                                            <div className="min-w-0">
                                                                                <p className="truncate text-[11px] font-semibold uppercase tracking-wide text-primary">
                                                                                    {price
                                                                                        .product
                                                                                        ?.sku ??
                                                                                        price.productId}
                                                                                </p>
                                                                                <p
                                                                                    className="mt-0.5 line-clamp-2 text-xs font-semibold leading-4 text-gray-800 dark:text-gray-100"
                                                                                    title={
                                                                                        price
                                                                                            .product
                                                                                            ?.name ??
                                                                                        'Product'
                                                                                    }
                                                                                >
                                                                                    {price
                                                                                        .product
                                                                                        ?.name ??
                                                                                        'Product'}
                                                                                </p>
                                                                                {price.variant ? (
                                                                                    <p className="mt-1 truncate text-[11px] text-primary">
                                                                                        Variant: {price.variant.sku} - {price.variant.variantName}
                                                                                    </p>
                                                                                ) : null}
                                                                            </div>
                                                                        </div>
                                                                        <Button
                                                                            type="button"
                                                                            size="sm"
                                                                            variant="plain"
                                                                            className="shrink-0 text-gray-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/30"
                                                                            icon={
                                                                                <HiOutlineTrash className="h-4 w-4" />
                                                                            }
                                                                            aria-label={`Remove ${price.product?.sku ?? 'product'} platform price`}
                                                                            onClick={() =>
                                                                                setDeletingShopPrice(
                                                                                    price,
                                                                                )
                                                                            }
                                                                        />
                                                                    </div>
                                                                    <div className="mt-3 flex items-end justify-between gap-3 border-t border-gray-200/80 pt-2.5 dark:border-gray-700">
                                                                        <div className="min-w-0 text-[11px] text-gray-500">
                                                                            <span className="rounded-full bg-white px-2 py-1 font-medium ring-1 ring-gray-200 dark:bg-gray-800 dark:ring-gray-700">
                                                                                {price.shop?.name ?? companies.find((company) => company.id === price.companyId)?.name ?? 'Company'}
                                                                            </span>
                                                                            <span className="ml-2">
                                                                                Effective{' '}
                                                                                {
                                                                                    price.validFrom
                                                                                }
                                                                            </span>
                                                                        </div>
                                                                        <span className="shrink-0 text-base font-bold tracking-tight text-gray-900 dark:text-white">
                                                                            PHP
                                                                            {Number(
                                                                                price.price,
                                                                            ).toLocaleString(
                                                                                'en-PH',
                                                                                {
                                                                                    minimumFractionDigits: 2,
                                                                                },
                                                                            )}
                                                                        </span>
                                                                    </div>
                                                                </div>
                                                            ))}
                                                                </div>
                                                            )}
                                                        </>
                                                    )}
                                                </div>
                                            </section>

                                            <section
                                                className={`border-t border-gray-100 pt-5 dark:border-gray-700 ${activeSection === 'fees' ? '' : 'hidden'}`}
                                            >
                                                <div className="mb-3">
                                                    <h4 className="text-sm font-semibold heading-text">
                                                    Fees & commissions
                                                    </h4>
                                                    <p className="mt-1 text-xs text-gray-500">
                                                        Configure marketplace deductions and fee calculations.
                                                    </p>
                                                </div>
                                                <p className="mb-3 text-xs text-gray-500">Errors appear beside the field that needs attention.</p>
                                                <div className="rounded-lg border border-gray-200 bg-white p-4 dark:border-gray-700 dark:bg-gray-800/60">
  <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
    <div>
      <h4 className="text-sm font-semibold heading-text">Fee Rule Details</h4>
      <p className="mt-1 text-xs text-gray-500">Configure several deductions for this same product, then save them together.</p>
    </div>
    <Button size="sm" variant="plain" icon={<HiOutlinePlus />} onClick={addFeeDraft}>Add Fee</Button>
  </div>
  <div className="mb-4 flex flex-wrap items-center gap-2">
    {feeRows.map((row, index) => (
      <div key={`fee-tab-${index}`} className={`flex items-center rounded-lg border ${index === feeIndex ? 'border-primary bg-primary/5' : 'border-gray-200 dark:border-gray-700'}`}>
        <button type="button" className={`px-3 py-2 text-xs font-medium ${index === feeIndex ? 'text-primary' : 'text-gray-600 dark:text-gray-300'}`} onClick={() => setActiveFeeIndex(index)}>
          Fee {index + 1}{row.name ? ` · ${row.name}` : ''}
        </button>
        <button type="button" className="px-2 py-2 text-gray-400 hover:text-red-600" aria-label={`Remove fee ${index + 1}`} onClick={() => removeFeeDraft(index)}><HiOutlineTrash /></button>
      </div>
    ))}
  </div>
  <div className="space-y-4">
    <section>
      <h5 className="mb-3 text-xs font-semibold text-gray-500">General Information</h5>
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <PlatformDropdown label="Fee name" value={FEE_NAME_OPTIONS.slice(0,-1).includes(fee.name) ? fee.name : fee.name ? 'Custom Fee' : ''} options={[{value:'',label:'Select fee'},...FEE_NAME_OPTIONS.map((name)=>({value:name,label:name}))]} error={currentFeeErrors.name} onChange={(name)=>updateFee({name,classification:feeClassificationForName(name)})} />
          {(fee.name === 'Custom Fee' || (fee.name && !FEE_NAME_OPTIONS.slice(0,-1).includes(fee.name))) && <div className="mt-3"><TextField label="Custom fee name" value={fee.name === 'Custom Fee' ? '' : fee.name} error={currentFeeErrors.name} placeholder="Enter fee name" onChange={(name)=>updateFee({name,classification:'OTHER'})} /></div>}
        </div>
      <PlatformDropdown label="Company" value={fee.companyId} options={[{value:'',label:'Choose company'},...companyOptions]} error={currentFeeErrors.companyId} onChange={(companyId)=>updateFee({companyId})} />
      <PlatformDropdown label="Product / SKU" value={fee.productId ?? ''} options={[{value:'',label:'Choose product'},...productOptions]} error={currentFeeErrors.productId} onChange={(productId)=>updateFee({productId})} />
      </div>
    </section>
    <section className="border-t border-gray-100 pt-4 dark:border-gray-700">
      <h5 className="mb-3 text-xs font-semibold text-gray-500">Fee Calculation</h5>
      <div className="grid gap-3 sm:grid-cols-2">
        <PlatformDropdown label="Calculation method" value={fee.calculationMethod} options={[{value:'PERCENTAGE',label:'Percentage'},{value:'FIXED_AMOUNT',label:'Fixed amount'}]} onChange={(calculationMethod)=>updateFee({calculationMethod})} />
        {fee.calculationMethod === 'PERCENTAGE'
          ? <TextField label="Fee rate (%)" type="number" min={0} step="0.01" value={fee.rate} error={currentFeeErrors.rate} onChange={(rate)=>updateFee({rate})} />
          : <TextField label="Fee amount (PHP)" type="number" min={0} step="0.01" value={fee.fixedAmount} error={currentFeeErrors.fixedAmount} onChange={(fixedAmount)=>updateFee({fixedAmount})} />}
        <div className="flex flex-wrap items-end gap-3 rounded-md bg-gray-50 px-3 py-2 dark:bg-gray-900 sm:col-span-2">
          <div className="pb-2 text-xs text-gray-600 dark:text-gray-300">Selling price: <strong className="text-gray-900 dark:text-white">PHP {previewSellingPrice.toLocaleString('en-PH',{minimumFractionDigits:2,maximumFractionDigits:2})}</strong><span className="ml-1 text-gray-500">({previewPriceSource})</span></div>
          <p className="pb-2 text-xs text-gray-600 dark:text-gray-300">Estimated fee: <strong className="text-gray-900 dark:text-white">PHP {feePreview.total.toLocaleString('en-PH',{minimumFractionDigits:2,maximumFractionDigits:2})}</strong></p>
        </div>
      </div>
    </section>
    <section className="border-t border-gray-100 pt-4 dark:border-gray-700">
      <h5 className="mb-3 text-xs font-semibold text-gray-500">Accounting Assignment</h5>
      <p className="mb-3 text-xs text-gray-500">Accounts are loaded from the selected company’s active chart of accounts. Marketplace receivables are cleared through the AR subledger.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <PlatformDropdown label="Fee debit G/L" value={fee.glAccountId} options={[{value:'',label:feeGlLoading?'Loading accounts…':'Choose expense account'},...feeDebitAccounts.map((account)=>({value:account.id,label:`${account.accountCode} · ${account.accountName}`}))]} error={currentFeeErrors.glAccountId} disabled={feeGlLoading || !fee.companyId} onChange={(glAccountId)=>updateFee({glAccountId})} />
        <PlatformDropdown label="Fee credit / clearing G/L" value={fee.offsetAccountId} options={[{value:'',label:feeGlLoading?'Loading accounts…':'Choose clearing account'},...feeCreditAccounts.map((account)=>({value:account.id,label:`${account.accountCode} · ${account.accountName}`}))]} error={currentFeeErrors.offsetAccountId} disabled={feeGlLoading || !fee.companyId} onChange={(offsetAccountId)=>updateFee({offsetAccountId})} />
      </div>
    </section>
    <section className="border-t border-gray-100 pt-4 dark:border-gray-700">
      <h5 className="mb-3 text-xs font-semibold text-gray-500">Effective dates</h5>
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField label="Effective from" type="date" value={fee.validFrom} error={currentFeeErrors.validFrom} onChange={(validFrom)=>updateFee({validFrom})} />
        <TextField label="Effective to" type="date" value={fee.validTo ?? ''} error={currentFeeErrors.validTo} onChange={(value)=>updateFee({validTo:value || null})} />
        <PlatformDropdown label="Status" value={fee.isActive ? 'ACTIVE' : 'INACTIVE'} options={[{value:'ACTIVE',label:'Active'},{value:'INACTIVE',label:'Inactive'}]} onChange={(status)=>updateFee({isActive:status==='ACTIVE'})} />
      </div>
    </section>
    <div className="flex justify-end gap-2 border-t border-gray-100 pt-3 dark:border-gray-700">
      <Button size="sm" variant="plain" onClick={()=>{setFeeDraft((current)=>({...current,[source.id]:[blankFee()]}));setFeeErrors((current)=>({...current,[source.id]:[{}]}));setActiveFeeIndex(0)}}>Clear</Button>
      <Button size="sm" variant="solid" disabled={hasFeeErrors || feeRows.length === 0 || feeRows.some((row)=>!row.companyId || !row.productId)} loading={saving === `${source.id}:fee`} onClick={()=>void addFee(source)}>Save {feeRows.length} Fee Rule{feeRows.length === 1 ? '' : 's'}</Button>
    </div>
  </div>
</div>                                                {sourceFees.length ? (
                                                    <>
                                                        <SearchablePaginationControls
                                                            label="Search saved fee rules"
                                                            search={feeRuleSearch[source.id] ?? ''}
                                                            placeholder="Search product, SKU, fee, tax, classification or G/L..."
                                                            total={filteredFeeRules.length}
                                                            page={currentFeePage}
                                                            pageSize={feePageSize}
                                                            onSearchChange={(value) => {
                                                                setFeeRuleSearch((current) => ({ ...current, [source.id]: value }))
                                                                setFeeRulePage((current) => ({ ...current, [source.id]: 1 }))
                                                            }}
                                                            onPageChange={(page) => setFeeRulePage((current) => ({ ...current, [source.id]: page }))}
                                                            onPageSizeChange={(pageSize) => {
                                                                setFeeRulePageSize((current) => ({ ...current, [source.id]: pageSize }))
                                                                setFeeRulePage((current) => ({ ...current, [source.id]: 1 }))
                                                            }}
                                                        />
                                                        {filteredFeeRules.length === 0 ? (
                                                            <p className="rounded-lg border border-dashed border-gray-200 px-3 py-5 text-center text-xs text-gray-500 dark:border-gray-700">
                                                                No saved fee rules match this search.
                                                            </p>
                                                        ) : (
                                                        <>
                                                        <div className="mt-3 grid min-w-0 gap-2 md:hidden">
                                                            {visibleFeeRules.map((item) => (
                                                                <div
                                                                    key={
                                                                        item.id
                                                                    }
                                                                    className="rounded-lg border border-gray-200 px-3 py-2 text-xs dark:border-gray-700"
                                                                >
                                                                    <div className="flex items-start justify-between gap-2">
                                                                        <div className="min-w-0 font-semibold">
                                                                            {
                                                                                item.code
                                                                            }{' '}
                                                                            <span className="font-normal text-gray-500">
                                                                                -{' '}
                                                                                {
                                                                                    item.name
                                                                                }
                                                                            </span>
                                                                        </div>
                                                                        <div className="flex items-center gap-1">
                                                                            {item.productId && <Button size="xs" variant="plain" title="Edit product fee rule" icon={<HiOutlinePencil />} onClick={() => editFee(source, item)} />}
                                                                            <Button size="xs" variant="plain" title="Delete fee rule" icon={<HiOutlineTrash />} onClick={() => setDeletingFeeRule(item)} />
                                                                        </div>
                                                                    </div>
                                                                    <div className="mt-1 grid grid-cols-2 gap-1 text-gray-500">
                                                                        <span className="col-span-2 truncate text-primary">
                                                                            {item.product
                                                                                ? `${item.product.sku} - ${item.product.name}`
                                                                                : 'All products'}
                                                                        </span>
                                                                        <span>
                                                                            {humanizeCode(
                                                                                item.classification,
                                                                            )}
                                                                        </span>
                                                                        <span>
                                                                            {item.calculationMethod ===
                                                                            'PERCENTAGE'
                                                                                ? `${item.rate}%`
                                                                                : item.fixedAmount}
                                                                        </span>
                                                                        <span>
                                                                            {item.applicationScope ===
                                                                            'PER_ITEM'
                                                                                ? 'Per item'
                                                                                : 'Per order'}
                                                                        </span>
                                                                        <span>
                                                                            {
                                                                                item.validFrom
                                                                            }
                                                                            {item.validTo
                                                                                ? ` to ${item.validTo}`
                                                                                : ' open-ended'}
                                                                        </span>
                                                                    </div>
                                                                </div>
                                                            ))}
                                                        </div>
                                                        <div className="mt-3 grid min-w-0 gap-3 sm:grid-cols-2">
                                                            {visibleFeeRules.map((item) => (
                                                                <article
                                                                    key={`card-${item.id}`}
                                                                    className="min-w-0 rounded-xl border border-gray-200 bg-white p-3 shadow-sm transition hover:border-primary/40 hover:shadow-md dark:border-gray-700 dark:bg-gray-800/70"
                                                                >
                                                                    <div className="flex items-start justify-between gap-3">
                                                                        <div className="min-w-0">
                                                                            <p className="truncate text-sm font-semibold heading-text">
                                                                                {
                                                                                    item.name
                                                                                }
                                                                            </p>
                                                                            <p className="mt-0.5 truncate text-[11px] font-medium uppercase tracking-wide text-gray-400">
                                                                                {
                                                                                    item.code
                                                                                }
                                                                            </p>
                                                                        </div>
                                                                        <div className="flex shrink-0 items-center gap-1">
                                                                            <span className="rounded-full bg-emerald-50 px-2 py-1 text-[10px] font-semibold text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300">
                                                                                {item.isActive
                                                                                    ? 'Active'
                                                                                    : 'Inactive'}
                                                                            </span>
                                                                            {item.productId && <Button
                                                                                size="xs"
                                                                                variant="plain"
                                                                                title="Edit product fee rule"
                                                                                icon={<HiOutlinePencil />}
                                                                                onClick={() => editFee(source, item)}
                                                                            />}
                                                                            <Button
                                                                                size="xs"
                                                                                variant="plain"
                                                                                title="Delete fee rule"
                                                                                icon={
                                                                                    <HiOutlineTrash />
                                                                                }
                                                                                onClick={() =>
                                                                                    setDeletingFeeRule(
                                                                                        item,
                                                                                    )
                                                                                }
                                                                            />
                                                                        </div>
                                                                    </div>
                                                                    <div className="mt-3 rounded-lg bg-primary/[0.06] px-2.5 py-2 text-xs text-primary">
                                                                        <p className="truncate font-medium">
                                                                            {item.product
                                                                                ? item
                                                                                      .product
                                                                                      .sku
                                                                                : 'All products'}
                                                                        </p>
                                                                        {item.product ? (
                                                                            <p className="mt-0.5 truncate text-[11px] text-gray-500">
                                                                                {
                                                                                    item
                                                                                        .product
                                                                                        .name
                                                                                }
                                                                            </p>
                                                                        ) : null}
                                                                    </div>
                                                                    <div className="mt-3 grid grid-cols-2 gap-2 text-[11px]">
                                                                        <div>
                                                                            <p className="font-semibold uppercase tracking-wide text-gray-400">
                                                                                Classification
                                                                            </p>
                                                                            <p className="mt-0.5 text-gray-600 dark:text-gray-300">
                                                                                {humanizeCode(
                                                                                    item.classification,
                                                                                )}
                                                                            </p>
                                                                        </div>
                                                                        <div className="text-right">
                                                                            <p className="font-semibold uppercase tracking-wide text-gray-400">
                                                                                Amount
                                                                            </p>
                                                                            <p className="mt-0.5 font-semibold tabular-nums text-gray-700 dark:text-gray-200">
                                                                                {item.calculationMethod ===
                                                                                'PERCENTAGE'
                                                                                    ? `${item.rate}%`
                                                                                    : item.fixedAmount}
                                                                            </p>
                                                                        </div>
                                                                    </div>
                                                                    <div className="mt-3 flex items-center justify-between gap-2 border-t border-gray-100 pt-2 text-[11px] text-gray-500 dark:border-gray-700">
                                                                        <span>
                                                                            {item.applicationScope ===
                                                                            'PER_ITEM'
                                                                                ? 'Per item'
                                                                                : 'Per order'}
                                                                        </span>
                                                                        <span className="truncate text-right">
                                                                            {item.validFrom.slice(
                                                                                0,
                                                                                10,
                                                                            )}{' '}
                                                                            to{' '}
                                                                            {item.validTo
                                                                                ? item.validTo.slice(
                                                                                      0,
                                                                                      10,
                                                                                  )
                                                                                : 'Open'}
                                                                        </span>
                                                                    </div>
                                                                </article>
                                                            ))}
                                                        </div>
                                                        <div className="hidden">
                                                            <table className="min-w-[560px] text-left text-xs">
                                                                <thead>
                                                                    <tr className="border-b border-gray-200 text-gray-500">
                                                                        <th className="px-2 py-2">
                                                                            Code
                                                                            /
                                                                            name
                                                                        </th>
                                                                        <th className="px-2 py-2">
                                                                            Classification
                                                                        </th>
                                                                        <th className="px-2 py-2">
                                                                            Scope
                                                                        </th>
                                                                        <th className="px-2 py-2">
                                                                            Amount
                                                                        </th>
                                                                        <th className="px-2 py-2">
                                                                            Effective
                                                                        </th>
                                                                    </tr>
                                                                </thead>
                                                                <tbody>
                                                                    {(
                                                                        fees[
                                                                            source
                                                                                .id
                                                                        ] ?? []
                                                                    ).map(
                                                                        (
                                                                            item,
                                                                        ) => (
                                                                            <tr
                                                                                key={
                                                                                    item.id
                                                                                }
                                                                                className="border-b border-gray-100 dark:border-gray-700"
                                                                            >
                                                                                <td className="px-2 py-2 font-medium">
                                                                                    {
                                                                                        item.code
                                                                                    }
                                                                                    <div className="text-gray-400">
                                                                                        {
                                                                                            item.name
                                                                                        }
                                                                                    </div>
                                                                                    <div className="mt-1 text-[11px] font-normal text-primary">
                                                                                        {item.product
                                                                                            ? `${item.product.sku} - ${item.product.name}`
                                                                                            : 'All products'}
                                                                                    </div>
                                                                                </td>
                                                                                <td className="px-2 py-2">
                                                                                    {humanizeCode(
                                                                                        item.classification,
                                                                                    )}
                                                                                </td>
                                                                                <td className="px-2 py-2">
                                                                                    {item.applicationScope ===
                                                                                    'PER_ITEM'
                                                                                        ? 'Per item'
                                                                                        : 'Per order'}
                                                                                </td>
                                                                                <td className="px-2 py-2">
                                                                                    {item.calculationMethod ===
                                                                                    'PERCENTAGE'
                                                                                        ? `${item.rate}%`
                                                                                        : item.fixedAmount}
                                                                                </td>
                                                                                <td className="px-2 py-2">
                                                                                    {
                                                                                        item.validFrom
                                                                                    }
                                                                                    {item.validTo
                                                                                        ? ` to ${item.validTo}`
                                                                                        : ' open-ended'}
                                                                                </td>
                                                                            </tr>
                                                                        ),
                                                                    )}
                                                                </tbody>
                                                            </table>
                                                        </div>
                                                        </>
                                                        )}
                                                    </>
                                                ) : (
                                                    <p className="mt-3 rounded-lg border border-dashed border-gray-200 px-3 py-3 text-xs text-gray-500 dark:border-gray-700">
                                                No fee rules configured
                                                        for this platform.
                                                    </p>
                                                )}
                                            </section>
                                        </div>
                                    </section>
                                )
                            })}
                    </div>
                )}
            </FormDialog>
            <ConfirmDialog
                isOpen={Boolean(deletingShopPrice)}
                type="danger"
                title="Remove platform price"
                confirmText="Remove override"
                confirmButtonProps={{ loading: deleting }}
                onClose={() => {
                    if (!deleting) setDeletingShopPrice(null)
                }}
                onConfirm={() => void removeShopPrice()}
            >
                <p className="text-sm leading-6 text-gray-600 dark:text-gray-300">
                    Remove the configured price for{' '}
                    <strong>
                        {deletingShopPrice?.product?.sku ?? 'this product'}
                    </strong>
                    ? New transactions will fall back to the catalog SRP.
                    Existing transactions are not changed.
                </p>
            </ConfirmDialog>
            <ConfirmDialog
                isOpen={Boolean(deletingFeeRule)}
                type="danger"
                title="Delete fee rule"
                confirmText="Delete rule"
                confirmButtonProps={{ loading: deleting }}
                onClose={() => {
                    if (!deleting) setDeletingFeeRule(null)
                }}
                onConfirm={() => void removeFeeRule()}
            >
                <p className="text-sm leading-6 text-gray-600 dark:text-gray-300">
                    Delete <strong>{deletingFeeRule?.code}</strong>? New
                    transactions will stop applying this fee. Existing
                    transactions keep their recorded fee snapshot.
                </p>
            </ConfirmDialog>
        </>
    )
}
