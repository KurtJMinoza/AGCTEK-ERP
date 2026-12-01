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
    HiOutlineCheckCircle,
    HiOutlineClipboardList,
    HiOutlineEye,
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
import AdaptiveCard from '@/components/shared/AdaptiveCard'
import FormDialog from '@/components/shared/FormDialog'
import StatusBadge, { type StatusTone } from '@/components/shared/StatusBadge'
import Card from '@/components/ui/Card'
import Button from '@/components/ui/Button'
import Input from '@/components/ui/Input'
import Select from '@/components/ui/Select'
import Tabs from '@/components/ui/Tabs'
import Alert from '@/components/ui/Alert'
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

const STATUS_META: Record<
    DiscountStatus,
    { label: string; tone: StatusTone }
> = {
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

const formatTypeValue = (row: DiscountTemplateListRow) => {
    const value = numericDiscountValue(row.value)
    if (row.discountType === 'PERCENT') return `${value}% off`
    return `${formatSdMoney(value)} off`
}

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
    const parentBreadcrumbs = useMemo(
        () => sdParentBreadcrumbs(ROUTE_PATH),
        [],
    )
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
    const [categoryInput, setCategoryInput] = useState('')
    const [products, setProducts] = useState<SdProductRecord[]>([])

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
                status: (statusFilter || undefined) as DiscountStatus | undefined,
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
        if (!companyId) return
        try {
            setProducts(await listProducts({ companyId, activeOnly: true }))
        } catch (err) {
            setFormError(
                err instanceof Error ? err.message : 'Unable to load products',
            )
        }
    }, [companyId])

    const productOptions = useMemo(
        () =>
            products.map((p) => ({
                value: p.id,
                label: `${p.sku} — ${p.name}`,
            })),
        [products],
    )

    const openCreate = () => {
        setEditing(null)
        setForm(emptyForm())
        setFormError(null)
        setFormOpen(true)
        void ensureProducts()
    }

    const openEdit = (row: DiscountTemplateListRow) => {
        setEditing(row)
        setForm(formFromTemplate(row))
        setFormError(null)
        setFormOpen(true)
        void ensureProducts()
    }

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

    const changeStatus = async (row: DiscountTemplateListRow, status: DiscountStatus) => {
        setStatusBusyId(row.id)
        try {
            await setDiscountTemplateStatus(row.id, status)
            notify('success', 'Status', `${row.code} is now ${status.toLowerCase()}.`)
            void fetchTemplates()
        } catch (err) {
            notify(
                'danger',
                'Status',
                err instanceof Error ? err.message : 'Unable to update status',
            )
        } finally {
            setStatusBusyId(null)
        }
    }

    const openAssignments = async (row: DiscountTemplateListRow) => {
        setAssignError(null)
        setProductPick([])
        setCategoryInput('')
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
    }

    const assignProducts = async () => {
        if (!assignTemplate || !companyId || !productPick.length) return
        setAssignLoading(true)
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
                err instanceof Error ? err.message : 'Unable to assign products',
            )
        } finally {
            setAssignLoading(false)
        }
    }

    const assignCategories = async () => {
        if (!assignTemplate || !companyId) return
        const codes = categoryInput
            .split(/[,;\n]+/)
            .map((c) => c.trim())
            .filter(Boolean)
        if (!codes.length) {
            setAssignError('Enter one or more category codes')
            return
        }
        setAssignLoading(true)
        try {
            setAssignTemplate(
                await assignDiscountCategories(
                    assignTemplate.id,
                    companyId,
                    codes,
                ),
            )
            setCategoryInput('')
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
                header: 'Code',
                accessorKey: 'code',
                cell: ({ row }) => (
                    <span className="font-mono text-xs font-semibold">
                        {row.original.code}
                    </span>
                ),
            },
            {
                header: 'Name',
                accessorKey: 'name',
                cell: ({ row }) => (
                    <div className="min-w-[10rem]">
                        <div className="font-medium text-gray-900 dark:text-gray-100">
                            {row.original.name}
                        </div>
                        {row.original.description ? (
                            <div className="text-xs text-gray-500 line-clamp-1">
                                {row.original.description}
                            </div>
                        ) : null}
                    </div>
                ),
            },
            {
                header: 'Type / value',
                id: 'typeValue',
                cell: ({ row }) => (
                    <span className="text-sm tabular-nums">
                        {formatTypeValue(row.original)}
                    </span>
                ),
            },
            {
                header: 'Validity',
                id: 'validity',
                cell: ({ row }) => {
                    const from = row.original.validFrom
                    const to = row.original.validTo
                    if (!from && !to) return <span className="text-gray-400">—</span>
                    return (
                        <span className="text-xs text-gray-600 dark:text-gray-300">
                            {from ? formatSdDate(from) : '…'} →{' '}
                            {to ? formatSdDate(to) : 'open'}
                        </span>
                    )
                },
            },
            {
                header: 'Status',
                accessorKey: 'status',
                cell: ({ row }) => {
                    const meta = STATUS_META[row.original.status]
                    return (
                        <StatusBadge tone={meta.tone}>{meta.label}</StatusBadge>
                    )
                },
            },
            {
                header: 'Products',
                id: 'products',
                cell: ({ row }) => (
                    <span className="tabular-nums">
                        {row.original._count?.productAssignments ?? 0}
                    </span>
                ),
            },
            {
                header: 'Categories',
                id: 'categories',
                cell: ({ row }) => (
                    <span className="tabular-nums">
                        {row.original._count?.categoryAssignments ?? 0}
                    </span>
                ),
            },
            {
                header: 'Actions',
                id: 'actions',
                cell: ({ row }) => {
                    const r = row.original
                    return (
                        <div className="flex flex-wrap gap-1">
                            {canManage && r.status !== 'ARCHIVED' ? (
                                <Button
                                    size="xs"
                                    icon={<HiOutlinePencil />}
                                    onClick={() => openEdit(r)}
                                >
                                    Edit
                                </Button>
                            ) : null}
                            {canAssign && r.status !== 'ARCHIVED' ? (
                                <Button
                                    size="xs"
                                    icon={<HiOutlineTag />}
                                    onClick={() => void openAssignments(r)}
                                >
                                    Assign
                                </Button>
                            ) : null}
                            {canActivate && r.status === 'INACTIVE' ? (
                                <Button
                                    size="xs"
                                    icon={<HiOutlineCheckCircle />}
                                    loading={statusBusyId === r.id}
                                    onClick={() =>
                                        void changeStatus(r, 'ACTIVE')
                                    }
                                >
                                    Activate
                                </Button>
                            ) : null}
                            {canActivate && r.status === 'ACTIVE' ? (
                                <Button
                                    size="xs"
                                    icon={<HiOutlineStop />}
                                    loading={statusBusyId === r.id}
                                    onClick={() =>
                                        void changeStatus(r, 'INACTIVE')
                                    }
                                >
                                    Deactivate
                                </Button>
                            ) : null}
                            {canActivate &&
                            (r.status === 'ACTIVE' || r.status === 'INACTIVE') ? (
                                <Button
                                    size="xs"
                                    icon={<HiOutlineArchive />}
                                    loading={statusBusyId === r.id}
                                    onClick={() =>
                                        void changeStatus(r, 'ARCHIVED')
                                    }
                                >
                                    Archive
                                </Button>
                            ) : null}
                        </div>
                    )
                },
            },
        ],
        [canActivate, canAssign, canManage, statusBusyId],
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
                    const p = products.find((x) => x.id === row.original.productId)
                    return p ? `${p.sku} — ${p.name}` : row.original.productId
                },
            },
            {
                header: 'List price',
                id: 'list',
                cell: ({ row }) =>
                    formatSdMoney(numericDiscountValue(row.original.listUnitPrice)),
            },
            {
                header: 'Discount',
                id: 'disc',
                cell: ({ row }) =>
                    row.original.discountCode ? (
                        <span className="text-sm">
                            {row.original.discountCode} ({row.original.discountName})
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
                        {formatSdMoney(numericDiscountValue(row.original.unitPrice))}
                    </span>
                ),
            },
        ],
        [products],
    )

    const branchOptions = companyId
        ? branchOptionsForCompany(companyId)
        : []

    const showCompanyPicker = !branchesLoading && companyOptions.length > 1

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
                                if (mainTab === 'templates') void fetchTemplates()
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

            <div className="mb-4 flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
                {showCompanyPicker ? (
                    <FormItem label="Company" className="mb-0 md:min-w-[14rem]">
                        <Select<Option<string>>
                            options={companyOptions}
                            value={
                                companyOptions.find((o) => o.value === companyId) ??
                                null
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
                    <p className="text-sm text-gray-600 dark:text-gray-300">
                        Company:{' '}
                        <span className="font-medium">
                            {companyOptions[0].label}
                        </span>
                    </p>
                ) : branchesLoading ? (
                    <p className="text-sm text-gray-500">Loading companies…</p>
                ) : (
                    <Alert showIcon type="warning" className="flex-1">
                        No company scope — assign branches in Organization Master.
                    </Alert>
                )}
            </div>

            <Card>
                <Tabs
                    value={mainTab}
                    onChange={(v) => setMainTab(v as MainTab)}
                >
                    <Tabs.TabList>
                        <Tabs.TabNav value="templates">
                            Templates
                        </Tabs.TabNav>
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
                        <div className="my-4 flex flex-col gap-3 md:flex-row md:items-center">
                            <Input
                                className="md:max-w-md"
                                prefix={<HiOutlineSearch className="text-lg" />}
                                placeholder="Search code or name…"
                                value={searchInput}
                                onChange={(e) => setSearchInput(e.target.value)}
                            />
                            <Select<Option<string>>
                                className="md:min-w-[10rem]"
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
                        </div>
                        <SdDataTable
                            columns={columns}
                            data={rows}
                            loading={loading && rows.length === 0}
                            noData={!loading && rows.length === 0}
                            pagingData={{ total, pageIndex: page, pageSize }}
                            onPaginationChange={setPage}
                            onSelectChange={(size) => {
                                setPageSize(size)
                                setPage(1)
                            }}
                        />
                    </>
                ) : null}

                {mainTab === 'preview' ? (
                    <div className="space-y-4 py-4">
                        <Alert showIcon type="info">
                            Preview resolves the best active discount per product
                            for the selected company (optional branch scope).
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
                                            (opts as Option<string>[] | null)?.map(
                                                (o) => o.value,
                                            ) ?? [],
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
                title={editing ? `Edit ${editing.code}` : 'New discount template'}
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
                                setForm((p) => ({ ...p, value: e.target.value }))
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
                onClose={() => {
                    setAssignOpen(false)
                    setAssignTemplate(null)
                }}
                icon={<HiOutlineTag />}
                title={
                    assignTemplate
                        ? `Assignments — ${assignTemplate.code}`
                        : 'Assignments'
                }
                description="Product assignments win over category rules. Category codes match normalized Product Catalog categories."
                size="lg"
                footer={
                    <Button
                        type="button"
                        onClick={() => {
                            setAssignOpen(false)
                            setAssignTemplate(null)
                        }}
                    >
                        Close
                    </Button>
                }
            >
                {assignError ? (
                    <Alert showIcon type="danger" className="mb-4">
                        {assignError}
                    </Alert>
                ) : null}
                {assignLoading && !assignTemplate ? (
                    <p className="text-sm text-gray-500">Loading…</p>
                ) : assignTemplate ? (
                    <div className="space-y-6">
                        {canAssign ? (
                            <>
                                <div>
                                    <p className="mb-2 text-sm font-semibold">
                                        Assign products
                                    </p>
                                    <Select
                                        isMulti
                                        isSearchable
                                        options={productOptions}
                                        value={productOptions.filter((o) =>
                                            productPick.includes(o.value),
                                        )}
                                        onChange={(opts) =>
                                            setProductPick(
                                                (opts as Option<string>[] | null)?.map(
                                                    (o) => o.value,
                                                ) ?? [],
                                            )
                                        }
                                    />
                                    <Button
                                        className="mt-2"
                                        size="sm"
                                        variant="solid"
                                        loading={assignLoading}
                                        disabled={!productPick.length}
                                        onClick={() => void assignProducts()}
                                    >
                                        Add products
                                    </Button>
                                </div>
                                <div>
                                    <p className="mb-2 text-sm font-semibold">
                                        Assign categories
                                    </p>
                                    <Input
                                        textArea
                                        rows={2}
                                        placeholder="Category codes, comma-separated"
                                        value={categoryInput}
                                        onChange={(e) =>
                                            setCategoryInput(e.target.value)
                                        }
                                    />
                                    <Button
                                        className="mt-2"
                                        size="sm"
                                        variant="solid"
                                        loading={assignLoading}
                                        onClick={() => void assignCategories()}
                                    >
                                        Add categories
                                    </Button>
                                </div>
                            </>
                        ) : null}

                        <AssignmentSection title="Product assignments">
                            {assignTemplate.productAssignments.length === 0 ? (
                                <p className="text-xs text-gray-500">None</p>
                            ) : (
                                <ul className="space-y-1 text-sm">
                                    {assignTemplate.productAssignments.map((a) => (
                                        <li
                                            key={a.id}
                                            className="flex items-center justify-between gap-2 rounded border border-gray-100 px-2 py-1 dark:border-gray-700"
                                        >
                                            <span>
                                                {a.product.sku} — {a.product.name}
                                            </span>
                                            {canAssign ? (
                                                <Button
                                                    size="xs"
                                                    icon={<HiOutlineTrash />}
                                                    loading={assignLoading}
                                                    onClick={() =>
                                                        void removeProduct(
                                                            a.productId,
                                                        )
                                                    }
                                                />
                                            ) : null}
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </AssignmentSection>

                        <AssignmentSection title="Category assignments">
                            {assignTemplate.categoryAssignments.length === 0 ? (
                                <p className="text-xs text-gray-500">None</p>
                            ) : (
                                <ul className="space-y-1 text-sm">
                                    {assignTemplate.categoryAssignments.map((a) => (
                                        <li
                                            key={a.id}
                                            className="flex items-center justify-between gap-2 rounded border border-gray-100 px-2 py-1 dark:border-gray-700"
                                        >
                                            <span className="font-mono text-xs">
                                                {a.categoryCode}
                                                {a.exclusions?.length ? (
                                                    <span className="ml-2 text-gray-500">
                                                        ({a.exclusions.length}{' '}
                                                        exclusions)
                                                    </span>
                                                ) : null}
                                            </span>
                                            {canAssign ? (
                                                <Button
                                                    size="xs"
                                                    icon={<HiOutlineTrash />}
                                                    loading={assignLoading}
                                                    onClick={() =>
                                                        void removeCategory(
                                                            a.categoryCode,
                                                        )
                                                    }
                                                />
                                            ) : null}
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </AssignmentSection>
                    </div>
                ) : null}
            </FormDialog>
        </PageContainer>
    )
}

function AssignmentSection({
    title,
    children,
}: {
    title: string
    children: ReactNode
}) {
    return (
        <AdaptiveCard>
            <p className="mb-2 text-sm font-semibold text-gray-900 dark:text-gray-100">
                {title}
            </p>
            {children}
        </AdaptiveCard>
    )
}

export default DiscountManagementDashboard