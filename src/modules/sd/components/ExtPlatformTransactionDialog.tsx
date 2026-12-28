'use client'

import { useEffect, useMemo, useState, type ReactNode } from 'react'
import dayjs from 'dayjs'
import {
    HiOutlineCheckCircle,
    HiOutlineCube,
    HiOutlineDocumentAdd,
    HiOutlineExclamationCircle,
    HiOutlineGlobeAlt,
    HiOutlineOfficeBuilding,
    HiOutlinePencilAlt,
    HiOutlinePlus,
    HiOutlineTrash,
    HiOutlineCreditCard,
} from 'react-icons/hi'
import FormDialog from '@/components/shared/FormDialog'
import Button from '@/components/ui/Button'
import Input from '@/components/ui/Input'
import Select from '@/components/ui/Select'
import DatePicker from '@/components/ui/DatePicker'
import Segment from '@/components/ui/Segment'
import Spinner from '@/components/ui/Spinner'
import Alert from '@/components/ui/Alert'
import { FormItem } from '@/components/ui/Form'
import { orgService } from '@/modules/mm/material-master/services/referenceService'
import { getCustomers } from '../services/customerMasterService'
import { listProducts } from '../services/productCatalogService'
import {
    createExtPlatformTransaction,
    fetchExternalPlatformShops,
    fetchExtPlatformStock,
    previewExtPlatformTransaction,
    updateExtPlatformTransaction,
} from '../services/extPlatformService'
import type {
    ExternalPlatformShop,
    ExtPlatformStock,
    ExtPlatformTaxPreview,
    ExtPlatformTaxPreviewLine,
    ExtPlatformTransaction,
    SalesSource,
} from '../types/extPlatform'
import { formatSdMoney } from './SdDataTableCells'
import TrackingNumberInput from '@/modules/mm/shared/TrackingNumberInput'
import {
    PAYMENT_METHODS,
    SourceBadge,
    SourceIcon,
    TaxClassTag,
    isExternalPlatformSource,
    sourceColorClass,
} from './extPlatformUi'

type Option = { value: string; label: string }
/** One sellable SD Product Catalog entry: a SIMPLE product, or one variant of a VARIABLE product. */
type CatalogOption = Option & {
    productId: string
    variantId: string
    name: string
    variantName: string
    sku: string
    divisionId: string
    price: number
    /** MM available quantity; null until loaded. */
    available: number | null
    stockState: string | null
    /** Variant barcode, else the material's primary MM barcode. */
    barcode: string | null
    /** Latest or stocked MM batch on the resolved material. */
    primaryBatchNumber: string | null
    primaryLotNumber: string | null
    primaryProductExpiry: string | null
}

/** Max catalog items per stock request (backend limit). */
const STOCK_QUERY_LIMIT = 2000

/** Out of stock for a company-owned sale; services / unmapped items are not stock-limited here. */
const isOutOfStock = (o: CatalogOption) =>
    o.available !== null &&
    o.stockState !== 'NON_INVENTORY' &&
    o.stockState !== 'NOT_MAPPED' &&
    o.available <= 0

type DraftLine = {
    key: string
    productId: string
    /** '' for SIMPLE products. */
    variantId: string
    quantity: string
    unitPrice: string
    pricingSource: string
    discount: string
    batchNumber: string
    lotNumber: string
    /**
     * True until the operator edits batch, lot, or expiry. Lets a late stock
     * response fill the material's batch without putting it back after a clear.
     */
    applyMaterialTracking: boolean
    /** Read-only: filled from the chosen product (saved lines show what was recorded). */
    barcode: string
    /** YYYY-MM-DD; auto-filled from batch or entered manually. */
    productExpiry: string
}

const catalogKey = (productId: string, variantId: string) =>
    `${productId}:${variantId}`

type HeaderErrors = Partial<
    Record<'source' | 'company' | 'date' | 'lines', string>
>

const PREVIEW_DEBOUNCE_MS = 400

let lineSeq = 0
const blankLine = (): DraftLine => ({
    key: `ln_${++lineSeq}`,
    productId: '',
    variantId: '',
    quantity: '1',
    unitPrice: '',
    pricingSource: 'DEFAULT_SRP',
    discount: '',
    batchNumber: '',
    lotNumber: '',
    applyMaterialTracking: true,
    barcode: '',
    productExpiry: '',
})

const num = (value: string) => (value.trim() === '' ? 0 : Number(value))
const money = (value: number) => formatSdMoney(value)
const humanizeFeeCode = (value: string) =>
    value
        .toLowerCase()
        .split('_')
        .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
        .join(' ')

/** Identifies the inputs a tax-preview result was calculated for, so a stale result is never shown for edited values. */
const lineSignature = (l: DraftLine) =>
    [
        l.productId,
        l.variantId,
        num(l.quantity),
        l.unitPrice.trim(),
        num(l.discount),
        l.batchNumber.trim(),
        l.lotNumber.trim(),
    ].join('|')

/**
 * Provisional line amount (qty × price − discount) shown until SD tax determination
 * answers for the current values. Display only; the saved amounts come from the backend.
 */
const provisionalAmount = (l: DraftLine): number | null => {
    const qty = num(l.quantity)
    const price = num(l.unitPrice)
    if (!(qty > 0) || l.unitPrice.trim() === '' || !Number.isFinite(price))
        return null
    return Math.max(0, Math.round((qty * price - num(l.discount)) * 100) / 100)
}

/** Helper text under a control; FormItem's `extra` renders inside the label and breaks row alignment. */
const Hint = ({ children }: { children: ReactNode }) => (
    <p className="mt-1 text-xs text-gray-400">{children}</p>
)

function Section({
    step,
    icon,
    title,
    description,
    action,
    children,
}: {
    step: number
    icon: ReactNode
    title: string
    description?: string
    action?: ReactNode
    children: ReactNode
}) {
    return (
        <section className="rounded-xl border border-gray-200 bg-white dark:border-gray-700 dark:bg-gray-800">
            <header className="flex items-start justify-between gap-3 border-b border-gray-100 px-4 py-3 dark:border-gray-700">
                <div className="flex items-start gap-3">
                    <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary-subtle text-sm text-primary">
                        {icon}
                    </span>
                    <div>
                        <h5 className="text-sm font-semibold heading-text">
                            <span className="mr-1.5 text-gray-400">
                                {step}.
                            </span>
                            {title}
                        </h5>
                        {description ? (
                            <p className="text-xs text-gray-500">
                                {description}
                            </p>
                        ) : null}
                    </div>
                </div>
                {action}
            </header>
            <div className="p-4">{children}</div>
        </section>
    )
}

function StockChip({ option }: { option: CatalogOption }) {
    if (option.available === null) return null
    if (option.stockState === 'NON_INVENTORY') {
        return <span className="shrink-0 text-gray-400">Non-stock</span>
    }
    if (option.stockState === 'NOT_MAPPED') {
        return <span className="shrink-0 text-amber-600">No MM material</span>
    }
    if (option.available <= 0) {
        return (
            <span className="shrink-0 font-semibold text-red-500">
                Out of stock
            </span>
        )
    }
    return (
        <span
            className={`shrink-0 font-semibold ${option.stockState === 'LOW_STOCK' ? 'text-amber-600' : 'text-emerald-600'}`}
        >
            {option.available} in stock
        </span>
    )
}

function SummaryRow({
    label,
    value,
    muted,
    negative,
    strong,
}: {
    label: string
    value: number
    muted?: boolean
    negative?: boolean
    strong?: boolean
}) {
    return (
        <div
            className={`flex items-center justify-between py-1 text-sm ${muted ? 'text-gray-500' : ''} ${strong ? 'font-semibold heading-text' : ''}`}
        >
            <span>{label}</span>
            <span className="tabular-nums">
                {negative && value > 0 ? '− ' : ''}
                {money(value)}
            </span>
        </div>
    )
}

export type ExtPlatformTransactionDialogProps = {
    isOpen: boolean
    onClose: () => void
    onSaved: (tx: ExtPlatformTransaction) => void
    sources: SalesSource[]
    companies: Option[]
    /** Draft being edited; omit to create a new transaction. */
    editing?: ExtPlatformTransaction | null
}

export default function ExtPlatformTransactionDialog({
    isOpen,
    onClose,
    onSaved,
    sources,
    companies,
    editing,
}: ExtPlatformTransactionDialogProps) {
    const isEdit = Boolean(editing)
    const activeSources = useMemo(
        () =>
            sources.filter(
                (s) =>
                    isExternalPlatformSource(s) &&
                    (s.isActive || s.id === editing?.salesSourceId),
            ),
        [sources, editing],
    )

    // Header
    const [salesSourceId, setSalesSourceId] = useState('')
    const [shopId, setShopId] = useState('')
    const [shops, setShops] = useState<ExternalPlatformShop[]>([])
    const [platformShops, setPlatformShops] = useState<ExternalPlatformShop[]>(
        [],
    )
    const [platformName, setPlatformName] = useState('')
    const [orderRef, setOrderRef] = useState('')
    const [transactionDate, setTransactionDate] = useState<Date | null>(
        new Date(),
    )
    const [companyId, setCompanyId] = useState('')
    const [branchId, setBranchId] = useState('')
    const [customerId, setCustomerId] = useState('')
    const [customerName, setCustomerName] = useState('')
    const [paymentMethod, setPaymentMethod] = useState('')
    const [settlementRef, setSettlementRef] = useState('')
    const [remarks, setRemarks] = useState('')
    const [isCompanyInventory, setIsCompanyInventory] = useState(true)
    const [lines, setLines] = useState<DraftLine[]>([])

    // Reference data
    const [catalog, setCatalog] = useState<CatalogOption[]>([])
    const [stockError, setStockError] = useState(false)
    const [customers, setCustomers] = useState<Option[]>([])
    const [branches, setBranches] = useState<Option[]>([])

    // Tax preview + submit state
    const [preview, setPreview] = useState<{
        data: ExtPlatformTaxPreview
        keys: string[]
        sigs: string[]
    } | null>(null)
    const [previewing, setPreviewing] = useState(false)
    const [previewError, setPreviewError] = useState('')
    const [errors, setErrors] = useState<HeaderErrors>({})
    const [lineErrors, setLineErrors] = useState<Record<string, string>>({})
    const [submitError, setSubmitError] = useState('')
    const [saving, setSaving] = useState(false)

    // Reset the form each time it opens.
    useEffect(() => {
        if (!isOpen) return
        setErrors({})
        setLineErrors({})
        setSubmitError('')
        setPreview(null)
        setPreviewError('')
        setStockError(false)
        if (editing) {
            setSalesSourceId(editing.salesSourceId)
            setShopId(editing.shopId ?? '')
            setPlatformName(editing.externalPlatformName ?? '')
            setOrderRef(editing.externalOrderRef ?? '')
            setTransactionDate(dayjs(editing.transactionDate).toDate())
            setCompanyId(editing.companyId)
            setBranchId(editing.branchId ?? '')
            setCustomerId(editing.customerId ?? '')
            setCustomerName(editing.customerName ?? '')
            setPaymentMethod(editing.paymentMethod ?? '')
            setSettlementRef(editing.settlementReference ?? '')
            setRemarks(editing.remarks ?? '')
            setIsCompanyInventory(editing.isCompanyInventory)
            setLines(
                editing.lines.map((l) => ({
                    key: `ln_${++lineSeq}`,
                    productId: l.productId ?? '',
                    variantId: l.variantId ?? '',
                    quantity: String(Number(l.quantity)),
                    unitPrice:
                        l.pricingSource === 'MANUAL_OVERRIDE'
                            ? String(Number(l.unitPrice))
                            : '',
                    pricingSource: l.pricingSource ?? 'DEFAULT_SRP',
                    discount: Number(l.discount)
                        ? String(Number(l.discount))
                        : '',
                    batchNumber: l.batchNumber ?? '',
                    lotNumber: l.lotNumber ?? '',
                    applyMaterialTracking: false,
                    barcode: l.barcode ?? '',
                    productExpiry: l.expiryDate
                        ? dayjs(l.expiryDate).format('YYYY-MM-DD')
                        : '',
                })),
            )
        } else {
            setSalesSourceId('')
            setShopId('')
            setPlatformName('')
            setOrderRef('')
            setTransactionDate(new Date())
            setCompanyId(companies.length === 1 ? companies[0].value : '')
            setBranchId('')
            setCustomerId('')
            setCustomerName('')
            setPaymentMethod('PLATFORM_PAYOUT')
            setSettlementRef('')
            setRemarks('')
            setIsCompanyInventory(true)
            setLines([blankLine()])
        }
    }, [isOpen, editing, companies])

    useEffect(() => {
        if (!isOpen || !salesSourceId || !companyId) {
            setShops([])
            setPlatformShops([])
            return
        }
        let cancelled = false
        fetchExternalPlatformShops({ salesSourceId })
            .then((rows) => {
                if (cancelled) return
                const activeShops = rows.filter((shop) => shop.isActive)
                const companyShops = activeShops.filter(
                    (shop) => shop.companyId === companyId,
                )
                setPlatformShops(activeShops)
                setShops(companyShops)
                setShopId((current) => {
                    if (companyShops.some((shop) => shop.id === current)) {
                        return current
                    }
                    return companyShops.length === 1 ? companyShops[0].id : ''
                })
            })
            .catch(() => {
                if (!cancelled) {
                    setShops([])
                    setPlatformShops([])
                }
            })
        return () => {
            cancelled = true
        }
    }, [isOpen, salesSourceId, companyId])

    // Catalog and customers are loaded once per opening.
    useEffect(() => {
        if (!isOpen) return
        listProducts({ activeOnly: true })
            .then(async (products) => {
                const options = products.flatMap((p) => {
                    const entry = (variant?: {
                        id: string
                        name: string
                        sku: string
                        price: number | null
                    }): CatalogOption => ({
                        value: catalogKey(p.id, variant?.id ?? ''),
                        label: `${p.name} ${variant?.name ?? ''} ${variant?.sku ?? p.sku}`,
                        productId: p.id,
                        variantId: variant?.id ?? '',
                        name: p.name,
                        variantName: variant?.name ?? '',
                        sku: variant?.sku ?? p.sku,
                        divisionId: p.divisionId,
                        price: variant?.price ?? p.price,
                        available: null,
                        stockState: null,
                        barcode: null,
                        primaryBatchNumber: null,
                        primaryLotNumber: null,
                        primaryProductExpiry: null,
                    })
                    return p.productConfig === 'VARIABLE' && p.variants?.length
                        ? p.variants.map(entry)
                        : [entry()]
                })
                setCatalog(options)
            })
            .catch(() => setStockError(true))
        getCustomers({ status: 'ACTIVE' })
            .then((list) =>
                setCustomers(
                    list.map((c) => ({
                        value: c.id,
                        label: `${c.companyName} · ${c.customerNumber}`,
                    })),
                ),
            )
            .catch(() => setCustomers([]))
    }, [isOpen])

    // Fulfillment-warehouse ATP (matches order confirmation), scoped by company/branch.
    useEffect(() => {
        if (!isOpen || !companyId) return
        let cancelled = false
        setStockError(false)
        const refresh = async () => {
            const options = catalog
            if (!options.length) return
            try {
                const stock = new Map<string, ExtPlatformStock>()
                for (let i = 0; i < options.length; i += STOCK_QUERY_LIMIT) {
                    const rows = await fetchExtPlatformStock(
                        options.slice(i, i + STOCK_QUERY_LIMIT).map((o) => ({
                            productId: o.productId,
                            variantId: o.variantId || undefined,
                        })),
                        {
                            companyId,
                            branchId: branchId || undefined,
                        },
                    )
                    rows.forEach((row) =>
                        stock.set(
                            catalogKey(row.productId, row.variantId ?? ''),
                            row,
                        ),
                    )
                }
                if (cancelled) return
                setCatalog((prev) =>
                    prev.map((o) => {
                        const row = stock.get(o.value)
                        return row
                            ? {
                                  ...o,
                                  available: row.availableQuantity,
                                  stockState: row.state,
                                  barcode: row.barcode ?? o.barcode,
                                  primaryBatchNumber:
                                      row.primaryBatchNumber ?? null,
                                  primaryLotNumber:
                                      row.primaryLotNumber ?? null,
                                  primaryProductExpiry:
                                      row.primaryProductExpiry ?? null,
                              }
                            : {
                                  ...o,
                                  available: null,
                                  stockState: null,
                              }
                    }),
                )
            } catch {
                if (!cancelled) setStockError(true)
            }
        }
        void refresh()
        return () => {
            cancelled = true
        }
    }, [isOpen, companyId, branchId, catalog.length])

    useEffect(() => {
        if (!isOpen || !companyId) {
            setBranches([])
            return
        }
        orgService
            .branches({ companyId, activeOnly: true })
            .then((list) =>
                setBranches(list.map((b) => ({ value: b.id, label: b.name }))),
            )
            .catch(() => setBranches([]))
    }, [isOpen, companyId])

    const catalogByKey = useMemo(
        () => new Map(catalog.map((c) => [c.value, c])),
        [catalog],
    )

    // Stock arrives after the product is chosen. Fill an untouched line from
    // the material batch so the external sale shows the same batch and lot.
    useEffect(() => {
        setLines((prev) => {
            let changed = false
            const next = prev.map((line) => {
                if (!line.applyMaterialTracking || !line.productId) return line
                if (
                    line.batchNumber.trim() ||
                    line.lotNumber.trim() ||
                    line.productExpiry.trim()
                ) {
                    return line
                }
                const option = catalogByKey.get(
                    catalogKey(line.productId, line.variantId),
                )
                if (
                    !option?.primaryBatchNumber &&
                    !option?.primaryLotNumber &&
                    !option?.primaryProductExpiry
                ) {
                    return line
                }
                changed = true
                return {
                    ...line,
                    batchNumber: option.primaryBatchNumber ?? '',
                    lotNumber: option.primaryLotNumber ?? '',
                    productExpiry: option.primaryProductExpiry ?? '',
                    barcode: line.barcode || option.barcode || '',
                }
            })
            return changed ? next : prev
        })
    }, [catalogByKey])
    const selectedSource = activeSources.find((s) => s.id === salesSourceId)
    const ymd = transactionDate
        ? dayjs(transactionDate).format('YYYY-MM-DD')
        : ''

    // Live SD tax determination: complete lines only, debounced.
    const previewInput = useMemo(() => {
        const ready = lines.filter((l) => l.productId && num(l.quantity) > 0)
        return {
            keys: ready.map((l) => l.key),
            sigs: ready.map(lineSignature),
            body: {
                companyId,
                salesSourceId: salesSourceId || undefined,
                shopId: shopId || undefined,
                branchId: branchId || undefined,
                transactionDate: ymd,
                isCompanyInventory,
                lines: ready.map((l) => ({
                    productId: l.productId,
                    variantId: l.variantId || undefined,
                    quantity: num(l.quantity),
                    ...(l.unitPrice.trim() !== ''
                        ? { unitPrice: num(l.unitPrice) }
                        : {}),
                    discount: num(l.discount),
                    ...(l.batchNumber.trim()
                        ? { batchNumber: l.batchNumber.trim() }
                        : {}),
                    ...(l.lotNumber.trim()
                        ? { lotNumber: l.lotNumber.trim() }
                        : {}),
                })),
            },
        }
    }, [
        lines,
        companyId,
        branchId,
        salesSourceId,
        shopId,
        ymd,
        isCompanyInventory,
    ])
    const previewKey = JSON.stringify(previewInput)

    useEffect(() => {
        if (
            !isOpen ||
            !previewInput.body.companyId ||
            !ymd ||
            previewInput.keys.length === 0
        ) {
            setPreview(null)
            setPreviewError('')
            setPreviewing(false)
            return
        }
        let cancelled = false
        setPreviewing(true)
        const timer = setTimeout(() => {
            previewExtPlatformTransaction(previewInput.body)
                .then((data) => {
                    if (cancelled) return
                    setPreview({
                        data,
                        keys: previewInput.keys,
                        sigs: previewInput.sigs,
                    })
                    setPreviewError('')
                })
                .catch((err) => {
                    if (cancelled) return
                    setPreview(null)
                    setPreviewError(
                        err instanceof Error
                            ? err.message
                            : 'Unable to calculate tax',
                    )
                })
                .finally(() => !cancelled && setPreviewing(false))
        }, PREVIEW_DEBOUNCE_MS)
        return () => {
            cancelled = true
            clearTimeout(timer)
        }
        // previewKey captures every input of the request.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isOpen, previewKey])

    const previewByKey = useMemo(() => {
        const map = new Map<string, ExtPlatformTaxPreviewLine>()
        const currentSig = new Map(lines.map((l) => [l.key, lineSignature(l)]))
        preview?.keys.forEach((key, i) => {
            const line = preview.data.lines[i]
            // Only keep results that were calculated for the line's current values.
            if (line && currentSig.get(key) === preview.sigs[i])
                map.set(key, line)
        })
        return map
    }, [preview, lines])

    const updateLine = (key: string, patch: Partial<DraftLine>) => {
        setLines((prev) =>
            prev.map((l) => (l.key === key ? { ...l, ...patch } : l)),
        )
        setLineErrors((prev) => {
            if (!prev[key]) return prev
            const next = { ...prev }
            delete next[key]
            return next
        })
    }

    const validate = () => {
        const nextErrors: HeaderErrors = {}
        const nextLineErrors: Record<string, string> = {}
        if (!salesSourceId)
            nextErrors.source = 'Choose where the sale happened.'
        if (!companyId) nextErrors.company = 'Company is required.'
        if (!transactionDate) nextErrors.date = 'Transaction date is required.'
        else if (dayjs(transactionDate).isAfter(dayjs(), 'day')) {
            nextErrors.date = 'Transaction date cannot be in the future.'
        }
        if (lines.length === 0) nextErrors.lines = 'Add at least one product.'
        for (const l of lines) {
            const qty = num(l.quantity)
            const previewLine = previewByKey.get(l.key)
            const price =
                previewLine && !('error' in previewLine)
                    ? previewLine.unitPrice
                    : num(l.unitPrice)
            const discount = num(l.discount)
            const linkError = previewByKey.get(l.key)?.error
            if (!l.productId) nextLineErrors[l.key] = 'Select a product.'
            else if (linkError) nextLineErrors[l.key] = linkError
            else if (!(qty > 0))
                nextLineErrors[l.key] = 'Quantity must be greater than zero.'
            else if (
                l.unitPrice.trim() === '' &&
                (!previewLine || 'error' in previewLine)
            )
                nextLineErrors[l.key] =
                    'Wait for shop pricing or the default SRP to be resolved.'
            else if (!Number.isFinite(price) || price < 0)
                nextLineErrors[l.key] =
                    'Selling price could not be resolved from shop pricing or the catalog SRP.'
            else if (discount < 0 || discount > qty * price) {
                nextLineErrors[l.key] =
                    'Discount cannot exceed the line amount.'
            }
        }
        setErrors(nextErrors)
        setLineErrors(nextLineErrors)
        return (
            Object.keys(nextErrors).length === 0 &&
            Object.keys(nextLineErrors).length === 0
        )
    }

    const handleSave = async () => {
        setSubmitError('')
        if (!validate()) return
        setSaving(true)
        const linePayload = lines.map((l) => ({
            productId: l.productId,
            variantId: l.variantId || undefined,
            quantity: num(l.quantity),
            ...(l.unitPrice.trim() !== ''
                ? { unitPrice: num(l.unitPrice) }
                : {}),
            discount: num(l.discount),
            ...(l.batchNumber.trim()
                ? { batchNumber: l.batchNumber.trim() }
                : {}),
            ...(l.lotNumber.trim() ? { lotNumber: l.lotNumber.trim() } : {}),
            ...(l.productExpiry.trim()
                ? { expiryDate: l.productExpiry.trim() }
                : {}),
        }))
        const common = {
            salesSourceId,
            shopId: shopId || undefined,
            externalPlatformName: platformName.trim() || undefined,
            externalOrderRef: orderRef.trim() || undefined,
            transactionDate: ymd,
            customerName: customerName.trim() || undefined,
            paymentMethod: paymentMethod || undefined,
            settlementReference: settlementRef.trim() || undefined,
            remarks: remarks.trim() || undefined,
            isCompanyInventory,
            lines: linePayload,
        }
        try {
            const saved = editing
                ? await updateExtPlatformTransaction(editing.id, {
                      ...common,
                      externalOrderRef: orderRef.trim(),
                      branchId: branchId || null,
                      customerId: customerId || null,
                  })
                : await createExtPlatformTransaction({
                      ...common,
                      companyId,
                      branchId: branchId || undefined,
                      customerId: customerId || undefined,
                  })
            onSaved(saved)
        } catch (err) {
            setSubmitError(
                err instanceof Error
                    ? err.message
                    : 'Unable to save transaction',
            )
        } finally {
            setSaving(false)
        }
    }

    const totals = preview?.data.totals
    const completeLines = lines.filter((l) => l.productId).length

    return (
        <FormDialog
            isOpen={isOpen}
            onClose={onClose}
            width={1180}
            icon={isEdit ? <HiOutlinePencilAlt /> : <HiOutlineDocumentAdd />}
            title={
                isEdit
                    ? `Edit ${editing?.transactionNumber}`
                    : 'Add External Platform Transaction'
            }
            description="Record a sale made on Shopee, Lazada, TikTok Shop or another channel. Tax is determined from each product's MM tax setup and FICO tax code."
            bodyClassName="bg-gray-50 dark:bg-gray-900/40"
            footer={
                <div className="flex w-full flex-wrap items-center justify-between gap-3">
                    <div className="text-sm text-gray-500">
                        {totals ? (
                            <>
                                Total{' '}
                                <span className="font-semibold heading-text tabular-nums">
                                    {money(totals.grandTotal)}
                                </span>{' '}
                                · {completeLines} product
                                {completeLines === 1 ? '' : 's'}
                            </>
                        ) : (
                            'Saved as Draft — confirm and approve it from the list.'
                        )}
                    </div>
                    <div className="flex gap-2">
                        <Button
                            type="button"
                            onClick={onClose}
                            disabled={saving}
                        >
                            Cancel
                        </Button>
                        <Button
                            type="button"
                            variant="solid"
                            loading={saving}
                            icon={<HiOutlineCheckCircle />}
                            onClick={() => void handleSave()}
                        >
                            {isEdit ? 'Save changes' : 'Save as draft'}
                        </Button>
                    </div>
                </div>
            }
        >
            {submitError ? (
                <Alert type="danger" showIcon className="mb-4">
                    {submitError}
                </Alert>
            ) : null}

            <div className="grid gap-4 lg:grid-cols-12">
                <div className="space-y-4 lg:col-span-8">
                    {/* 1. Channel */}
                    <Section
                        step={1}
                        icon={<HiOutlineGlobeAlt />}
                        title="Sales channel"
                        description="Where the customer bought. This label stays on every line and report."
                    >
                        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-5">
                            {activeSources.map((s) => {
                                const selected = s.id === salesSourceId
                                return (
                                    <button
                                        key={s.id}
                                        type="button"
                                        aria-pressed={selected}
                                        onClick={() => {
                                            setSalesSourceId(s.id)
                                            setShopId('')
                                            setErrors((e) => ({
                                                ...e,
                                                source: undefined,
                                            }))
                                        }}
                                        className={`relative flex flex-col items-center justify-center gap-1.5 rounded-lg border px-2 py-3 text-[11px] font-semibold uppercase tracking-wide transition ${
                                            selected
                                                ? `${sourceColorClass(s.badgeColor)} border-transparent ring-2 ring-primary`
                                                : 'border-gray-200 bg-white text-gray-600 hover:border-primary hover:text-primary dark:border-gray-600 dark:bg-gray-800 dark:text-gray-300'
                                        }`}
                                    >
                                        {selected ? (
                                            <HiOutlineCheckCircle className="absolute right-1.5 top-1.5 h-4 w-4 text-primary" />
                                        ) : null}
                                        <span className="flex h-9 w-9 items-center justify-center rounded-full bg-white text-gray-900 shadow-sm ring-1 ring-gray-100 dark:bg-gray-900 dark:text-white dark:ring-gray-700">
                                            <SourceIcon
                                                code={s.code}
                                                className="h-5 w-5"
                                            />
                                        </span>
                                        <span className="leading-tight text-center">
                                            {s.name}
                                        </span>
                                    </button>
                                )
                            })}
                        </div>
                        {salesSourceId && shops.length > 0 ? (
                            <div className="mt-4 max-w-md">
                                <FormItem label="Connected shop">
                                    <Select<Option>
                                        size="sm"
                                        isClearable
                                        placeholder="Use shop defaults"
                                        options={shops.map((shop) => ({
                                            value: shop.id,
                                            label: `${shop.name} · ${shop.code}`,
                                        }))}
                                        value={
                                            shops
                                                .map((shop) => ({
                                                    value: shop.id,
                                                    label: `${shop.name} · ${shop.code}`,
                                                }))
                                                .find(
                                                    (option) =>
                                                        option.value === shopId,
                                                ) ?? null
                                        }
                                        onChange={(option) =>
                                            setShopId(option?.value ?? '')
                                        }
                                    />
                                    <Hint>
                                        Shop rules and shop-specific product
                                        prices populate automatically.
                                    </Hint>
                                </FormItem>
                            </div>
                        ) : null}
                        {salesSourceId &&
                        companyId &&
                        platformShops.length > 0 &&
                        shops.length === 0 ? (
                            <Alert type="warning" showIcon className="mt-4">
                                This platform has connected shops, but none are
                                linked to the selected company. The configured
                                shop price will not apply to this transaction.
                                Connect a shop to{' '}
                                {companies.find((c) => c.value === companyId)
                                    ?.label ?? 'this company'}{' '}
                                in External platform pricing & fees, or choose
                                the company linked to the existing shop.
                            </Alert>
                        ) : null}
                        {errors.source ? (
                            <p className="mt-2 text-xs text-red-500">
                                {errors.source}
                            </p>
                        ) : null}

                        <div className="mt-4 grid gap-x-4 sm:grid-cols-3">
                            <FormItem label="External order reference">
                                <Input
                                    size="sm"
                                    placeholder="e.g. LZ-240812345"
                                    value={orderRef}
                                    onChange={(e) =>
                                        setOrderRef(e.target.value)
                                    }
                                />
                                <Hint>Must be unique per channel</Hint>
                            </FormItem>
                            <FormItem label="Store name (optional)">
                                <Input
                                    size="sm"
                                    placeholder={
                                        selectedSource?.code === 'OTHER'
                                            ? 'Name of the platform'
                                            : 'e.g. AWIC Official Store'
                                    }
                                    value={platformName}
                                    onChange={(e) =>
                                        setPlatformName(e.target.value)
                                    }
                                />
                            </FormItem>
                            <FormItem
                                label="Transaction date"
                                asterisk
                                invalid={Boolean(errors.date)}
                                errorMessage={errors.date}
                            >
                                <DatePicker
                                    size="sm"
                                    inputtable
                                    value={transactionDate}
                                    maxDate={new Date()}
                                    onChange={(d) => {
                                        setTransactionDate(d)
                                        setErrors((e) => ({
                                            ...e,
                                            date: undefined,
                                        }))
                                    }}
                                />
                            </FormItem>
                        </div>
                    </Section>

                    {/* 2. Seller and customer */}
                    <Section
                        step={2}
                        icon={<HiOutlineOfficeBuilding />}
                        title="Seller & customer"
                    >
                        <div className="grid gap-x-4 sm:grid-cols-2">
                            <FormItem
                                label="Company"
                                asterisk
                                invalid={Boolean(errors.company)}
                                errorMessage={errors.company}
                            >
                                <Select<Option>
                                    size="sm"
                                    isDisabled={isEdit}
                                    placeholder="Select company"
                                    options={companies}
                                    value={
                                        companies.find(
                                            (c) => c.value === companyId,
                                        ) ?? null
                                    }
                                    onChange={(o) => {
                                        setCompanyId(o?.value ?? '')
                                        setBranchId('')
                                        setErrors((e) => ({
                                            ...e,
                                            company: undefined,
                                        }))
                                    }}
                                />
                            </FormItem>
                            <FormItem label="Branch">
                                <Select<Option>
                                    size="sm"
                                    isClearable
                                    isDisabled={!companyId}
                                    placeholder={
                                        companyId
                                            ? 'Optional'
                                            : 'Select a company first'
                                    }
                                    options={branches}
                                    value={
                                        branches.find(
                                            (b) => b.value === branchId,
                                        ) ?? null
                                    }
                                    onChange={(o) =>
                                        setBranchId(o?.value ?? '')
                                    }
                                />
                            </FormItem>
                            <FormItem label="Customer master (optional)">
                                <Select<Option>
                                    size="sm"
                                    isClearable
                                    placeholder="Search customer…"
                                    options={customers}
                                    value={
                                        customers.find(
                                            (c) => c.value === customerId,
                                        ) ?? null
                                    }
                                    onChange={(o) => {
                                        setCustomerId(o?.value ?? '')
                                        if (o && !customerName.trim()) {
                                            setCustomerName(
                                                o.label.split(' · ')[0],
                                            )
                                        }
                                    }}
                                />
                            </FormItem>
                            <FormItem label="Customer name">
                                <Input
                                    size="sm"
                                    placeholder="Buyer name shown on the platform"
                                    value={customerName}
                                    onChange={(e) =>
                                        setCustomerName(e.target.value)
                                    }
                                />
                            </FormItem>
                        </div>
                    </Section>

                    {/* 3. Products */}
                    <Section
                        step={3}
                        icon={<HiOutlineCube />}
                        title="Products"
                        description="Products come from the SD Product Catalog. Each must be linked to an MM material, which supplies its tax classification."
                        action={
                            previewing ? (
                                <span className="flex items-center gap-1.5 text-xs text-gray-500">
                                    <Spinner size={14} /> Calculating tax…
                                </span>
                            ) : null
                        }
                    >
                        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-gray-50 px-3 py-2 dark:bg-gray-900/40">
                            <div className="text-xs text-gray-600 dark:text-gray-300">
                                <span className="font-semibold">
                                    Whose stock was sold?
                                </span>{' '}
                                {isCompanyInventory
                                    ? 'Only products in stock can be picked and quantities cannot exceed MM availability. The stock is reserved on confirmation and deducted from MM when the shipment is confirmed.'
                                    : 'Third-party stock: company inventory is not checked or affected.'}
                            </div>
                            <Segment
                                size="sm"
                                value={isCompanyInventory ? 'company' : 'third'}
                                onChange={(v) =>
                                    setIsCompanyInventory(v === 'company')
                                }
                            >
                                <Segment.Item value="company">
                                    Company-owned
                                </Segment.Item>
                                <Segment.Item value="third">
                                    Third-party
                                </Segment.Item>
                            </Segment>
                        </div>
                        {stockError ? (
                            <Alert type="warning" showIcon className="mb-3">
                                Stock levels could not be loaded. Availability
                                is still checked when the tax is calculated and
                                when you save.
                            </Alert>
                        ) : null}

                        {/* Same border + padding as the rows so headings sit over their inputs. */}
                        <div className="hidden grid-cols-12 gap-2 border border-transparent px-2 pb-1.5 text-[11px] font-semibold uppercase tracking-wide text-gray-400 md:grid">
                            <div className="col-span-4">Product</div>
                            <div className="col-span-2 text-right">Qty</div>
                            <div className="col-span-2 text-right">
                                Unit price
                            </div>
                            <div className="col-span-2 text-right">
                                Discount
                            </div>
                            <div className="col-span-2 pr-7 text-right">
                                Amount
                            </div>
                        </div>

                        <div className="space-y-2">
                            {lines.map((line, index) => {
                                const item = catalogByKey.get(
                                    catalogKey(line.productId, line.variantId),
                                )
                                const result = previewByKey.get(line.key)
                                const tax =
                                    result?.error === undefined
                                        ? result
                                        : undefined
                                const estimate = provisionalAmount(line)
                                const error =
                                    lineErrors[line.key] ?? result?.error
                                return (
                                    <div
                                        key={line.key}
                                        className={`rounded-lg border p-2 ${error ? 'border-red-300 bg-red-50/50 dark:border-red-500/50 dark:bg-red-500/5' : 'border-gray-200 dark:border-gray-700'}`}
                                    >
                                        <div className="grid grid-cols-12 items-start gap-2">
                                            <div className="col-span-12 md:col-span-4">
                                                <Select<CatalogOption>
                                                    size="sm"
                                                    placeholder={`Product ${index + 1} — search name or SKU`}
                                                    options={catalog}
                                                    value={item ?? null}
                                                    isOptionDisabled={(o) =>
                                                        isCompanyInventory &&
                                                        isOutOfStock(o)
                                                    }
                                                    formatOptionLabel={(
                                                        o,
                                                        { context },
                                                    ) =>
                                                        // One line in the control keeps it the same height as the inputs beside it.
                                                        context === 'value' ? (
                                                            <span className="truncate">
                                                                {o.name}
                                                                {o.variantName
                                                                    ? ` — ${o.variantName}`
                                                                    : ''}
                                                            </span>
                                                        ) : (
                                                            <div className="min-w-0">
                                                                <div className="truncate text-sm">
                                                                    {o.name}
                                                                    {o.variantName ? (
                                                                        <span className="text-gray-500">
                                                                            {' '}
                                                                            —{' '}
                                                                            {
                                                                                o.variantName
                                                                            }
                                                                        </span>
                                                                    ) : null}
                                                                </div>
                                                                <div className="flex items-center justify-between gap-2 text-xs text-gray-500">
                                                                    <span className="truncate">
                                                                        {o.sku}{' '}
                                                                        ·{' '}
                                                                        {money(
                                                                            o.price,
                                                                        )}
                                                                    </span>
                                                                    <StockChip
                                                                        option={
                                                                            o
                                                                        }
                                                                    />
                                                                </div>
                                                            </div>
                                                        )
                                                    }
                                                    onChange={(o) =>
                                                        updateLine(line.key, {
                                                            productId:
                                                                o?.productId ??
                                                                '',
                                                            variantId:
                                                                o?.variantId ??
                                                                '',
                                                            // Blank means server-resolved shop pricing or default SRP.
                                                            unitPrice: '',
                                                            pricingSource:
                                                                'DEFAULT_SRP',
                                                            applyMaterialTracking: true,
                                                            batchNumber:
                                                                o?.primaryBatchNumber ??
                                                                '',
                                                            lotNumber:
                                                                o?.primaryLotNumber ??
                                                                '',
                                                            barcode:
                                                                o?.barcode ??
                                                                '',
                                                            productExpiry:
                                                                o?.primaryProductExpiry ??
                                                                '',
                                                        })
                                                    }
                                                />
                                            </div>
                                            <div className="col-span-6 sm:col-span-4 md:col-span-2">
                                                <span className="mb-1 block text-[11px] font-semibold uppercase tracking-wide text-gray-400 md:hidden">
                                                    Qty
                                                </span>
                                                <Input
                                                    size="sm"
                                                    type="number"
                                                    min={0}
                                                    step="any"
                                                    className="text-right"
                                                    value={line.quantity}
                                                    onChange={(e) =>
                                                        updateLine(line.key, {
                                                            quantity:
                                                                e.target.value,
                                                        })
                                                    }
                                                />
                                            </div>
                                            <div className="col-span-6 sm:col-span-4 md:col-span-2">
                                                <span className="mb-1 block text-[11px] font-semibold uppercase tracking-wide text-gray-400 md:hidden">
                                                    Unit price
                                                </span>
                                                <Input
                                                    size="sm"
                                                    type="number"
                                                    min={0}
                                                    step="any"
                                                    prefix="₱"
                                                    placeholder="0.00"
                                                    className="text-right"
                                                    value={line.unitPrice}
                                                    onChange={(e) =>
                                                        updateLine(line.key, {
                                                            unitPrice:
                                                                e.target.value,
                                                            pricingSource:
                                                                e.target.value.trim()
                                                                    ? 'MANUAL_OVERRIDE'
                                                                    : 'DEFAULT_SRP',
                                                        })
                                                    }
                                                />
                                                <p className="mt-1 text-right text-[11px] text-gray-400">
                                                    {tax && !('error' in tax)
                                                        ? `SRP ${money(tax.originalSrp ?? 0)} · ${tax.configuredPlatformPrice != null ? `Shop ${money(tax.configuredPlatformPrice)}` : 'No shop price'} · Final ${money(tax.unitPrice)}`
                                                        : 'Leave blank to use shop pricing, then default SRP.'}
                                                </p>
                                            </div>
                                            <div className="col-span-6 sm:col-span-4 md:col-span-2">
                                                <span className="mb-1 block text-[11px] font-semibold uppercase tracking-wide text-gray-400 md:hidden">
                                                    Discount
                                                </span>
                                                <Input
                                                    size="sm"
                                                    type="number"
                                                    min={0}
                                                    step="any"
                                                    prefix="₱"
                                                    placeholder="0.00"
                                                    className="text-right"
                                                    value={line.discount}
                                                    onChange={(e) =>
                                                        updateLine(line.key, {
                                                            discount:
                                                                e.target.value,
                                                        })
                                                    }
                                                />
                                            </div>
                                            <div className="col-span-6 flex items-start justify-between gap-1 sm:col-span-4 md:col-span-2">
                                                <span className="mb-1 block text-[11px] font-semibold uppercase tracking-wide text-gray-400 md:hidden">
                                                    Amount
                                                </span>
                                                <div className="min-w-0 text-right">
                                                    <div className="text-sm font-semibold tabular-nums heading-text">
                                                        {tax ? (
                                                            money(
                                                                tax.grossAmount,
                                                            )
                                                        ) : estimate !==
                                                          null ? (
                                                            <span
                                                                className="font-medium text-gray-500 dark:text-gray-400"
                                                                title="Estimate: qty × price − discount. Tax is applied once it has been calculated."
                                                            >
                                                                {money(
                                                                    estimate,
                                                                )}
                                                            </span>
                                                        ) : (
                                                            '—'
                                                        )}
                                                    </div>
                                                    {tax ? (
                                                        <div className="mt-0.5 flex justify-end">
                                                            <TaxClassTag
                                                                classification={
                                                                    tax.taxClassification
                                                                }
                                                                taxCode={
                                                                    tax.taxCode
                                                                }
                                                                taxRate={
                                                                    tax.taxRate
                                                                }
                                                            />
                                                        </div>
                                                    ) : null}
                                                </div>
                                                <Button
                                                    size="xs"
                                                    variant="plain"
                                                    type="button"
                                                    aria-label={`Remove product ${index + 1}`}
                                                    icon={<HiOutlineTrash />}
                                                    className="shrink-0 text-gray-400 hover:text-red-500"
                                                    disabled={
                                                        lines.length === 1
                                                    }
                                                    onClick={() =>
                                                        setLines((prev) =>
                                                            prev.filter(
                                                                (l) =>
                                                                    l.key !==
                                                                    line.key,
                                                            ),
                                                        )
                                                    }
                                                />
                                            </div>
                                        </div>
                                        <div className="mt-2 grid grid-cols-[repeat(auto-fit,minmax(min(100%,14rem),1fr))] gap-2">
                                            <FormItem
                                                className="hidden"
                                                label="Platform price configured in Settings"
                                            >
                                                <Input
                                                    size="sm"
                                                    type="number"
                                                    min={0}
                                                    step="0.01"
                                                    prefix="₱"
                                                    placeholder="Default SRP"
                                                    value=""
                                                    disabled
                                                />
                                                <Hint>
                                                    Manage persistent platform
                                                    prices in External platform
                                                    pricing &amp; fees.
                                                </Hint>
                                            </FormItem>
                                            <FormItem
                                                className="min-w-0"
                                                label="Barcode (from product)"
                                            >
                                                <Input
                                                    size="sm"
                                                    readOnly
                                                    className="min-w-0 font-mono"
                                                    value={line.barcode}
                                                    placeholder={
                                                        line.productId
                                                            ? 'No barcode on file'
                                                            : 'Choose a product'
                                                    }
                                                />
                                            </FormItem>
                                            <FormItem
                                                className="min-w-0"
                                                label="Product expiry"
                                            >
                                                <DatePicker
                                                    size="sm"
                                                    inputtable
                                                    placeholder={
                                                        line.productId
                                                            ? 'Optional — batch or manual'
                                                            : 'Choose a product'
                                                    }
                                                    value={
                                                        line.productExpiry
                                                            ? dayjs(
                                                                  line.productExpiry,
                                                                  'YYYY-MM-DD',
                                                                  true,
                                                              ).toDate()
                                                            : null
                                                    }
                                                    onChange={(d) =>
                                                        updateLine(line.key, {
                                                            applyMaterialTracking: false,
                                                            productExpiry: d
                                                                ? dayjs(
                                                                      d,
                                                                  ).format(
                                                                      'YYYY-MM-DD',
                                                                  )
                                                                : '',
                                                        })
                                                    }
                                                />
                                            </FormItem>
                                            <FormItem
                                                className="min-w-0"
                                                label="Batch # (optional)"
                                            >
                                                <TrackingNumberInput
                                                    size="sm"
                                                    value={line.batchNumber}
                                                    placeholder="Assigned during picking"
                                                    onChange={(value) =>
                                                        updateLine(line.key, {
                                                            applyMaterialTracking: false,
                                                            batchNumber: value,
                                                        })
                                                    }
                                                />
                                            </FormItem>
                                            <FormItem
                                                className="min-w-0"
                                                label="Lot # (optional)"
                                            >
                                                <TrackingNumberInput
                                                    size="sm"
                                                    value={line.lotNumber}
                                                    placeholder="Assigned during picking"
                                                    onChange={(value) =>
                                                        updateLine(line.key, {
                                                            applyMaterialTracking: false,
                                                            lotNumber: value,
                                                        })
                                                    }
                                                />
                                            </FormItem>
                                        </div>
                                        <p className="mt-2 px-1 text-[11px] text-gray-500">
                                            Filled from the material when a
                                            batch or lot already exists. Type a
                                            new batch or lot to add it to the
                                            material on save. Leave both blank
                                            to let MM allocate stock during
                                            picking.
                                        </p>
                                        {tax ? (
                                            <p className="mt-1 flex flex-wrap justify-between gap-x-3 px-1 text-[11px] text-gray-500 tabular-nums">
                                                <span>
                                                    MM material{' '}
                                                    {tax.materialCode}
                                                </span>
                                                <span>
                                                    {[
                                                        tax.taxAmount > 0
                                                            ? `VAT ${money(tax.taxAmount)}`
                                                            : '',
                                                        tax.calculationMethod ===
                                                        'TAX_INCLUSIVE'
                                                            ? 'price includes VAT'
                                                            : tax.calculationMethod
                                                              ? 'VAT added on top'
                                                              : '',
                                                    ]
                                                        .filter(Boolean)
                                                        .join(' · ')}
                                                </span>
                                            </p>
                                        ) : null}
                                        {error ? (
                                            <p className="mt-1 flex items-center gap-1 px-1 text-xs text-red-500">
                                                <HiOutlineExclamationCircle />{' '}
                                                {error}
                                            </p>
                                        ) : null}
                                    </div>
                                )
                            })}
                        </div>

                        <button
                            type="button"
                            onClick={() =>
                                setLines((prev) => [...prev, blankLine()])
                            }
                            className="mt-3 flex w-full items-center justify-center gap-1.5 rounded-lg border border-dashed border-gray-300 py-2 text-sm font-medium text-gray-500 transition hover:border-primary hover:text-primary dark:border-gray-600"
                        >
                            <HiOutlinePlus /> Add product
                        </button>
                        {errors.lines ? (
                            <p className="mt-2 text-xs text-red-500">
                                {errors.lines}
                            </p>
                        ) : null}
                        {previewError ? (
                            <Alert type="warning" showIcon className="mt-3">
                                {previewError}
                            </Alert>
                        ) : null}
                    </Section>

                    {/* 4. Payment */}
                    <Section
                        step={4}
                        icon={<HiOutlineCreditCard />}
                        title="Payment & settlement"
                        description="Configured shop and platform deductions are applied automatically in the transaction preview."
                    >
                        <div className="grid gap-x-4 sm:grid-cols-2">
                            <FormItem label={paymentMethod === 'PLATFORM_PAYOUT' ? 'Settlement method' : 'Payment method'}>
                                <Select<Option>
                                    size="sm"
                                    isClearable
                                    options={PAYMENT_METHODS}
                                    value={
                                        PAYMENT_METHODS.find(
                                            (p) => p.value === paymentMethod,
                                        ) ?? null
                                    }
                                    onChange={(o) =>
                                        setPaymentMethod(o?.value ?? '')
                                    }
                                />
                            </FormItem>
                            <FormItem label="Settlement / payout reference">
                                <Input
                                    size="sm"
                                    placeholder="Payout or statement ID"
                                    value={settlementRef}
                                    onChange={(e) =>
                                        setSettlementRef(e.target.value)
                                    }
                                />
                            </FormItem>
                        </div>
                        <FormItem label="Remarks" className="mb-0">
                            <Input
                                textArea
                                rows={2}
                                placeholder="Notes for the approver"
                                value={remarks}
                                onChange={(e) => setRemarks(e.target.value)}
                            />
                        </FormItem>
                    </Section>
                </div>

                {/* Summary */}
                <aside className="lg:col-span-4">
                    <div className="space-y-4 lg:sticky lg:top-0">
                        <div className="rounded-xl border border-gray-200 bg-white p-4 dark:border-gray-700 dark:bg-gray-800">
                            <div className="mb-3 flex items-center justify-between">
                                <h5 className="text-sm font-semibold heading-text">
                                    Transaction summary
                                </h5>
                                {previewing ? <Spinner size={16} /> : null}
                            </div>
                            <div className="mb-3 flex flex-wrap items-center gap-2 text-xs text-gray-500">
                                {selectedSource ? (
                                    <SourceBadge source={selectedSource} />
                                ) : (
                                    <span className="italic">
                                        No channel selected
                                    </span>
                                )}
                                {orderRef.trim() ? (
                                    <span>#{orderRef.trim()}</span>
                                ) : null}
                                {ymd ? (
                                    <span>
                                        {dayjs(ymd).format('MMM D, YYYY')}
                                    </span>
                                ) : null}
                            </div>

                            {totals ? (
                                <div
                                    className={`transition-opacity ${previewing ? 'opacity-50' : ''}`}
                                    aria-busy={previewing}
                                >
                                    <SummaryRow
                                        label="Gross sales"
                                        value={totals.grossSales}
                                    />
                                    <SummaryRow
                                        label="Discounts"
                                        value={totals.discount}
                                        negative
                                        muted
                                    />
                                    <div className="my-2 border-t border-dashed border-gray-200 dark:border-gray-700" />
                                    <SummaryRow
                                        label="VATable sales"
                                        value={totals.taxableSales}
                                        muted
                                    />
                                    <SummaryRow
                                        label="VAT amount"
                                        value={totals.vatAmount}
                                        muted
                                    />
                                    <SummaryRow
                                        label="VAT-exempt sales"
                                        value={totals.exemptSales}
                                        muted
                                    />
                                    <SummaryRow
                                        label="Zero-rated sales"
                                        value={totals.zeroRatedSales}
                                        muted
                                    />
                                    {totals.taxUnconfiguredSales > 0 ? (
                                        <SummaryRow
                                            label="Tax not configured"
                                            value={totals.taxUnconfiguredSales}
                                            muted
                                        />
                                    ) : null}
                                    {totals.nonTaxableSales > 0 ? (
                                        <SummaryRow
                                            label="Non-VAT sales"
                                            value={totals.nonTaxableSales}
                                            muted
                                        />
                                    ) : null}
                                    <div className="my-2 border-t border-gray-200 dark:border-gray-700" />
                                    <SummaryRow
                                        label="Net of VAT"
                                        value={totals.netAmount}
                                        muted
                                    />
                                    <div className="flex items-center justify-between py-1">
                                        <span className="text-sm font-semibold heading-text">
                                            Total amount
                                        </span>
                                        <span className="text-xl font-bold tabular-nums heading-text">
                                            {money(totals.grandTotal)}
                                        </span>
                                    </div>
                                    <div className="mt-2 rounded-lg bg-gray-50 p-2.5 dark:bg-gray-900/40">
                                        <SummaryRow
                                            label="Platform fees"
                                            value={totals.platformFees}
                                            negative
                                            muted
                                        />
                                        <SummaryRow
                                            label="Expected settlement"
                                            value={totals.netSettlement}
                                            strong
                                        />
                                        {totals?.feeBreakdown?.length ? (
                                            <div className="mt-3 border-t border-dashed border-gray-200 pt-3 dark:border-gray-700">
                                                <div className="mb-2 flex items-center justify-between gap-2">
                                                    <span className="text-[11px] font-semibold uppercase tracking-wide text-gray-500">
                                                        Configured deductions
                                                    </span>
                                                    <span className="rounded-full bg-primary/[0.08] px-2 py-0.5 text-[10px] font-semibold text-primary">
                                                        {
                                                            totals.feeBreakdown
                                                                .length
                                                        }{' '}
                                                        {totals.feeBreakdown
                                                            .length === 1
                                                            ? 'rule'
                                                            : 'rules'}
                                                    </span>
                                                </div>
                                                <div className="space-y-2">
                                                    {totals.feeBreakdown.map(
                                                        (fee, feeIndex) => {
                                                            const target =
                                                                fee.productId
                                                                    ? (catalog.find(
                                                                          (
                                                                              option,
                                                                          ) =>
                                                                              option.productId ===
                                                                              fee.productId,
                                                                      )?.name ??
                                                                      'Product-specific rule')
                                                                    : 'All products'
                                                            const amount =
                                                                fee.estimatedAmount +
                                                                fee.taxAmount
                                                            return (
                                                                <div
                                                                    key={`${fee.code}-${fee.productId ?? 'all'}-${feeIndex}`}
                                                                    className="rounded-lg border border-gray-200 bg-white px-2.5 py-2 text-[11px] dark:border-gray-700 dark:bg-gray-800/70"
                                                                >
                                                                    <div className="flex items-start justify-between gap-3">
                                                                        <div className="min-w-0">
                                                                            <p className="truncate font-semibold text-gray-700 dark:text-gray-200">
                                                                                {
                                                                                    fee.name
                                                                                }
                                                                            </p>
                                                                            <p className="mt-0.5 truncate text-[10px] text-gray-500">
                                                                                {
                                                                                    fee.code
                                                                                }{' '}
                                                                                ·{' '}
                                                                                {humanizeFeeCode(
                                                                                    fee.classification,
                                                                                )}
                                                                            </p>
                                                                        </div>
                                                                        <span className="shrink-0 font-semibold tabular-nums text-gray-700 dark:text-gray-200">
                                                                            {money(
                                                                                amount,
                                                                            )}
                                                                        </span>
                                                                    </div>
                                                                    <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[10px] text-gray-500">
                                                                        <span className="rounded-full bg-gray-100 px-1.5 py-0.5 dark:bg-gray-700">
                                                                            {
                                                                                target
                                                                            }
                                                                        </span>
                                                                        <span>
                                                                            {fee.calculationMethod ===
                                                                            'PERCENTAGE'
                                                                                ? `${fee.rate}%`
                                                                                : money(
                                                                                      fee.fixedAmount,
                                                                                  )}
                                                                        </span>
                                                                        <span>
                                                                            {fee.applicationScope ===
                                                                            'PER_ITEM'
                                                                                ? 'Per item'
                                                                                : 'Per order'}
                                                                        </span>
                                                                        {fee.taxAmount >
                                                                        0 ? (
                                                                            <span>
                                                                                Tax{' '}
                                                                                {money(
                                                                                    fee.taxAmount,
                                                                                )}
                                                                            </span>
                                                                        ) : null}
                                                                        {fee
                                                                            .lineNumbers
                                                                            ?.length ? (
                                                                            <span>
                                                                                Line
                                                                                {fee
                                                                                    .lineNumbers
                                                                                    .length ===
                                                                                1
                                                                                    ? ''
                                                                                    : 's'}{' '}
                                                                                {fee.lineNumbers.join(
                                                                                    ', ',
                                                                                )}
                                                                            </span>
                                                                        ) : null}
                                                                    </div>
                                                                </div>
                                                            )
                                                        },
                                                    )}
                                                </div>
                                            </div>
                                        ) : null}
                                    </div>
                                </div>
                            ) : (
                                <div className="rounded-lg border border-dashed border-gray-200 px-3 py-8 text-center text-xs text-gray-400 dark:border-gray-700">
                                    {companyId
                                        ? 'Add a product with quantity and price to see the tax breakdown.'
                                        : 'Select a company and add products to see the tax breakdown.'}
                                </div>
                            )}
                        </div>

                        {totals && totals.nonTaxableSales > 0 ? (
                            <Alert type="warning" showIcon>
                                Some products have no tax setup, so no VAT was
                                calculated for them. Set their tax
                                classification and FICO tax code in MM Material
                                Master.
                            </Alert>
                        ) : null}

                        <p className="px-1 text-[11px] leading-relaxed text-gray-400">
                            Tax comes from SD tax determination: each
                            material&apos;s MM tax classification and the FICO
                            rate in force on the transaction date. The channel
                            never changes the tax.
                        </p>
                    </div>
                </aside>
            </div>
        </FormDialog>
    )
}
