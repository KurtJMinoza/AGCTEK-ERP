'use client'

import {
    useCallback,
    useEffect,
    useMemo,
    useState,
    type ReactNode,
} from 'react'
import {
    HiOutlineArchive,
    HiOutlineCalendar,
    HiOutlineCheckCircle,
    HiOutlineChevronLeft,
    HiOutlineChevronRight,
    HiOutlineClipboardList,
    HiOutlineCollection,
    HiOutlineCube,
    HiOutlineEye,
    HiOutlineInformationCircle,
    HiOutlinePencil,
    HiOutlinePlus,
    HiOutlineRefresh,
    HiOutlineSearch,
    HiOutlineStop,
    HiOutlineTag,
    HiOutlineTrash,
} from 'react-icons/hi'
import PageContainer from '@/components/shared/PageContainer'
import PageHeader from '@/components/shared/PageHeader'
import { type ColumnDef } from '@/components/shared/DataTable'
import FormDialog from '@/components/shared/FormDialog'
import StatusBadge, { type StatusTone } from '@/components/shared/StatusBadge'
import Card from '@/components/ui/Card'
import Button from '@/components/ui/Button'
import Input from '@/components/ui/Input'
import Select from '@/components/ui/Select'
import Tabs from '@/components/ui/Tabs'
import Alert from '@/components/ui/Alert'
import Tag from '@/components/ui/Tag'
import { FormItem } from '@/components/ui/Form'
import Notification from '@/components/ui/Notification'
import toast from '@/components/ui/toast'
import useResourceAccess from '@/utils/hooks/useResourceAccess'
import usePermissions from '@/utils/hooks/usePermissions'
import { sdParentBreadcrumbs } from '../utils/sdPageUi'
import SdDataTable from '../components/SdDataTable'
import { formatSdDate, formatSdMoney } from '../components/SdDataTableCells'
import { useSalesBranches } from '../hooks/useSalesBranches'
import {
    listProducts,
    type SdProductRecord,
} from '../services/productCatalogService'
import {
    assignDiscountCategories,
    assignDiscountProducts,
    createDiscountTemplate,
    getDiscountTemplate,
    listDiscountHistory,
    listDiscountTemplates,
    numericDiscountValue,
    previewDiscounts,
    setDiscountTemplateStatus,
    unassignDiscountCategory,
    unassignDiscountProduct,
    updateDiscountTemplate,
    type DiscountHistoryRow,
    type DiscountPreviewRow,
    type DiscountStatus,
    type DiscountTemplateDetail,
    type DiscountTemplateListRow,
    type DiscountType,
} from '../services/discountService'

const ROUTE_PATH = '/modules/sd/discounts'
const SEARCH_DEBOUNCE_MS = 350

type Option<T extends string> = { value: T; label: string }
type CategoryOption = Option<string> & {
    categoryName: string
    productCount: number
}
type ProductAssignmentState =
    | 'AVAILABLE'
    | 'DIRECT_ASSIGNED'
    | 'CATEGORY_COVERED'
type ProductAssignmentOption = Option<string> & {
    sku: string
    name: string
    categoryCode: string
    categoryName: string
    assignmentState: ProductAssignmentState
    coveredByCategory: string | null
}

const STATUS_META: Record<DiscountStatus, { label: string; tone: StatusTone }> =
    {
        ACTIVE: { label: 'Active', tone: 'success' },
        INACTIVE: { label: 'Inactive', tone: 'warning' },
        ARCHIVED: { label: 'Archived', tone: 'default' },
    }

const STATUS_FILTER_OPTIONS: Option<string>[] = [
    { value: '', label: 'All statuses' },
    { value: 'ACTIVE', label: 'Active' },
    { value: 'INACTIVE', label: 'Inactive' },
    { value: 'ARCHIVED', label: 'Archived' },
]

const DISCOUNT_TYPE_OPTIONS: Option<DiscountType>[] = [
    { value: 'PERCENT', label: 'Percent (%)' },
    { value: 'FIXED_AMOUNT', label: 'Fixed amount (₱)' },
]

const notify = (type: 'success' | 'danger', title: string, message: string) =>
    toast.push(
        <Notification type={type} title={title} closable>
            {message}
        </Notification>,
        { placement: 'top-end' },
    )

const toDateInput = (value: string | null) => (value ? value.slice(0, 10) : '')
const todayInput = () => new Date().toISOString().slice(0, 10)

const normalizeCategoryCode = (value: string | null | undefined) =>
    (value ?? '')
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')

const formatTypeValue = (row: DiscountTemplateListRow) => {
    const value = numericDiscountValue(row.value)
    if (row.discountType === 'PERCENT') return `${value}% off`
    return `${formatSdMoney(value)} off`
}

const formatValidity = (row: DiscountTemplateListRow) => {
    const from = row.validFrom ? formatSdDate(row.validFrom) : null
    const to = row.validTo ? formatSdDate(row.validTo) : null
    if (!from && !to) return 'No limits'
    return `${from ?? '…'} → ${to ?? 'open'}`
}

type AssignmentSummary = {
    directProducts: number
    categoryRules: number
    categoryProducts: number
}

/** Same category-ownership rule as the backend resolver, used for display only. */
const summarizeAssignments = (
    row: DiscountTemplateListRow,
    products: SdProductRecord[],
): AssignmentSummary => ({
    directProducts: row._count?.productAssignments ?? 0,
    categoryRules: row._count?.categoryAssignments ?? 0,
    categoryProducts: new Set(
        row.categoryAssignments?.flatMap((assignment) =>
            products
                .filter(
                    (product) =>
                        normalizeCategoryCode(product.category) ===
                        normalizeCategoryCode(assignment.categoryCode),
                )
                .map((product) => product.id),
        ) ?? [],
    ).size,
})

type TemplateRowActionsProps = {
    row: DiscountTemplateListRow
    canManage: boolean
    canAssign: boolean
    canActivate: boolean
    busy: boolean
    onEdit: (row: DiscountTemplateListRow) => void
    onAssignments: (row: DiscountTemplateListRow) => void
    onChangeStatus: (
        row: DiscountTemplateListRow,
        status: DiscountStatus,
    ) => void
}

/** Shared action cluster so the table and the mobile cards stay identical. */
const TemplateRowActions = ({
    row,
    canManage,
    canAssign,
    canActivate,
    busy,
    onEdit,
    onAssignments,
    onChangeStatus,
}: TemplateRowActionsProps) => (
    <div className="flex items-center justify-end gap-1">
        {canManage && row.status !== 'ARCHIVED' ? (
            <Button
                size="xs"
                variant="plain"
                icon={<HiOutlinePencil />}
                title="Edit"
                aria-label={`Edit ${row.code}`}
                onClick={() => onEdit(row)}
            />
        ) : null}
        {canAssign && row.status !== 'ARCHIVED' ? (
            <Button
                size="xs"
                variant="plain"
                icon={<HiOutlineTag />}
                title="Assignments"
                aria-label={`Assignments for ${row.code}`}
                onClick={() => onAssignments(row)}
            />
        ) : null}
        {canActivate && row.status === 'INACTIVE' ? (
            <Button
                size="xs"
                variant="plain"
                icon={<HiOutlineCheckCircle />}
                title="Activate"
                aria-label={`Activate ${row.code}`}
                loading={busy}
                onClick={() => onChangeStatus(row, 'ACTIVE')}
            />
        ) : null}
        {canActivate && row.status === 'ACTIVE' ? (
            <Button
                size="xs"
                variant="plain"
                icon={<HiOutlineStop />}
                title="Deactivate"
                aria-label={`Deactivate ${row.code}`}
                loading={busy}
                onClick={() => onChangeStatus(row, 'INACTIVE')}
            />
        ) : null}
        {canActivate &&
        (row.status === 'ACTIVE' || row.status === 'INACTIVE') ? (
            <Button
                size="xs"
                variant="plain"
                icon={<HiOutlineArchive />}
                title="Archive"
                aria-label={`Archive ${row.code}`}
                loading={busy}
                onClick={() => onChangeStatus(row, 'ARCHIVED')}
            />
        ) : null}
    </div>
)

const TemplateStatus = ({ status }: { status: DiscountStatus }) => {
    const meta = STATUS_META[status]
    return (
        <span className="inline-flex items-center gap-1.5">
            {status === 'ACTIVE' ? (
                <span className="relative flex h-1.5 w-1.5" aria-hidden>
                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75 motion-reduce:animate-none" />
                    <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-emerald-500" />
                </span>
            ) : null}
            <StatusBadge tone={meta.tone}>{meta.label}</StatusBadge>
        </span>
    )
}

const TemplateAssignmentBadges = ({
    summary,
}: {
    summary: AssignmentSummary
}) => (
    <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-gray-600 dark:text-gray-300">
        <span className="inline-flex items-center gap-1 rounded-md bg-gray-100 px-1.5 py-0.5 dark:bg-gray-800">
            <HiOutlineCube className="text-xs" />
            {summary.directProducts} direct
        </span>
        <span className="inline-flex items-center gap-1 rounded-md bg-gray-100 px-1.5 py-0.5 dark:bg-gray-800">
            <HiOutlineCollection className="text-xs" />
            {summary.categoryRules} rule
            {summary.categoryRules === 1 ? '' : 's'}
        </span>
        {summary.categoryRules > 0 ? (
            <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 px-1.5 py-0.5 text-emerald-700 dark:bg-emerald-900/20 dark:text-emerald-300">
                {summary.categoryProducts} covered
            </span>
        ) : null}
    </div>
)

type MobileDiscountTemplateCardProps = TemplateRowActionsProps & {
    summary: AssignmentSummary
    index: number
}

const MobileDiscountTemplateCard = ({
    row,
    summary,
    index,
    canManage,
    canAssign,
    canActivate,
    busy,
    onEdit,
    onAssignments,
    onChangeStatus,
}: MobileDiscountTemplateCardProps) => (
    <article
        className="group/template animate-mm-row-in overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm transition-all duration-200 hover:-translate-y-0.5 hover:shadow-md motion-reduce:animate-none motion-reduce:transition-none dark:border-gray-700 dark:bg-gray-900/30"
        style={{ animationDelay: `${Math.min(index, 12) * 45}ms` }}
    >
        <div className="p-4">
            <div className="flex items-start gap-3">
                <span className="mt-0.5 grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary transition-transform duration-200 group-hover/template:rotate-6 motion-reduce:transition-none dark:bg-primary/15">
                    <HiOutlineTag className="text-lg" />
                </span>
                <div className="min-w-0 flex-1">
                    <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                            <p className="truncate font-mono text-[11px] font-semibold uppercase tracking-wide text-primary">
                                {row.code}
                            </p>
                            <p className="truncate text-sm font-semibold text-gray-900 dark:text-gray-100">
                                {row.name}
                            </p>
                        </div>
                        <TemplateStatus status={row.status} />
                    </div>
                    {row.description ? (
                        <p className="mt-1 line-clamp-2 text-xs leading-5 text-gray-500 dark:text-gray-400">
                            {row.description}
                        </p>
                    ) : null}
                </div>
            </div>

            <dl className="mt-4 grid grid-cols-2 overflow-hidden rounded-lg border border-gray-100 bg-gray-50/80 text-xs dark:border-gray-800 dark:bg-gray-950/20">
                <div className="min-w-0 border-r border-gray-100 px-3 py-2.5 dark:border-gray-800">
                    <dt className="text-[10px] font-medium uppercase tracking-wide text-gray-500 dark:text-gray-400">
                        Discount
                    </dt>
                    <dd className="mt-1 truncate font-semibold tabular-nums text-primary">
                        {formatTypeValue(row)}
                    </dd>
                </div>
                <div className="min-w-0 px-3 py-2.5">
                    <dt className="text-[10px] font-medium uppercase tracking-wide text-gray-500 dark:text-gray-400">
                        Validity
                    </dt>
                    <dd className="mt-1 truncate text-gray-700 dark:text-gray-200">
                        {formatValidity(row)}
                    </dd>
                </div>
            </dl>

            <div className="mt-3 flex items-center justify-between gap-3">
                <span className="shrink-0 text-[10px] font-medium uppercase tracking-wide text-gray-500 dark:text-gray-400">
                    Coverage
                </span>
                <TemplateAssignmentBadges summary={summary} />
            </div>

            <div className="mt-4 flex items-center justify-between gap-3 border-t border-gray-100 pt-3 dark:border-gray-800">
                <span className="text-xs text-gray-500 dark:text-gray-400">
                    Manage template
                </span>
                <TemplateRowActions
                    row={row}
                    canManage={canManage}
                    canAssign={canAssign}
                    canActivate={canActivate}
                    busy={busy}
                    onEdit={onEdit}
                    onAssignments={onAssignments}
                    onChangeStatus={onChangeStatus}
                />
            </div>
        </div>
    </article>
)

type TemplateFormState = {
    name: string
    description: string
    discountType: DiscountType
    value: string
    branchIds: string[]
    validFrom: string
    validTo: string
}

const emptyForm = (): TemplateFormState => ({
    name: '',
    description: '',
    discountType: 'PERCENT',
    value: '',
    branchIds: [],
    validFrom: todayInput(),
    validTo: '',
})

const formFromTemplate = (row: DiscountTemplateListRow): TemplateFormState => ({
    name: row.name,
    description: row.description ?? '',
    discountType: row.discountType,
    value: String(numericDiscountValue(row.value)),
    branchIds: row.branches?.map((b) => b.branch.id) ?? [],
    validFrom: toDateInput(row.validFrom),
    validTo: toDateInput(row.validTo),
})

type MainTab = 'templates' | 'preview' | 'history'

const DiscountManagementDashboard = () => {
    const parentBreadcrumbs = useMemo(() => sdParentBreadcrumbs(ROUTE_PATH), [])
    useResourceAccess('sd.discounts')
    const { can } = usePermissions()
    const canManage =
        can('sd.discounts-manage', 'create') ||
        can('sd.discounts-manage', 'update')
    const canActivate = can('sd.discounts-activate', 'update')
    const canAssign = can('sd.discounts-assign', 'update')
    const canHistory = can('sd.discounts-history', 'read')

    const { branches, loading: branchesLoading } = useSalesBranches({
        scoped: true,
    })

    const companyOptions = useMemo<Option<string>[]>(() => {
        const map = new Map<string, string>()
        for (const b of branches) {
            if (!b.companyId) continue
            map.set(
                b.companyId,
                b.companyName?.trim() || b.companyId.slice(0, 8),
            )
        }
        return [...map.entries()].map(([value, label]) => ({ value, label }))
    }, [branches])

    const branchOptionsForCompany = useCallback(
        (companyId: string): Option<string>[] =>
            branches
                .filter((b) => b.companyId === companyId)
                .map((b) => ({
                    value: b.id,
                    label: `${b.code} — ${b.label}`,
                })),
        [branches],
    )

    const [companyId, setCompanyId] = useState('')
    const [mainTab, setMainTab] = useState<MainTab>('templates')
    const [searchInput, setSearchInput] = useState('')
    const [search, setSearch] = useState('')
    const [statusFilter, setStatusFilter] = useState('')
    const [page, setPage] = useState(1)
    const [pageSize, setPageSize] = useState(20)
    const [rows, setRows] = useState<DiscountTemplateListRow[]>([])
    const [total, setTotal] = useState(0)
    const [loading, setLoading] = useState(false)
    const [error, setError] = useState<string | null>(null)

    const [formOpen, setFormOpen] = useState(false)
    const [editing, setEditing] = useState<DiscountTemplateListRow | null>(null)
    const [form, setForm] = useState<TemplateFormState>(() => emptyForm())
    const [saving, setSaving] = useState(false)
    const [formError, setFormError] = useState<string | null>(null)

    const [assignOpen, setAssignOpen] = useState(false)
    const [assignTemplate, setAssignTemplate] =
        useState<DiscountTemplateDetail | null>(null)
    const [assignLoading, setAssignLoading] = useState(false)
    const [assignError, setAssignError] = useState<string | null>(null)
    const [productPick, setProductPick] = useState<string[]>([])
    const [categoryPick, setCategoryPick] = useState<string[]>([])
    const [products, setProducts] = useState<SdProductRecord[]>([])
    const [productsLoading, setProductsLoading] = useState(false)
    const [productsError, setProductsError] = useState<string | null>(null)

    const [statusBusyId, setStatusBusyId] = useState<string | null>(null)

    const [previewProductIds, setPreviewProductIds] = useState<string[]>([])
    const [previewBranchId, setPreviewBranchId] = useState('')
    const [previewRows, setPreviewRows] = useState<DiscountPreviewRow[]>([])
    const [previewLoading, setPreviewLoading] = useState(false)
    const [previewError, setPreviewError] = useState<string | null>(null)

    const [historyRows, setHistoryRows] = useState<DiscountHistoryRow[]>([])
    const [historyTotal, setHistoryTotal] = useState(0)
    const [historyPage, setHistoryPage] = useState(1)
    const [historyPageSize, setHistoryPageSize] = useState(25)
    const [historyLoading, setHistoryLoading] = useState(false)

    useEffect(() => {
        if (companyId || !companyOptions.length) return
        setCompanyId(companyOptions[0].value)
    }, [companyId, companyOptions])

    const fetchTemplates = useCallback(async () => {
        if (!companyId) return
        setLoading(true)
        try {
            const result = await listDiscountTemplates({
                companyId,
                search,
                status: (statusFilter || undefined) as
                    | DiscountStatus
                    | undefined,
                page,
                pageSize,
            })
            setRows(result.data)
            setTotal(result.total)
            setError(null)
        } catch (err) {
            setError(
                err instanceof Error
                    ? err.message
                    : 'Unable to load discount templates',
            )
        } finally {
            setLoading(false)
        }
    }, [companyId, search, statusFilter, page, pageSize])

    useEffect(() => {
        if (mainTab === 'templates') void fetchTemplates()
    }, [fetchTemplates, mainTab])

    useEffect(() => {
        if (searchInput.trim() === search) return
        const timer = window.setTimeout(() => {
            setSearch(searchInput.trim())
            setPage(1)
        }, SEARCH_DEBOUNCE_MS)
        return () => window.clearTimeout(timer)
    }, [searchInput, search])

    const fetchHistory = useCallback(async () => {
        if (!companyId || !canHistory) return
        setHistoryLoading(true)
        try {
            const result = await listDiscountHistory(
                companyId,
                historyPage,
                historyPageSize,
            )
            setHistoryRows(result.data)
            setHistoryTotal(result.total)
        } catch (err) {
            notify(
                'danger',
                'History',
                err instanceof Error ? err.message : 'Unable to load history',
            )
        } finally {
            setHistoryLoading(false)
        }
    }, [canHistory, companyId, historyPage, historyPageSize])

    useEffect(() => {
        if (mainTab === 'history') void fetchHistory()
    }, [fetchHistory, mainTab])

    const ensureProducts = useCallback(async () => {
        setProductsLoading(true)
        setProductsError(null)
        try {
            // Templates are company-scoped, but the Product Catalog can also
            // contain commercial-only products without an MM company link.
            // Do not hide their categories from the assignment screen.
            setProducts(await listProducts({ activeOnly: true }))
        } catch (err) {
            setProductsError(
                err instanceof Error ? err.message : 'Unable to load products',
            )
        } finally {
            setProductsLoading(false)
        }
    }, [])

    // Load the catalog while viewing templates so the list can distinguish
    // direct assignments from the products covered by category rules.
    useEffect(() => {
        if (mainTab === 'templates' && companyId) void ensureProducts()
    }, [companyId, ensureProducts, mainTab])

    const productOptions = useMemo(
        () =>
            products.map((p) => ({
                value: p.id,
                label: `${p.sku} — ${p.name}`,
            })),
        [products],
    )

    const categoryOptions = useMemo<CategoryOption[]>(() => {
        const categories = new Map<
            string,
            { label: string; productCount: number }
        >()
        for (const product of products) {
            const label = product.category?.trim()
            const value = normalizeCategoryCode(label)
            if (!label || !value) continue
            const current = categories.get(value)
            categories.set(value, {
                label: current?.label ?? label,
                productCount: (current?.productCount ?? 0) + 1,
            })
        }
        return [...categories.entries()]
            .sort(([, a], [, b]) => a.label.localeCompare(b.label))
            .map(([value, category]) => ({
                value,
                categoryName: category.label,
                productCount: category.productCount,
                label: `${category.label} (${category.productCount} active product${category.productCount === 1 ? '' : 's'})`,
            }))
    }, [products])

    const categoryProductCountByCode = useMemo(
        () =>
            new Map(
                categoryOptions.map((option) => [
                    option.value,
                    option.productCount,
                ]),
            ),
        [categoryOptions],
    )

    const categoryNameByCode = useMemo(
        () =>
            new Map(
                categoryOptions.map((option) => [
                    option.value,
                    option.categoryName,
                ]),
            ),
        [categoryOptions],
    )

    /**
     * Category coverage is deliberately derived from the server-returned
     * Product Catalog category. ProductService has already resolved that from
     * the active MM material where applicable, so this is display/selection
     * guidance rather than a competing pricing engine.
     */
    const categoryCoverageByCode = useMemo(() => {
        const coverage = new Map<
            string,
            {
                catalogProductCount: number
                coveredProductCount: number
                excludedProductCount: number
            }
        >()
        for (const assignment of assignTemplate?.categoryAssignments ?? []) {
            const categoryCode = normalizeCategoryCode(assignment.categoryCode)
            const excludedProductIds = new Set(
                assignment.exclusions?.map(
                    (exclusion) => exclusion.productId,
                ) ?? [],
            )
            const matchingProducts = products.filter(
                (product) =>
                    normalizeCategoryCode(product.category) === categoryCode,
            )
            const excludedProductCount = matchingProducts.filter((product) =>
                excludedProductIds.has(product.id),
            ).length
            coverage.set(categoryCode, {
                catalogProductCount: matchingProducts.length,
                coveredProductCount:
                    matchingProducts.length - excludedProductCount,
                excludedProductCount,
            })
        }
        return coverage
    }, [assignTemplate?.categoryAssignments, products])

    const categoryCoveredProductCount = useMemo(
        () =>
            [...categoryCoverageByCode.values()].reduce(
                (total, coverage) => total + coverage.coveredProductCount,
                0,
            ),
        [categoryCoverageByCode],
    )

    const assignmentProductOptions = useMemo<ProductAssignmentOption[]>(() => {
        const directlyAssignedProductIds = new Set(
            assignTemplate?.productAssignments.map(
                (assignment) => assignment.productId,
            ) ?? [],
        )
        const categoryAssignmentsByCode = new Map(
            (assignTemplate?.categoryAssignments ?? []).map((assignment) => [
                normalizeCategoryCode(assignment.categoryCode),
                assignment,
            ]),
        )

        return products.map((product) => {
            const categoryCode = normalizeCategoryCode(product.category)
            const categoryAssignment =
                categoryAssignmentsByCode.get(categoryCode)
            const excluded = categoryAssignment?.exclusions?.some(
                (exclusion) => exclusion.productId === product.id,
            )
            const categoryName =
                categoryNameByCode.get(categoryCode) ||
                product.category ||
                'No category'
            const coveredByCategory =
                categoryAssignment && !excluded
                    ? categoryAssignment.categoryCode
                    : null
            const assignmentState = directlyAssignedProductIds.has(product.id)
                ? 'DIRECT_ASSIGNED'
                : coveredByCategory
                  ? 'CATEGORY_COVERED'
                  : 'AVAILABLE'
            return {
                value: product.id,
                label: `${product.sku} — ${product.name}`,
                sku: product.sku,
                name: product.name,
                categoryCode,
                categoryName,
                assignmentState,
                coveredByCategory,
            }
        })
    }, [assignTemplate, categoryNameByCode, products])

    const availableCategoryOptions = useMemo(() => {
        const assignedCategoryCodes = new Set(
            assignTemplate?.categoryAssignments.map((assignment) =>
                normalizeCategoryCode(assignment.categoryCode),
            ) ?? [],
        )
        return categoryOptions.filter(
            (option) => !assignedCategoryCodes.has(option.value),
        )
    }, [assignTemplate?.categoryAssignments, categoryOptions])

    const categoryMatchCount = useMemo(
        () =>
            categoryPick.length
                ? categoryPick.reduce(
                      (total, code) =>
                          total +
                          (categoryProductCountByCode.get(
                              normalizeCategoryCode(code),
                          ) ?? 0),
                      0,
                  )
                : 0,
        [categoryPick, categoryProductCountByCode],
    )

    const openCreate = () => {
        setEditing(null)
        setForm(emptyForm())
        setFormError(null)
        setFormOpen(true)
        void ensureProducts()
    }

    const openEdit = useCallback(
        (row: DiscountTemplateListRow) => {
            setEditing(row)
            setForm(formFromTemplate(row))
            setFormError(null)
            setFormOpen(true)
            void ensureProducts()
        },
        [ensureProducts],
    )

    const saveTemplate = async () => {
        if (!companyId) return
        setFormError(null)
        const value = Number(form.value)
        if (!form.name.trim()) {
            setFormError('Name is required')
            return
        }
        if (!Number.isFinite(value) || value <= 0) {
            setFormError('Enter a valid discount value')
            return
        }
        if (form.discountType === 'PERCENT' && value > 100) {
            setFormError('Percent cannot exceed 100')
            return
        }
        setSaving(true)
        try {
            if (editing) {
                await updateDiscountTemplate(editing.id, {
                    name: form.name.trim(),
                    description: form.description.trim() || undefined,
                    discountType: form.discountType,
                    value,
                    branchIds: form.branchIds,
                    validFrom: form.validFrom || undefined,
                    validTo: form.validTo || undefined,
                })
                notify('success', 'Updated', `${editing.code} saved.`)
            } else {
                await createDiscountTemplate({
                    name: form.name.trim(),
                    description: form.description.trim() || undefined,
                    discountType: form.discountType,
                    value,
                    companyId,
                    branchIds:
                        form.branchIds.length > 0 ? form.branchIds : undefined,
                    validFrom: form.validFrom || undefined,
                    validTo: form.validTo || undefined,
                    status: 'INACTIVE',
                })
                notify('success', 'Created', 'Discount template created.')
            }
            setFormOpen(false)
            void fetchTemplates()
        } catch (err) {
            setFormError(
                err instanceof Error ? err.message : 'Unable to save template',
            )
        } finally {
            setSaving(false)
        }
    }

    const changeStatus = useCallback(
        async (row: DiscountTemplateListRow, status: DiscountStatus) => {
            setStatusBusyId(row.id)
            try {
                await setDiscountTemplateStatus(row.id, status)
                notify(
                    'success',
                    'Status',
                    `${row.code} is now ${status.toLowerCase()}.`,
                )
                void fetchTemplates()
            } catch (err) {
                notify(
                    'danger',
                    'Status',
                    err instanceof Error
                        ? err.message
                        : 'Unable to update status',
                )
            } finally {
                setStatusBusyId(null)
            }
        },
        [fetchTemplates],
    )

    const openAssignments = useCallback(
        async (row: DiscountTemplateListRow) => {
            setAssignError(null)
            setProductPick([])
            setCategoryPick([])
            setAssignOpen(true)
            setAssignLoading(true)
            try {
                setAssignTemplate(await getDiscountTemplate(row.id))
                void ensureProducts()
            } catch (err) {
                setAssignError(
                    err instanceof Error
                        ? err.message
                        : 'Unable to load assignments',
                )
            } finally {
                setAssignLoading(false)
            }
        },
        [ensureProducts],
    )

    const closeAssignments = () => {
        setAssignOpen(false)
        setAssignTemplate(null)
        setAssignError(null)
        setProductPick([])
        setCategoryPick([])
    }

    const assignProducts = async () => {
        if (!assignTemplate || !companyId || !productPick.length) return
        const redundantProducts = assignmentProductOptions.filter(
            (option) =>
                productPick.includes(option.value) &&
                option.assignmentState !== 'AVAILABLE',
        )
        if (redundantProducts.length) {
            const labels = redundantProducts
                .map((option) => option.sku)
                .join(', ')
            setAssignError(
                `${labels} already ${
                    redundantProducts[0].assignmentState === 'CATEGORY_COVERED'
                        ? 'inherit this template through a category rule'
                        : 'have a direct assignment on this template'
                }. Choose a product not yet covered, or use another template for a product-level override.`,
            )
            return
        }
        setAssignLoading(true)
        setAssignError(null)
        try {
            setAssignTemplate(
                await assignDiscountProducts(
                    assignTemplate.id,
                    companyId,
                    productPick,
                ),
            )
            setProductPick([])
            notify('success', 'Assigned', 'Products linked to template.')
            void fetchTemplates()
        } catch (err) {
            setAssignError(
                err instanceof Error
                    ? err.message
                    : 'Unable to assign products',
            )
        } finally {
            setAssignLoading(false)
        }
    }

    const assignCategories = async () => {
        if (!assignTemplate || !companyId) return
        const codes = categoryPick
        if (!codes.length) {
            setAssignError('Select one or more categories')
            return
        }
        setAssignLoading(true)
        setAssignError(null)
        try {
            setAssignTemplate(
                await assignDiscountCategories(
                    assignTemplate.id,
                    companyId,
                    codes,
                ),
            )
            setCategoryPick([])
            notify('success', 'Assigned', 'Categories linked to template.')
            void fetchTemplates()
        } catch (err) {
            setAssignError(
                err instanceof Error
                    ? err.message
                    : 'Unable to assign categories',
            )
        } finally {
            setAssignLoading(false)
        }
    }

    const removeProduct = async (productId: string) => {
        if (!assignTemplate || !companyId) return
        setAssignLoading(true)
        try {
            setAssignTemplate(
                await unassignDiscountProduct(
                    assignTemplate.id,
                    productId,
                    companyId,
                ),
            )
            void fetchTemplates()
        } catch (err) {
            setAssignError(
                err instanceof Error ? err.message : 'Unable to remove product',
            )
        } finally {
            setAssignLoading(false)
        }
    }

    const removeCategory = async (categoryCode: string) => {
        if (!assignTemplate || !companyId) return
        setAssignLoading(true)
        try {
            setAssignTemplate(
                await unassignDiscountCategory(
                    assignTemplate.id,
                    categoryCode,
                    companyId,
                ),
            )
            void fetchTemplates()
        } catch (err) {
            setAssignError(
                err instanceof Error
                    ? err.message
                    : 'Unable to remove category',
            )
        } finally {
            setAssignLoading(false)
        }
    }

    const runPreview = async () => {
        if (!companyId || !previewProductIds.length) {
            setPreviewError('Select at least one product')
            return
        }
        setPreviewLoading(true)
        setPreviewError(null)
        try {
            setPreviewRows(
                await previewDiscounts({
                    companyId,
                    branchId: previewBranchId || undefined,
                    productIds: previewProductIds,
                }),
            )
        } catch (err) {
            setPreviewError(
                err instanceof Error ? err.message : 'Preview failed',
            )
            setPreviewRows([])
        } finally {
            setPreviewLoading(false)
        }
    }

    const columns = useMemo<ColumnDef<DiscountTemplateListRow>[]>(
        () => [
            {
                header: 'Template',
                id: 'template',
                cell: ({ row }) => (
                    <div className="flex min-w-[15rem] items-start gap-2.5 py-0.5">
                        <span className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary transition-transform duration-200 group-hover/row:rotate-6 motion-reduce:transition-none dark:bg-primary/15">
                            <HiOutlineTag className="text-base" />
                        </span>
                        <div className="min-w-0">
                            <p className="font-mono text-[11px] uppercase tracking-wide text-gray-500 dark:text-gray-400">
                                {row.original.code}
                            </p>
                            <p className="truncate text-sm font-semibold text-gray-900 dark:text-gray-100">
                                {row.original.name}
                            </p>
                            {row.original.description ? (
                                <p className="truncate text-xs text-gray-500 dark:text-gray-400">
                                    {row.original.description}
                                </p>
                            ) : null}
                        </div>
                    </div>
                ),
            },
            {
                header: 'Discount',
                id: 'typeValue',
                cell: ({ row }) => (
                    <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-primary/20 bg-primary/5 px-2.5 py-1 text-xs font-semibold tabular-nums text-primary dark:bg-primary/10">
                        <HiOutlineTag className="text-sm" />
                        {formatTypeValue(row.original)}
                    </span>
                ),
            },
            {
                header: 'Validity',
                id: 'validity',
                cell: ({ row }) => (
                    <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-xs text-gray-600 dark:text-gray-300">
                        <HiOutlineCalendar className="shrink-0 text-sm text-gray-400" />
                        {formatValidity(row.original)}
                    </span>
                ),
            },
            {
                header: 'Status',
                accessorKey: 'status',
                cell: ({ row }) => (
                    <TemplateStatus status={row.original.status} />
                ),
            },
            {
                header: 'Assignments',
                id: 'assignments',
                cell: ({ row }) => {
                    const summary = summarizeAssignments(row.original, products)
                    return <TemplateAssignmentBadges summary={summary} />
                },
            },
            {
                header: 'Actions',
                id: 'actions',
                cell: ({ row }) => (
                    <TemplateRowActions
                        row={row.original}
                        canManage={canManage}
                        canAssign={canAssign}
                        canActivate={canActivate}
                        busy={statusBusyId === row.original.id}
                        onEdit={openEdit}
                        onAssignments={(r) => void openAssignments(r)}
                        onChangeStatus={(r, status) =>
                            void changeStatus(r, status)
                        }
                    />
                ),
            },
        ],
        [
            canActivate,
            canAssign,
            canManage,
            changeStatus,
            openAssignments,
            openEdit,
            products,
            statusBusyId,
        ],
    )

    const historyColumns = useMemo<ColumnDef<DiscountHistoryRow>[]>(
        () => [
            {
                header: 'When',
                accessorKey: 'createdAt',
                cell: ({ row }) => (
                    <span className="text-xs whitespace-nowrap">
                        {formatSdDate(row.original.createdAt)}
                    </span>
                ),
            },
            {
                header: 'Action',
                accessorKey: 'action',
            },
            {
                header: 'Template',
                id: 'template',
                cell: ({ row }) =>
                    row.original.template ? (
                        <span className="text-sm">
                            {row.original.template.code} —{' '}
                            {row.original.template.name}
                        </span>
                    ) : (
                        '—'
                    ),
            },
            {
                header: 'By',
                accessorKey: 'performedBy',
                cell: ({ row }) => row.original.performedBy ?? '—',
            },
        ],
        [],
    )

    const previewColumns = useMemo<ColumnDef<DiscountPreviewRow>[]>(
        () => [
            {
                header: 'Product',
                accessorKey: 'productId',
                cell: ({ row }) => {
                    const p = products.find(
                        (x) => x.id === row.original.productId,
                    )
                    return p ? `${p.sku} — ${p.name}` : row.original.productId
                },
            },
            {
                header: 'List price',
                id: 'list',
                cell: ({ row }) =>
                    formatSdMoney(
                        numericDiscountValue(row.original.listUnitPrice),
                    ),
            },
            {
                header: 'Discount',
                id: 'disc',
                cell: ({ row }) =>
                    row.original.discountCode ? (
                        <span className="text-sm">
                            {row.original.discountCode} (
                            {row.original.discountName})
                        </span>
                    ) : (
                        <span className="text-gray-400">None</span>
                    ),
            },
            {
                header: 'Net unit price',
                id: 'net',
                cell: ({ row }) => (
                    <span className="font-semibold tabular-nums">
                        {formatSdMoney(
                            numericDiscountValue(row.original.unitPrice),
                        )}
                    </span>
                ),
            },
        ],
        [products],
    )

    const branchOptions = companyId ? branchOptionsForCompany(companyId) : []

    const showCompanyPicker = !branchesLoading && companyOptions.length > 1
    const templatePageCount = Math.max(1, Math.ceil(total / pageSize))
    const templateRangeStart = total ? (page - 1) * pageSize + 1 : 0
    const templateRangeEnd = Math.min(page * pageSize, total)

    return (
        <PageContainer>
            <PageHeader
                breadcrumbs={parentBreadcrumbs}
                title="Discount Management"
                description="Reusable discount templates with product and category assignments. SD POS and order pricing resolve the best active discount per company."
                icon={<HiOutlineTag />}
                actions={
                    <div className="flex flex-wrap gap-2">
                        <Button
                            size="sm"
                            icon={<HiOutlineRefresh />}
                            loading={loading}
                            disabled={!companyId}
                            onClick={() => {
                                if (mainTab === 'templates')
                                    void fetchTemplates()
                                if (mainTab === 'history') void fetchHistory()
                            }}
                        >
                            Refresh
                        </Button>
                        {canManage ? (
                            <Button
                                size="sm"
                                variant="solid"
                                icon={<HiOutlinePlus />}
                                disabled={!companyId}
                                onClick={openCreate}
                            >
                                New template
                            </Button>
                        ) : null}
                    </div>
                }
            />

            {error ? (
                <Alert showIcon type="danger" className="mb-4">
                    {error}
                </Alert>
            ) : null}

            <div className="mb-4">
                <div className="flex flex-col gap-3 md:flex-row md:items-end">
                    <div className="md:min-w-[14rem]">
                        {showCompanyPicker ? (
                            <FormItem label="Company" className="mb-0">
                                <Select<Option<string>>
                                    options={companyOptions}
                                    value={
                                        companyOptions.find(
                                            (o) => o.value === companyId,
                                        ) ?? null
                                    }
                                    onChange={(o) => {
                                        setCompanyId(o?.value ?? '')
                                        setPage(1)
                                        setPreviewProductIds([])
                                        setPreviewRows([])
                                    }}
                                />
                            </FormItem>
                        ) : companyOptions[0] ? (
                            <FormItem label="Company" className="mb-0">
                                <p className="flex h-8 items-center text-sm text-gray-600 dark:text-gray-300">
                                    <span className="font-medium">
                                        {companyOptions[0].label}
                                    </span>
                                </p>
                            </FormItem>
                        ) : branchesLoading ? (
                            <FormItem label="Company" className="mb-0">
                                <p className="flex h-8 items-center text-sm text-gray-500">
                                    Loading companies…
                                </p>
                            </FormItem>
                        ) : (
                            <Alert showIcon type="warning">
                                No company scope — assign branches in
                                Organization Master.
                            </Alert>
                        )}
                    </div>
                    <FormItem
                        label="Search"
                        className="mb-0 md:min-w-[16rem] md:flex-1"
                    >
                        <Input
                            prefix={<HiOutlineSearch className="text-lg" />}
                            placeholder="Search code or name…"
                            value={searchInput}
                            onChange={(e) => setSearchInput(e.target.value)}
                        />
                    </FormItem>
                    <FormItem label="Status" className="mb-0 md:min-w-[10rem]">
                        <Select<Option<string>>
                            options={STATUS_FILTER_OPTIONS}
                            value={
                                STATUS_FILTER_OPTIONS.find(
                                    (o) => o.value === statusFilter,
                                ) ?? STATUS_FILTER_OPTIONS[0]
                            }
                            onChange={(o) => {
                                setStatusFilter(o?.value ?? '')
                                setPage(1)
                            }}
                        />
                    </FormItem>
                    <div className="flex items-center justify-between gap-2 md:justify-end">
                        <span className="whitespace-nowrap text-xs text-gray-500 dark:text-gray-400">
                            {total} templates
                        </span>
                        {searchInput || statusFilter ? (
                            <Button
                                size="xs"
                                variant="plain"
                                icon={<HiOutlineRefresh />}
                                onClick={() => {
                                    setSearchInput('')
                                    setSearch('')
                                    setStatusFilter('')
                                    setPage(1)
                                }}
                            >
                                Clear
                            </Button>
                        ) : null}
                    </div>
                </div>
            </div>

            <Card>
                <Tabs
                    value={mainTab}
                    onChange={(v) => setMainTab(v as MainTab)}
                >
                    <Tabs.TabList>
                        <Tabs.TabNav value="templates">Templates</Tabs.TabNav>
                        <Tabs.TabNav value="preview">
                            <span className="inline-flex items-center gap-1">
                                <HiOutlineEye />
                                Preview
                            </span>
                        </Tabs.TabNav>
                        {canHistory ? (
                            <Tabs.TabNav value="history">
                                <span className="inline-flex items-center gap-1">
                                    <HiOutlineClipboardList />
                                    History
                                </span>
                            </Tabs.TabNav>
                        ) : null}
                    </Tabs.TabList>
                </Tabs>

                {mainTab === 'templates' ? (
                    <>
                        <div className="mt-4 md:hidden">
                            {loading && rows.length === 0 ? (
                                <div className="animate-pulse rounded-xl border border-gray-200 bg-gray-50 px-4 py-8 text-center text-sm text-gray-500 motion-reduce:animate-none dark:border-gray-700 dark:bg-gray-900/30 dark:text-gray-400">
                                    Loading discount templates…
                                </div>
                            ) : rows.length ? (
                                <div
                                    className={
                                        loading
                                            ? 'pointer-events-none space-y-3 opacity-65 transition-opacity'
                                            : 'space-y-3 transition-opacity'
                                    }
                                    aria-busy={loading}
                                >
                                    {rows.map((row, index) => (
                                        <MobileDiscountTemplateCard
                                            key={row.id}
                                            row={row}
                                            summary={summarizeAssignments(
                                                row,
                                                products,
                                            )}
                                            index={index}
                                            canManage={canManage}
                                            canAssign={canAssign}
                                            canActivate={canActivate}
                                            busy={statusBusyId === row.id}
                                            onEdit={openEdit}
                                            onAssignments={(template) =>
                                                void openAssignments(template)
                                            }
                                            onChangeStatus={(
                                                template,
                                                status,
                                            ) =>
                                                void changeStatus(
                                                    template,
                                                    status,
                                                )
                                            }
                                        />
                                    ))}
                                </div>
                            ) : (
                                <div className="rounded-xl border border-dashed border-gray-300 bg-gray-50/80 px-4 py-10 text-center dark:border-gray-700 dark:bg-gray-900/30">
                                    <span className="mx-auto grid h-10 w-10 place-items-center rounded-xl bg-primary/10 text-primary dark:bg-primary/15">
                                        <HiOutlineTag className="text-xl" />
                                    </span>
                                    <p className="mt-3 text-sm font-semibold text-gray-900 dark:text-gray-100">
                                        No templates found
                                    </p>
                                    <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                                        Adjust the search or status filter, or
                                        create a new template.
                                    </p>
                                </div>
                            )}

                            {total > 0 ? (
                                <nav
                                    className="mt-3 flex items-center justify-between gap-3 rounded-xl border border-gray-200 bg-gray-50/80 p-2.5 dark:border-gray-700 dark:bg-gray-900/30"
                                    aria-label="Discount template pagination"
                                >
                                    <p className="min-w-0 text-xs text-gray-500 dark:text-gray-400">
                                        {templateRangeStart}–{templateRangeEnd}{' '}
                                        of {total}
                                    </p>
                                    <div className="flex items-center gap-1.5">
                                        <Button
                                            size="xs"
                                            variant="plain"
                                            icon={<HiOutlineChevronLeft />}
                                            aria-label="Previous page"
                                            title="Previous page"
                                            disabled={loading || page <= 1}
                                            onClick={() =>
                                                setPage((current) =>
                                                    Math.max(1, current - 1),
                                                )
                                            }
                                        />
                                        <span className="whitespace-nowrap rounded-md bg-white px-2 py-1 text-[11px] font-medium tabular-nums text-gray-600 shadow-sm dark:bg-gray-800 dark:text-gray-300">
                                            {page} / {templatePageCount}
                                        </span>
                                        <Button
                                            size="xs"
                                            variant="plain"
                                            icon={<HiOutlineChevronRight />}
                                            aria-label="Next page"
                                            title="Next page"
                                            disabled={
                                                loading ||
                                                page >= templatePageCount
                                            }
                                            onClick={() =>
                                                setPage((current) =>
                                                    Math.min(
                                                        templatePageCount,
                                                        current + 1,
                                                    ),
                                                )
                                            }
                                        />
                                    </div>
                                </nav>
                            ) : null}
                        </div>

                        <div className="mt-4 hidden overflow-hidden rounded-lg border border-gray-200 bg-white dark:border-gray-700 dark:bg-gray-900/30 md:block">
                            <SdDataTable
                                columns={columns}
                                data={rows}
                                loading={loading && rows.length === 0}
                                noData={!loading && rows.length === 0}
                                pagingData={{
                                    total,
                                    pageIndex: page,
                                    pageSize,
                                }}
                                onPaginationChange={setPage}
                                onSelectChange={(size) => {
                                    setPageSize(size)
                                    setPage(1)
                                }}
                                tableMinWidthClass="min-w-[880px]"
                            />
                        </div>
                    </>
                ) : null}

                {mainTab === 'preview' ? (
                    <div className="space-y-4 py-4">
                        <Alert showIcon type="info">
                            Preview resolves the best active discount per
                            product for the selected company (optional branch
                            scope).
                        </Alert>
                        <div className="grid gap-4 md:grid-cols-2">
                            <FormItem label="Products">
                                <Select
                                    isMulti
                                    isSearchable
                                    placeholder="Select products…"
                                    options={productOptions}
                                    value={productOptions.filter((o) =>
                                        previewProductIds.includes(o.value),
                                    )}
                                    onChange={(opts) =>
                                        setPreviewProductIds(
                                            (
                                                opts as Option<string>[] | null
                                            )?.map((o) => o.value) ?? [],
                                        )
                                    }
                                    onFocus={() => void ensureProducts()}
                                />
                            </FormItem>
                            <FormItem label="Branch (optional)">
                                <Select<Option<string>>
                                    isClearable
                                    placeholder="All branches"
                                    options={branchOptions}
                                    value={
                                        branchOptions.find(
                                            (o) => o.value === previewBranchId,
                                        ) ?? null
                                    }
                                    onChange={(o) =>
                                        setPreviewBranchId(o?.value ?? '')
                                    }
                                />
                            </FormItem>
                        </div>
                        {previewError ? (
                            <Alert showIcon type="danger">
                                {previewError}
                            </Alert>
                        ) : null}
                        <Button
                            variant="solid"
                            loading={previewLoading}
                            disabled={!companyId}
                            onClick={() => void runPreview()}
                        >
                            Run preview
                        </Button>
                        {previewRows.length > 0 ? (
                            <SdDataTable
                                columns={previewColumns}
                                data={previewRows}
                                pagingData={{
                                    total: previewRows.length,
                                    pageIndex: 1,
                                    pageSize: previewRows.length || 10,
                                }}
                            />
                        ) : null}
                    </div>
                ) : null}

                {mainTab === 'history' && canHistory ? (
                    <div className="py-4">
                        <SdDataTable
                            columns={historyColumns}
                            data={historyRows}
                            loading={historyLoading}
                            pagingData={{
                                total: historyTotal,
                                pageIndex: historyPage,
                                pageSize: historyPageSize,
                            }}
                            onPaginationChange={setHistoryPage}
                            onSelectChange={(size) => {
                                setHistoryPageSize(size)
                                setHistoryPage(1)
                            }}
                        />
                    </div>
                ) : null}
            </Card>

            <FormDialog
                isOpen={formOpen}
                onClose={() => setFormOpen(false)}
                icon={<HiOutlineTag />}
                title={
                    editing ? `Edit ${editing.code}` : 'New discount template'
                }
                description="Templates start inactive until you activate them and assign products or categories."
                size="lg"
                onSubmit={saveTemplate}
                confirmLoading={saving}
                confirmText="Save"
            >
                {formError ? (
                    <Alert showIcon type="danger" className="mb-4">
                        {formError}
                    </Alert>
                ) : null}
                <div className="grid gap-4 md:grid-cols-2">
                    <FormItem label="Name" className="md:col-span-2">
                        <Input
                            value={form.name}
                            onChange={(e) =>
                                setForm((p) => ({ ...p, name: e.target.value }))
                            }
                        />
                    </FormItem>
                    <FormItem label="Description" className="md:col-span-2">
                        <Input
                            textArea
                            rows={2}
                            value={form.description}
                            onChange={(e) =>
                                setForm((p) => ({
                                    ...p,
                                    description: e.target.value,
                                }))
                            }
                        />
                    </FormItem>
                    <FormItem label="Discount type">
                        <Select<Option<DiscountType>>
                            options={DISCOUNT_TYPE_OPTIONS}
                            value={
                                DISCOUNT_TYPE_OPTIONS.find(
                                    (o) => o.value === form.discountType,
                                ) ?? null
                            }
                            onChange={(o) =>
                                setForm((p) => ({
                                    ...p,
                                    discountType: o?.value ?? 'PERCENT',
                                }))
                            }
                        />
                    </FormItem>
                    <FormItem label="Value">
                        <Input
                            type="number"
                            min={0}
                            step="0.01"
                            value={form.value}
                            onChange={(e) =>
                                setForm((p) => ({
                                    ...p,
                                    value: e.target.value,
                                }))
                            }
                        />
                    </FormItem>
                    <FormItem label="Valid from">
                        <Input
                            type="date"
                            value={form.validFrom}
                            onChange={(e) =>
                                setForm((p) => ({
                                    ...p,
                                    validFrom: e.target.value,
                                }))
                            }
                        />
                    </FormItem>
                    <FormItem label="Valid to">
                        <Input
                            type="date"
                            value={form.validTo}
                            onChange={(e) =>
                                setForm((p) => ({
                                    ...p,
                                    validTo: e.target.value,
                                }))
                            }
                        />
                    </FormItem>
                    <FormItem
                        label="Branch scope"
                        extra="Leave empty to apply company-wide."
                        className="md:col-span-2"
                    >
                        <Select
                            isMulti
                            isSearchable
                            placeholder="All branches"
                            options={branchOptions}
                            value={branchOptions.filter((o) =>
                                form.branchIds.includes(o.value),
                            )}
                            onChange={(opts) =>
                                setForm((p) => ({
                                    ...p,
                                    branchIds:
                                        (opts as Option<string>[] | null)?.map(
                                            (o) => o.value,
                                        ) ?? [],
                                }))
                            }
                        />
                    </FormItem>
                </div>
            </FormDialog>

            <FormDialog
                isOpen={assignOpen}
                onClose={closeAssignments}
                icon={<HiOutlineTag />}
                title={
                    assignTemplate
                        ? `Assignments — ${assignTemplate.code}`
                        : 'Assignments'
                }
                description="Choose how this discount reaches the Product Catalog. Category rules include matching products automatically."
                size="xl"
                headerExtra={
                    <div className="grid grid-cols-3 gap-2">
                        <AssignmentMetric
                            icon={<HiOutlineCube />}
                            label="Direct products"
                            value={
                                assignTemplate?.productAssignments.length ?? 0
                            }
                        />
                        <AssignmentMetric
                            icon={<HiOutlineCollection />}
                            label="Category rules"
                            value={
                                assignTemplate?.categoryAssignments.length ?? 0
                            }
                        />
                        <AssignmentMetric
                            icon={<HiOutlineCheckCircle />}
                            label="Currently covered"
                            value={categoryCoveredProductCount}
                        />
                    </div>
                }
                footer={
                    <Button type="button" onClick={closeAssignments}>
                        Close
                    </Button>
                }
            >
                {assignError ? (
                    <Alert showIcon type="danger" className="mb-4">
                        {assignError}
                    </Alert>
                ) : null}
                {productsError ? (
                    <Alert showIcon type="danger" className="mb-4">
                        Product Catalog categories could not be loaded:{' '}
                        {productsError}
                    </Alert>
                ) : null}
                {assignLoading && !assignTemplate ? (
                    <p className="py-10 text-center text-sm text-gray-500">
                        Loading assignments…
                    </p>
                ) : assignTemplate ? (
                    <div className="space-y-5">
                        {assignTemplate.status !== 'ACTIVE' ? (
                            <Alert showIcon type="warning">
                                Template is{' '}
                                {assignTemplate.status.toLowerCase()}. POS
                                pricing only applies active templates.
                            </Alert>
                        ) : null}
                        {assignTemplate.branches?.length ? (
                            <Alert showIcon type="info">
                                Branch scope:{' '}
                                {assignTemplate.branches
                                    .map(
                                        (b) =>
                                            `${b.branch.code} — ${b.branch.name}`,
                                    )
                                    .join(', ')}
                                . Scans outside these branches will not get this
                                discount.
                            </Alert>
                        ) : null}

                        <section className="rounded-xl border border-primary/20 bg-primary-subtle/40 p-4 dark:border-primary/30 dark:bg-primary/10">
                            <div className="flex gap-3">
                                <HiOutlineInformationCircle className="mt-0.5 shrink-0 text-xl text-primary" />
                                <div className="min-w-0">
                                    <p className="text-sm font-semibold text-gray-900 dark:text-gray-100">
                                        Category rules automatically include new
                                        products
                                    </p>
                                    <p className="mt-1 text-xs leading-5 text-gray-600 dark:text-gray-300">
                                        A product in Accessories or Watches
                                        already receives this template as soon
                                        as it is added to the Product Catalog.
                                        It does not need a second direct
                                        assignment. Direct product rules are for
                                        targeted exceptions and override
                                        category rules when a different template
                                        applies.
                                    </p>
                                </div>
                            </div>
                        </section>
                        {canAssign ? (
                            <section>
                                <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
                                    <div>
                                        <p className="text-sm font-semibold text-gray-900 dark:text-gray-100">
                                            Add coverage
                                        </p>
                                        <p className="text-xs text-gray-500 dark:text-gray-400">
                                            Start with a category rule when the
                                            same discount applies to a group.
                                        </p>
                                    </div>
                                </div>
                                <div className="grid gap-4 lg:grid-cols-2">
                                    <div className="rounded-xl border border-gray-200 bg-white p-4 dark:border-gray-700 dark:bg-gray-900/20">
                                        <div className="flex items-start gap-3">
                                            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-200">
                                                <HiOutlineCube className="text-lg" />
                                            </span>
                                            <div>
                                                <p className="text-sm font-semibold text-gray-900 dark:text-gray-100">
                                                    Direct product exception
                                                </p>
                                                <p className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                                                    Use only for products not
                                                    already included by this
                                                    template.
                                                </p>
                                            </div>
                                        </div>
                                        <FormItem
                                            label="Products"
                                            className="mb-0 mt-4"
                                        >
                                            <Select<
                                                ProductAssignmentOption,
                                                true
                                            >
                                                isMulti
                                                isSearchable
                                                isLoading={productsLoading}
                                                options={
                                                    assignmentProductOptions
                                                }
                                                placeholder={
                                                    productsLoading
                                                        ? 'Loading products…'
                                                        : assignmentProductOptions.length
                                                          ? 'Search by SKU or product name…'
                                                          : 'No products in catalog'
                                                }
                                                noOptionsMessage={() =>
                                                    'No products match your search'
                                                }
                                                isOptionDisabled={(option) =>
                                                    option.assignmentState !==
                                                    'AVAILABLE'
                                                }
                                                formatOptionLabel={(
                                                    option,
                                                    { context },
                                                ) =>
                                                    context === 'value' ? (
                                                        <span className="truncate">
                                                            {option.sku} —{' '}
                                                            {option.name}
                                                        </span>
                                                    ) : (
                                                        <div className="flex min-w-0 items-center justify-between gap-3 py-0.5 text-left">
                                                            <div className="min-w-0">
                                                                <p className="truncate text-sm font-medium text-gray-900 dark:text-gray-100">
                                                                    {option.sku}{' '}
                                                                    <span className="font-normal text-gray-500 dark:text-gray-400">
                                                                        —{' '}
                                                                        {
                                                                            option.name
                                                                        }
                                                                    </span>
                                                                </p>
                                                                <p className="truncate text-xs text-gray-500 dark:text-gray-400">
                                                                    {
                                                                        option.categoryName
                                                                    }
                                                                </p>
                                                            </div>
                                                            {option.assignmentState ===
                                                            'CATEGORY_COVERED' ? (
                                                                <Tag className="shrink-0 border-0 bg-primary-subtle text-[10px] font-semibold text-primary-deep dark:bg-primary/15 dark:text-primary-light">
                                                                    Included by{' '}
                                                                    {
                                                                        option.coveredByCategory
                                                                    }
                                                                </Tag>
                                                            ) : option.assignmentState ===
                                                              'DIRECT_ASSIGNED' ? (
                                                                <Tag className="shrink-0 border-0 bg-gray-100 text-[10px] font-semibold text-gray-600 dark:bg-gray-800 dark:text-gray-300">
                                                                    Already
                                                                    assigned
                                                                </Tag>
                                                            ) : (
                                                                <Tag className="shrink-0 border-0 bg-emerald-50 text-[10px] font-semibold text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300">
                                                                    Available
                                                                </Tag>
                                                            )}
                                                        </div>
                                                    )
                                                }
                                                value={assignmentProductOptions.filter(
                                                    (o) =>
                                                        productPick.includes(
                                                            o.value,
                                                        ),
                                                )}
                                                onChange={(opts) =>
                                                    setProductPick(
                                                        (
                                                            opts as
                                                                | readonly Option<string>[]
                                                                | null
                                                        )?.map(
                                                            (o) => o.value,
                                                        ) ?? [],
                                                    )
                                                }
                                            />
                                        </FormItem>
                                        <p className="mt-2 min-h-10 text-xs leading-5 text-gray-500 dark:text-gray-400">
                                            Products marked “Included by …”
                                            already receive this exact discount
                                            through a category rule and cannot
                                            be assigned twice.
                                        </p>
                                        <div className="mt-3 flex justify-end">
                                            <Button
                                                size="sm"
                                                variant="default"
                                                loading={assignLoading}
                                                disabled={!productPick.length}
                                                onClick={() =>
                                                    void assignProducts()
                                                }
                                            >
                                                Add direct product
                                            </Button>
                                        </div>
                                    </div>
                                    <div className="rounded-xl border border-primary/20 bg-primary-subtle/20 p-4 dark:border-primary/25 dark:bg-primary/5">
                                        <div className="flex items-start gap-3">
                                            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary-subtle text-primary-deep dark:bg-primary/15 dark:text-primary-light">
                                                <HiOutlineCollection className="text-lg" />
                                            </span>
                                            <div>
                                                <p className="text-sm font-semibold text-gray-900 dark:text-gray-100">
                                                    Category rule
                                                </p>
                                                <p className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                                                    Recommended for a whole
                                                    product category, now and in
                                                    the future.
                                                </p>
                                            </div>
                                        </div>
                                        <FormItem
                                            label="Categories"
                                            className="mb-0 mt-4"
                                        >
                                            <Select<CategoryOption, true>
                                                isMulti
                                                isSearchable
                                                isLoading={productsLoading}
                                                options={
                                                    availableCategoryOptions
                                                }
                                                placeholder={
                                                    productsLoading
                                                        ? 'Loading categories…'
                                                        : availableCategoryOptions.length
                                                          ? 'Select categories…'
                                                          : 'All catalog categories are assigned'
                                                }
                                                noOptionsMessage={() =>
                                                    'No unassigned categories match'
                                                }
                                                value={availableCategoryOptions.filter(
                                                    (o) =>
                                                        categoryPick.includes(
                                                            o.value,
                                                        ),
                                                )}
                                                onChange={(opts) =>
                                                    setCategoryPick(
                                                        (
                                                            opts as
                                                                | readonly CategoryOption[]
                                                                | null
                                                        )?.map(
                                                            (o) => o.value,
                                                        ) ?? [],
                                                    )
                                                }
                                            />
                                        </FormItem>
                                        <p className="mt-2 min-h-10 text-xs leading-5 text-gray-500 dark:text-gray-400">
                                            {productsLoading
                                                ? 'Loading active Product Catalog categories…'
                                                : categoryPick.length
                                                  ? `${categoryMatchCount} active product${categoryMatchCount === 1 ? '' : 's'} will be covered immediately. New matching products will also inherit this discount.`
                                                  : availableCategoryOptions.length
                                                    ? `${availableCategoryOptions.length} unassigned categor${availableCategoryOptions.length === 1 ? 'y' : 'ies'} are available.`
                                                    : 'Every current Product Catalog category is already assigned to this template.'}
                                        </p>
                                        {categoryPick.length > 0 &&
                                        categoryMatchCount === 0 ? (
                                            <p className="mt-1 text-xs text-amber-600 dark:text-amber-300">
                                                No active products match yet,
                                                but future products in this
                                                category will be covered.
                                            </p>
                                        ) : null}
                                        <div className="mt-3 flex justify-end">
                                            <Button
                                                size="sm"
                                                variant="solid"
                                                loading={assignLoading}
                                                disabled={!categoryPick.length}
                                                onClick={() =>
                                                    void assignCategories()
                                                }
                                            >
                                                Add category rule
                                            </Button>
                                        </div>
                                    </div>
                                </div>
                            </section>
                        ) : null}

                        <section>
                            <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
                                <div>
                                    <p className="text-sm font-semibold text-gray-900 dark:text-gray-100">
                                        Current coverage
                                    </p>
                                    <p className="text-xs text-gray-500 dark:text-gray-400">
                                        Review direct exceptions separately from
                                        category-based coverage.
                                    </p>
                                </div>
                            </div>
                            <div className="grid gap-4 lg:grid-cols-2">
                                <AssignmentPanel
                                    icon={<HiOutlineCube />}
                                    title="Direct product exceptions"
                                    description="Specific products linked to this template."
                                    count={
                                        assignTemplate.productAssignments.length
                                    }
                                    emptyText="No direct product exceptions."
                                >
                                    {assignTemplate.productAssignments.map(
                                        (a) => {
                                            const option =
                                                assignmentProductOptions.find(
                                                    (product) =>
                                                        product.value ===
                                                        a.productId,
                                                )
                                            return (
                                                <div
                                                    key={a.id}
                                                    className="flex items-start justify-between gap-3 border-b border-gray-100 py-3 last:border-b-0 dark:border-gray-800"
                                                >
                                                    <div className="min-w-0">
                                                        <div className="flex flex-wrap items-center gap-2">
                                                            <p className="font-mono text-xs font-semibold text-gray-700 dark:text-gray-200">
                                                                {a.product.sku}
                                                            </p>
                                                            <Tag className="border-0 bg-gray-100 text-[10px] font-semibold text-gray-600 dark:bg-gray-800 dark:text-gray-300">
                                                                Direct
                                                            </Tag>
                                                        </div>
                                                        <p className="mt-1 truncate text-sm font-medium text-gray-900 dark:text-gray-100">
                                                            {a.product.name}
                                                        </p>
                                                        {option?.coveredByCategory ? (
                                                            <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">
                                                                Also covered by{' '}
                                                                {
                                                                    option.coveredByCategory
                                                                }
                                                                . Removing this
                                                                direct row will
                                                                not change the
                                                                discount while
                                                                that category
                                                                rule remains in
                                                                place.
                                                            </p>
                                                        ) : null}
                                                    </div>
                                                    {canAssign ? (
                                                        <Button
                                                            size="xs"
                                                            variant="plain"
                                                            icon={
                                                                <HiOutlineTrash />
                                                            }
                                                            title="Remove product"
                                                            aria-label={`Remove ${a.product.sku}`}
                                                            loading={
                                                                assignLoading
                                                            }
                                                            onClick={() =>
                                                                void removeProduct(
                                                                    a.productId,
                                                                )
                                                            }
                                                        />
                                                    ) : null}
                                                </div>
                                            )
                                        },
                                    )}
                                </AssignmentPanel>
                                <AssignmentPanel
                                    icon={<HiOutlineCollection />}
                                    title="Category rules"
                                    description="These rules automatically include matching new products."
                                    count={
                                        assignTemplate.categoryAssignments
                                            .length
                                    }
                                    emptyText="No category rules yet."
                                >
                                    {assignTemplate.categoryAssignments.map(
                                        (a) => {
                                            const categoryCode =
                                                normalizeCategoryCode(
                                                    a.categoryCode,
                                                )
                                            const coverage =
                                                categoryCoverageByCode.get(
                                                    categoryCode,
                                                )
                                            return (
                                                <div
                                                    key={a.id}
                                                    className="flex items-start justify-between gap-3 border-b border-gray-100 py-3 last:border-b-0 dark:border-gray-800"
                                                >
                                                    <div className="min-w-0">
                                                        <div className="flex flex-wrap items-center gap-2">
                                                            <p className="text-sm font-semibold text-gray-900 dark:text-gray-100">
                                                                {categoryNameByCode.get(
                                                                    categoryCode,
                                                                ) ??
                                                                    a.categoryCode}
                                                            </p>
                                                            <Tag className="border-0 bg-primary-subtle text-[10px] font-semibold text-primary-deep dark:bg-primary/15 dark:text-primary-light">
                                                                Category rule
                                                            </Tag>
                                                        </div>
                                                        <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                                                            {coverage?.coveredProductCount ??
                                                                0}{' '}
                                                            active catalog
                                                            product
                                                            {(coverage?.coveredProductCount ??
                                                                0) === 1
                                                                ? ''
                                                                : 's'}{' '}
                                                            covered now; future
                                                            matching products
                                                            are included
                                                            automatically.
                                                        </p>
                                                        {(coverage?.excludedProductCount ??
                                                            0) > 0 ? (
                                                            <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">
                                                                {
                                                                    coverage?.excludedProductCount
                                                                }{' '}
                                                                product
                                                                {coverage?.excludedProductCount ===
                                                                1
                                                                    ? ''
                                                                    : 's'}{' '}
                                                                excluded from
                                                                this category
                                                                rule.
                                                            </p>
                                                        ) : null}
                                                    </div>
                                                    {canAssign ? (
                                                        <Button
                                                            size="xs"
                                                            variant="plain"
                                                            icon={
                                                                <HiOutlineTrash />
                                                            }
                                                            title="Remove category"
                                                            aria-label={`Remove ${a.categoryCode}`}
                                                            loading={
                                                                assignLoading
                                                            }
                                                            onClick={() =>
                                                                void removeCategory(
                                                                    a.categoryCode,
                                                                )
                                                            }
                                                        />
                                                    ) : null}
                                                </div>
                                            )
                                        },
                                    )}
                                </AssignmentPanel>
                            </div>
                        </section>
                    </div>
                ) : null}
            </FormDialog>
        </PageContainer>
    )
}

function AssignmentMetric({
    icon,
    label,
    value,
}: {
    icon: ReactNode
    label: string
    value: number
}) {
    return (
        <div className="min-w-0 rounded-lg border border-gray-200 bg-gray-50 px-2.5 py-2 dark:border-gray-700 dark:bg-gray-900/40">
            <div className="flex items-center gap-1.5 text-gray-500 dark:text-gray-400">
                <span className="text-sm">{icon}</span>
                <span className="truncate text-[10px] font-medium uppercase tracking-wide">
                    {label}
                </span>
            </div>
            <p className="mt-1 text-lg font-semibold tabular-nums text-gray-900 dark:text-gray-100">
                {value}
            </p>
        </div>
    )
}

function AssignmentPanel({
    icon,
    title,
    description,
    count,
    emptyText,
    children,
}: {
    icon: ReactNode
    title: string
    description: string
    count: number
    emptyText: string
    children: ReactNode
}) {
    return (
        <section className="overflow-hidden rounded-xl border border-gray-200 bg-white dark:border-gray-700 dark:bg-gray-900/20">
            <div className="flex items-start justify-between gap-3 border-b border-gray-100 px-4 py-3 dark:border-gray-800">
                <div className="flex min-w-0 gap-2.5">
                    <span className="mt-0.5 text-lg text-gray-500 dark:text-gray-400">
                        {icon}
                    </span>
                    <div className="min-w-0">
                        <p className="text-sm font-semibold text-gray-900 dark:text-gray-100">
                            {title}
                        </p>
                        <p className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                            {description}
                        </p>
                    </div>
                </div>
                <Tag className="shrink-0 border-0 bg-gray-100 text-xs font-semibold text-gray-600 dark:bg-gray-800 dark:text-gray-300">
                    {count}
                </Tag>
            </div>
            <div className="min-h-20 px-4">
                {count === 0 ? (
                    <p className="py-5 text-xs text-gray-500 dark:text-gray-400">
                        {emptyText}
                    </p>
                ) : (
                    children
                )}
            </div>
        </section>
    )
}

export default DiscountManagementDashboard
