'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { Controller, useForm, useWatch } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { HiOutlineArrowLeft, HiOutlineArrowRight, HiOutlineCube } from 'react-icons/hi'
import Steps from '@/components/ui/Steps'
import FormDialog from '@/components/shared/FormDialog'
import NumericInput from '@/components/shared/NumericInput'
import Button from '@/components/ui/Button'
import Input from '@/components/ui/Input'
import Select from '@/components/ui/Select'
import Switcher from '@/components/ui/Switcher'
import { Form, FormItem } from '@/components/ui/Form'
import { isRenderableImageSrc } from '@/utils/productImage'
import ProductCatalogImageGallery from './ProductCatalogImageGallery'
import ProductOptionsPanel from './ProductOptionsPanel'
import {
    normalizeOptionsDraft,
    productOptionVariantsService,
    type OptionsVariantsDraft,
    type ProductOptionsVariants,
} from '../services/productOptionVariantsService'
import { validateOptionsVariants } from '../services/productOptionVariantsValidation'
import { RETAIL_DIVISION_ID } from '@/types/storefront/retail'
import ProductCatalogMaterialSection from './ProductCatalogMaterialSection'
import ProductMaterialSection from './ProductMaterialSection'
import ProductReviewSection from './ProductReviewSection'
import { productMaterialAssignmentService } from '../services/productMaterialAssignmentService'
import { productAttribute } from '../services/productCatalogService'
import {
    fetchMaterialCatalogReference,
    type MaterialCatalogReference,
} from '../services/materialCatalogReferenceService'
import {
    EMPTY_MEASUREMENTS,
    measurementsFromMaterial,
    productMeasurements,
    type ProductMeasurements,
} from '../services/productMeasurements'
import { LPG_DIVISION_ID, isLpgAddon } from '../catalogs/lpgCatalog'
import {
    productImageGallery,
    productVideos,
    listProducts,
    suggestProductSku,
    type ProductInput,
    type SdProductRecord,
} from '../services/productCatalogService'
import {
    numericDiscountValue,
    resolveDiscount,
} from '../services/discountService'
import { formatSdMoney } from './SdDataTableCells'

const MAX_PRICE = 999_999_999.99

const productSchema = z
    .object({
        divisionId: z.string().min(1, 'Select a division'),
        autoGenerateSku: z.boolean(),
        sku: z.string().trim().max(64),
        imageGallery: z.array(z.string()),
        videoUrls: z.array(z.string()),
        addOn: z.boolean(),
        name: z.string().trim().min(2, 'At least 2 characters').max(200),
        brand: z.string().trim().max(80),
        price: z
            .number({ message: 'Selling price is required' })
            .min(0.01, 'Enter a selling price greater than zero')
            .max(MAX_PRICE, 'Price is too large'),
        // Optional: a product without a discount has no compare-at price.
        originalPrice: z
            .number({ message: 'Enter a number or leave it empty' })
            .min(0.01, 'Enter an original price greater than zero')
            .max(MAX_PRICE, 'Price is too large')
            .optional(),
        imageUrl: z
            .string()
            .trim()
            .max(1000)
            .refine(
                (value) => value === '' || isRenderableImageSrc(value),
                'Use a full https:// link or a site path starting with /',
            ),
        badge: z.string().trim().max(60),
        description: z.string().trim().max(2000),
        sortOrder: z.number().int().min(0).max(100_000),
        isActive: z.boolean(),
        /** Stored item nature; only STOCK_ITEM is inventory-relevant. */
        productType: z.enum(['STOCK_ITEM', 'NON_STOCK_ITEM', 'SERVICE']),
        /** SIMPLE = one hidden variant; VARIABLE = customer-selectable options. */
        productConfig: z.enum(['SIMPLE', 'VARIABLE']),
        companyId: z.string(),
        materialLinkMode: z.enum(['single', 'multiple']),
        materialIds: z.array(z.string()),
        /**
         * The existing Material Master item a SIMPLE product links (its
         * hidden default variant). VARIABLE products link one material per
         * variant in the Options & Variants step.
         */
        materialId: z.string(),
        measurements: z.object({
            unit: z.string().trim().max(120),
            weight: z.string().trim().max(120),
            dimensions: z.string().trim().max(120),
            volume: z.string().trim().max(120),
        }),
        /** Catalog expiry override (YYYY-MM-DD); overrides MM reference when set. */
        catalogExpiryDate: z.string().optional().or(z.literal('')),
    })
    .refine(
        (values) =>
            values.originalPrice == null || values.originalPrice > values.price,
        {
        path: ['originalPrice'],
        message: 'Must be higher than the selling price',
    })
    .refine(
        (values) =>
            values.materialLinkMode !== 'single' ||
            values.materialIds.length <= 1,
        {
            path: ['materialIds'],
            message: 'Single-material mode allows only one MM material',
        },
    )
    .refine(
        (values) =>
            values.autoGenerateSku ||
            (values.sku.trim().length > 0 &&
                /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(values.sku.trim())),
        {
            path: ['sku'],
            message: 'Enter a SKU or turn on auto-generate',
        },
    )

/**
 * A SIMPLE stock product must link an existing MM material before it can be
 * saved. Create links the material through `materialId`; edit links it through
 * the `materialIds` array populated from the active product–material
 * assignment. VARIABLE products link one material per variant instead, and
 * non-stock / service products carry no inventory link at all.
 */
function ProductDiscountPreview({
    companyId,
    productId,
    listUnitPrice,
}: {
    companyId: string
    productId: string
    listUnitPrice: number
}) {
    const [loading, setLoading] = useState(false)
    const [message, setMessage] = useState<string | null>(null)
    const [line, setLine] = useState<string | null>(null)

    useEffect(() => {
        if (!companyId || !productId || listUnitPrice <= 0) {
            setLine(null)
            setMessage(null)
            return
        }
        let alive = true
        setLoading(true)
        resolveDiscount({ companyId, productId, listUnitPrice })
            .then((r) => {
                if (!alive) return
                if (r.discountCode) {
                    setLine(
                        `${r.discountCode} (${r.discountName ?? 'discount'}) → net ${formatSdMoney(numericDiscountValue(r.unitPrice))}`,
                    )
                    setMessage(null)
                } else {
                    setLine(null)
                    setMessage('No active discount applies for this company.')
                }
            })
            .catch((err: unknown) => {
                if (!alive) return
                setLine(null)
                setMessage(
                    err instanceof Error
                        ? err.message
                        : 'Unable to resolve discount',
                )
            })
            .finally(() => {
                if (alive) setLoading(false)
            })
        return () => {
            alive = false
        }
    }, [companyId, productId, listUnitPrice])

    if (loading) {
        return (
            <p className="mt-1 text-xs text-gray-500">Checking discount…</p>
        )
    }
    if (line) {
        return (
            <p className="mt-1 text-xs text-primary">{line}</p>
        )
    }
    if (message) {
        return <p className="mt-1 text-xs text-gray-500">{message}</p>
    }
    return null
}

const buildProductSchema = (editing: boolean) =>
    productSchema.refine(
        (values) =>
            values.productType !== 'STOCK_ITEM' ||
            values.productConfig !== 'SIMPLE' ||
            (values.companyId.trim().length > 0 &&
                (editing
                    ? values.materialIds.length > 0
                    : values.materialId.trim().length > 0)),
        {
            path: editing ? ['materialIds'] : ['materialId'],
            message: editing
                ? 'Link the existing MM material this product sells'
                : 'Select the company and the existing MM material this product sells',
        },
    )

type FormShape = z.infer<typeof productSchema>
type Option = { value: string; label: string }

const FORM_ID = 'sd-product-form'

/** Dynamic wizard steps based on product config selection. */
const getCreateWizardSteps = (config: 'SIMPLE' | 'VARIABLE') =>
    config === 'VARIABLE'
        ? [
              'Product info',
              'Material',
              'Pricing & media',
              'Details',
              'Options & Variants',
              'Review',
          ] as const
        : [
              'Product info',
              'Material',
              'Pricing & media',
              'Details',
              'Review',
          ] as const

type WizardSteps = ReturnType<typeof getCreateWizardSteps>

/** Wizard step index of "Options & Variants" (VARIABLE products only). */
const OPTIONS_VARIANTS_STEP_INDEX = 4

const CREATE_STEP_FIELDS: (keyof FormShape | `measurements.${keyof ProductMeasurements}`)[][] = [
    ['sku', 'name', 'companyId'],
    ['companyId', 'materialId'],
    ['price', 'originalPrice', 'badge', 'imageUrl'],
    ['description', 'sortOrder', 'isActive'],
    [],
    [],
]

const BADGE_PRESETS = ['Best Seller', 'New', 'Sale', 'Hot Deal', 'Limited']

const toFormValues = (
    product: SdProductRecord | null | undefined,
    defaultDivisionId: string,
): FormShape =>
    product
        ? {
              divisionId: product.divisionId,
              autoGenerateSku: false,
              sku: product.sku,
              name: product.name,
              brand: product.brand ?? '',
              price: product.price,
              originalPrice: product.originalPrice ?? undefined,
              imageUrl: product.imageUrl,
              imageGallery: productImageGallery(product).filter(
                  (url) => url !== product.imageUrl,
              ),
              videoUrls: productVideos(product),
              addOn: isLpgAddon(product),
              badge: product.badge ?? '',
              description: product.description,
              sortOrder: product.sortOrder,
              isActive: product.isActive,
              // Keep the stored item nature: editing a service / non-stock
              // product must not turn it into a stock item.
              productType: product.productType ?? 'STOCK_ITEM',
              productConfig:
                  product.productConfig === 'VARIABLE' ? 'VARIABLE' : 'SIMPLE',
              companyId: '',
              materialLinkMode: 'single',
              materialIds: [],
              materialId: '',
              catalogExpiryDate: '',
              measurements: productMeasurements(product),
          }
        : {
              divisionId: defaultDivisionId || RETAIL_DIVISION_ID,
              autoGenerateSku: true,
              sku: '',
              name: '',
              brand: '',
              price: undefined as unknown as number,
              originalPrice: undefined,
              imageUrl: '',
              imageGallery: [],
              videoUrls: [],
              addOn: false,
              badge: '',
              description: '',
              sortOrder: 0,
              isActive: true,
              productType: 'STOCK_ITEM',
              productConfig: 'SIMPLE' as const,
              companyId: '',
              materialLinkMode: 'single',
              materialIds: [],
              materialId: '',
              catalogExpiryDate: '',
              measurements: { ...EMPTY_MEASUREMENTS },
          }

const MEASUREMENT_FIELDS: {
    key: keyof ProductMeasurements
    label: string
    placeholder: string
}[] = [
    { key: 'unit', label: 'Unit of measure', placeholder: 'e.g. PCS (Piece)' },
    { key: 'weight', label: 'Weight', placeholder: 'e.g. 0.25 KG' },
    {
        key: 'dimensions',
        label: 'Dimensions (L × W × H)',
        placeholder: 'e.g. 30 × 20 × 10 CM',
    },
    { key: 'volume', label: 'Volume', placeholder: 'e.g. 1.5 L' },
]

/** Converts a stored options+variants payload into the editable draft shape. */
const toOptionsVariantsDraft = (
    payload: ProductOptionsVariants,
): OptionsVariantsDraft => {
    const optionOrder = new Map(
        payload.options.map((option, index) => [option.id, index]),
    )
    return {
        variantImageMode: payload.variantImageMode,
        options: payload.options.map((option) => ({
            name: option.name,
            isRequired: option.isRequired,
            displayStyle: option.displayStyle,
            values: option.values.map((value) => ({
                value: value.value,
                swatchColor: value.swatchColor,
                imageUrl: value.imageUrl,
            })),
        })),
        variants: payload.variants.map((variant) => ({
            variantName: variant.variantName,
            sku: variant.sku,
            barcode: variant.barcode,
            price: variant.price,
            compareAtPrice: variant.compareAtPrice,
            cost: variant.cost,
            imageUrl: variant.imageUrl,
            weight: variant.weight,
            isActive: variant.isActive,
            isDefault: variant.isDefault,
            sortOrder: variant.sortOrder,
            materialId: variant.materialId,
            companyId: variant.companyId,
            salesUomId: variant.salesUomId,
            materialUomId: variant.materialUomId,
            optionValues: [...variant.optionValues]
                .sort(
                    (a, b) =>
                        (optionOrder.get(a.optionId) ?? 0) -
                        (optionOrder.get(b.optionId) ?? 0),
                )
                .map((link) => link.value),
        })),
    }
}

/**
 * Auto-saved "Add New Product" draft. Written on every form change (debounced)
 * and restored when the wizard is reopened, so an accidentally closed tab or
 * dialog does not lose the in-progress product. Cleared once the product saves.
 */
const PRODUCT_DRAFT_KEY = 'sd-product-draft:v1'

type ProductFormDraft = {
    savedAt: number
    wizardStep: number
    optionsVariants: OptionsVariantsDraft | null
    values: Partial<FormShape>
}

const readProductFormDraft = (): ProductFormDraft | null => {
    if (typeof window === 'undefined') return null
    try {
        const raw = window.localStorage.getItem(PRODUCT_DRAFT_KEY)
        if (!raw) return null
        const parsed = JSON.parse(raw) as ProductFormDraft
        return parsed && typeof parsed === 'object' ? parsed : null
    } catch {
        return null
    }
}

const writeProductFormDraft = (draft: ProductFormDraft) => {
    if (typeof window === 'undefined') return
    try {
        window.localStorage.setItem(PRODUCT_DRAFT_KEY, JSON.stringify(draft))
    } catch {
        /* storage full / unavailable — draft is best-effort */
    }
}

const clearProductFormDraft = () => {
    if (typeof window === 'undefined') return
    try {
        window.localStorage.removeItem(PRODUCT_DRAFT_KEY)
    } catch {
        /* ignore */
    }
}

type ProductFormDialogProps = {
    isOpen: boolean
    mode: 'create' | 'edit'
    product?: SdProductRecord | null
    /** Preselected division for new products (the current filter). */
    defaultDivisionId?: string
    saving?: boolean
    onClose: () => void
    onSubmit: (values: ProductInput) => void | Promise<void>
}

const ProductFormDialog = ({
    isOpen,
    mode,
    product,
    defaultDivisionId = RETAIL_DIVISION_ID,
    saving,
    onClose,
    onSubmit,
}: ProductFormDialogProps) => {
    const editing = mode === 'edit'
    const schema = useMemo(() => buildProductSchema(editing), [editing])
    const {
        control,
        handleSubmit,
        reset,
        setValue,
        getValues,
        watch,
        trigger,
        setError,
        formState: { errors },
    } = useForm<FormShape>({
        defaultValues: toFormValues(product, defaultDivisionId),
        resolver: zodResolver(schema),
    })

    /** Primary material whose MM measurements were last applied to the form. */
    const measuredMaterialRef = useRef<string | null>(null)

    /** Category of the primary linked material, owned by Materials Management. */
    const [mmCategory, setMmCategory] = useState<string | null>(null)
    /** Valuation currency from the primary linked MM material (pricing labels). */
    const [valuationCurrency, setValuationCurrency] = useState<string | null>(
        null,
    )
    /** True when every linked MM material has a sale-ready tax configuration. */
    const [taxReady, setTaxReady] = useState(true)
    const [allowIncompleteTaxSetup, setAllowIncompleteTaxSetup] = useState(false)

    /**
     * Initialise the form when the dialog opens.
     *
     * `reset` from useForm() is a NEW function reference on every render, so
     * this effect would re-run constantly and wipe the form (and bounce the
     * wizard back to step 1) on every keystroke. The one-shot guard makes it
     * run exactly once per open.
     */
    const initialisedForOpen = useRef(false)
    useEffect(() => {
        if (!isOpen) {
            initialisedForOpen.current = false
            return
        }
        if (initialisedForOpen.current) return
        initialisedForOpen.current = true
        reset(toFormValues(product, defaultDivisionId))
        measuredMaterialRef.current = null
        setMmCategory(product?.category ?? null)
        setValuationCurrency(null)
        setTaxReady(true)
        setAllowIncompleteTaxSetup(false)
        setWizardStep(0)
        setOptionsAttempted(false)
        setOptionsInitial(null)
        setOptionsDraft(null)
    }, [isOpen, product, defaultDivisionId, reset])

    useEffect(() => {
        if (!isOpen || !editing || !product?.id) return
        let cancelled = false
        void productOptionVariantsService
            .getForProduct(product.id)
            .then((payload) => {
                if (cancelled) return
                const variant =
                    payload.variants.find((v) => v.isDefault) ??
                    payload.variants[0]
                const raw = (variant as { catalogExpiryDate?: string | null })
                    ?.catalogExpiryDate
                if (raw) {
                    setValue('catalogExpiryDate', String(raw).slice(0, 10))
                }
            })
        return () => {
            cancelled = true
        }
    }, [isOpen, editing, product?.id, setValue])

    const divisionId = useWatch({ control, name: 'divisionId' })
    const autoGenerateSku = useWatch({ control, name: 'autoGenerateSku' })
    const productConfig = useWatch({ control, name: 'productConfig' })
    const productType = useWatch({ control, name: 'productType' })
    const materialIds = useWatch({ control, name: 'materialIds' })
    const rawMaterialId = useWatch({ control, name: 'materialId' })
    const materialIdWatch =
        typeof rawMaterialId === 'string' ? rawMaterialId : ''
    const rawCompanyId = useWatch({ control, name: 'companyId' })
    // The company field holds the option VALUE (a string).
    const companyId =
        typeof rawCompanyId === 'string' ? rawCompanyId : ''
    const CREATE_WIZARD_STEPS = getCreateWizardSteps(productConfig ?? 'SIMPLE')
    const createWizard = !editing
    const [wizardStep, setWizardStep] = useState(0)
    const [uploading, setUploading] = useState(false)
    const [optionsInitial, setOptionsInitial] =
        useState<ProductOptionsVariants | null>(null)
    const [optionsDraft, setOptionsDraft] =
        useState<OptionsVariantsDraft | null>(null)
    const [draftRestored, setDraftRestored] = useState(false)
    const draftTimer = useRef<number | null>(null)
    /** Shows inline Options & Variants errors after a failed save attempt. */
    const [optionsAttempted, setOptionsAttempted] = useState(false)
    const optionsSectionRef = useRef<HTMLDivElement | null>(null)
    const optionsIssues =
        optionsAttempted && optionsDraft
            ? validateOptionsVariants(optionsDraft)
            : []

    /**
     * Restore an auto-saved draft when the create wizard reopens.
     *
     * `reset` from useForm() is a NEW function reference on every render, so
     * this effect re-runs constantly. Without the one-shot guard it called
     * `reset(draft.values)` on every render — which silently wiped whatever
     * the user had just selected (e.g. the material in the Material step) and
     * bounced the wizard back to step 1. The draft is therefore restored
     * exactly once per open.
     */
    const draftRestoredForOpen = useRef(false)
    useEffect(() => {
        if (!isOpen || editing) {
            draftRestoredForOpen.current = false
            return
        }
        if (draftRestoredForOpen.current) return
        const draft = readProductFormDraft()
        if (!draft) return
        draftRestoredForOpen.current = true
        reset({
            ...toFormValues(null, defaultDivisionId),
            ...draft.values,
        })
        // Values are restored, but the wizard restarts at step 1 so the
        // Options & Variants step never becomes a confusing landing page.
        setWizardStep(0)
        setOptionsAttempted(false)
        if (draft.optionsVariants) {
            setOptionsDraft(normalizeOptionsDraft(draft.optionsVariants))
        }
        setDraftRestored(true)
    }, [isOpen, editing, reset, defaultDivisionId])

    /**
     * Persist the in-progress draft (debounced) on every form change.
     *
     * `watch` is a new reference on every render, so the latest wizard step
     * and options draft are kept in refs — otherwise the subscription would
     * be torn down and rebuilt on every render and could miss a change.
     */
    const draftContextRef = useRef({ wizardStep, optionsDraft })
    draftContextRef.current = { wizardStep, optionsDraft }

    useEffect(() => {
        if (!isOpen || editing) return
        const subscription = watch((values) => {
            if (draftTimer.current) {
                window.clearTimeout(draftTimer.current)
            }
            draftTimer.current = window.setTimeout(() => {
                const ctx = draftContextRef.current
                writeProductFormDraft({
                    savedAt: Date.now(),
                    wizardStep: ctx.wizardStep,
                    optionsVariants: ctx.optionsDraft ?? null,
                    values: values as Partial<FormShape>,
                })
            }, 400)
        })
        return () => {
            subscription.unsubscribe()
            if (draftTimer.current) {
                window.clearTimeout(draftTimer.current)
            }
        }
    }, [isOpen, editing, watch])

    /** Load existing options + variants when editing (create keeps restored drafts). */
    useEffect(() => {
        if (!isOpen || !product?.id) return
        let alive = true
        productOptionVariantsService
            .getForProduct(product.id)
            .then((payload) => {
                if (!alive) return
                setOptionsInitial(payload)
                setOptionsDraft(
                    payload.hasVariants
                        ? toOptionsVariantsDraft(payload)
                        : null,
                )
            })
            .catch(() => {
                if (alive) {
                    setOptionsInitial(null)
                    setOptionsDraft(null)
                }
            })
        return () => {
            alive = false
        }
    }, [isOpen, product?.id])
    const [editMaterialIds, setEditMaterialIds] = useState<string[]>([])
    const [editCompanyId, setEditCompanyId] = useState<string | null>(null)
    const [mmStockRefreshKey, setMmStockRefreshKey] = useState(0)

    useEffect(() => {
        if (isOpen) setMmStockRefreshKey((k) => k + 1)
    }, [isOpen])

    useEffect(() => {
        if (!isOpen || editing || !autoGenerateSku || !divisionId) return
        let cancelled = false
        void suggestProductSku(divisionId)
            .then((sku) => {
                if (!cancelled) setValue('sku', sku)
            })
            .catch(() => {})
        return () => {
            cancelled = true
        }
    }, [isOpen, editing, autoGenerateSku, divisionId, setValue])

    useEffect(() => {
        if (!isOpen || mode !== 'edit' || !product?.id) {
            setEditMaterialIds([])
            setEditCompanyId(null)
            return
        }
        let cancelled = false
        void productMaterialAssignmentService
            .listForProduct(product.id)
            .then((rows) => {
                if (cancelled) return
                const active = rows.filter((r) => r.status === 'ACTIVE')
                const ids = active.map((r) => r.materialId)
                setEditMaterialIds(ids)
                setEditCompanyId(active[0]?.companyId ?? null)
                if (ids.length) {
                    setValue('materialIds', ids)
                    setValue('companyId', active[0]?.companyId ?? '')
                    const mode = productAttribute<
                        'single' | 'multiple' | undefined
                    >(
                        product,
                        'materialLinkMode',
                        ids.length > 1 ? 'multiple' : 'single',
                    )
                    setValue(
                        'materialLinkMode',
                        mode === 'multiple' ? 'multiple' : 'single',
                    )
                }
            })
            .catch(() => {
                if (!cancelled) {
                    setEditMaterialIds([])
                    setEditCompanyId(null)
                }
            })
        return () => {
            cancelled = true
        }
    }, [isOpen, mode, product, setValue])

    const applyMaterialMeasurements = (
        materials: MaterialCatalogReference[],
    ) => {
        const primary = materials[0]
        setMmCategory(primary?.general.materialCategory ?? null)
        setValuationCurrency(primary?.valuation.currencyCode ?? null)
        const materialBrand = primary?.general.brand?.trim() ?? ''
        if (materialBrand && !getValues('brand').trim()) {
            setValue('brand', materialBrand, { shouldDirty: true })
        }
        const ready =
            materials.length === 0
                ? true
                : materials.every((row) => row.tax?.readyForSale)
        setTaxReady(ready)
        // Create: incomplete tax is a warning, not a silent blocker. Pre-ack so
        // catalog listing works before MM tax is configured (stock may be zero).
        if (!editing) {
            setAllowIncompleteTaxSetup(!ready)
        }
        if (!primary || measuredMaterialRef.current === primary.materialId)
            return
        // Editing: the first load only fills blanks so saved shop specs survive.
        const keepSaved = editing && measuredMaterialRef.current === null
        measuredMaterialRef.current = primary.materialId
        const fromMm = measurementsFromMaterial(primary)
        const current = getValues('measurements')
        setValue(
            'measurements',
            keepSaved
                ? {
                      unit: current.unit || fromMm.unit,
                      weight: current.weight || fromMm.weight,
                      dimensions: current.dimensions || fromMm.dimensions,
                      volume: current.volume || fromMm.volume,
                  }
                : fromMm,
            { shouldDirty: true },
        )
    }

    /**
     * Create wizard: the Material step uses `materialId` (not `materialIds`),
     * so edit-mode `ProductCatalogMaterialSection` never runs. Fetch the same
     * MM catalog reference here and apply UOM / specs into measurements.unit.
     */
    useEffect(() => {
        if (!isOpen || editing) return
        if (!companyId || !materialIdWatch.trim()) {
            if (measuredMaterialRef.current !== null) {
                measuredMaterialRef.current = null
                setMmCategory(null)
                setValuationCurrency(null)
                setTaxReady(true)
                setAllowIncompleteTaxSetup(false)
                setValue('measurements', EMPTY_MEASUREMENTS, {
                    shouldDirty: true,
                })
            }
            return
        }
        if (measuredMaterialRef.current === materialIdWatch) return
        let cancelled = false
        void fetchMaterialCatalogReference(
            materialIdWatch,
            companyId,
            divisionId || undefined,
        )
            .then((ref) => {
                if (cancelled) return
                applyMaterialMeasurements([ref])
            })
            .catch(() => {
                if (cancelled) return
                // Keep the form usable; UOM can still be typed manually.
            })
        return () => {
            cancelled = true
        }
        // applyMaterialMeasurements closes over editing/setValue/getValues;
        // re-run only when the create material selection changes.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isOpen, editing, companyId, materialIdWatch, divisionId])

    const onValid = async (values: FormShape) => {
        const optionIssues = values.productConfig === 'VARIABLE'
            ? validateOptionsVariants(optionsDraft)
            : []
        /**
         * A product with variants must actually define them — every product
         * ends up with at least one variant (SIMPLE = one hidden default).
         */
        if (
            values.productConfig === 'VARIABLE' &&
            (!optionsDraft ||
                optionsDraft.options.length === 0 ||
                optionsDraft.variants.length === 0)
        ) {
            optionIssues.push(
                'A product with variants needs at least one option group and one variant combination',
            )
        }
        if (optionIssues.length > 0) {
            setOptionsAttempted(true)
            if (createWizard) {
                // Jump back to the Options & Variants step so the issue is
                // visible and fixable.
                const optionsStep =
                    values.productConfig === 'VARIABLE'
                        ? OPTIONS_VARIANTS_STEP_INDEX
                        : CREATE_WIZARD_STEPS.length - 1
                setWizardStep(optionsStep)
            }
            window.setTimeout(() => {
                optionsSectionRef.current?.scrollIntoView({
                    behavior: 'smooth',
                    block: 'center',
                })
            }, 60)
            return
        }
        setOptionsAttempted(false)

        /**
         * Incomplete MM tax must not silently fail create. Stock can be zero —
         * catalog listing is allowed. Create prefers /sd/products/family which
         * does not require tax; the legacy createProduct path still needs the
         * incomplete-setup flag. Warn on the Material step; only hard-block
         * when the operator explicitly refuses the incomplete-setup option.
         */
        const incompleteTaxNeedsAck =
            !editing &&
            values.productType === 'STOCK_ITEM' &&
            values.productConfig !== 'VARIABLE' &&
            !taxReady
        if (incompleteTaxNeedsAck && !allowIncompleteTaxSetup) {
            setError('materialId', {
                message:
                    'This material has no sale-ready tax configuration. Configure Tax Information in Material Master, or enable “Create product with incomplete tax setup” below.',
            })
            if (createWizard) setWizardStep(1)
            return
        }

        const {
            autoGenerateSku: autoSku,
            imageGallery,
            videoUrls,
            addOn,
            materialIds,
            materialLinkMode,
            companyId,
            materialId,
            measurements,
            ...rest
        } = values
        // Duplicate-SKU guard: the backend enforces `divisionId_sku` uniqueness,
        // surface it here as a field error before the multipart save.
        if (!editing && !autoSku) {
            const typedSku = values.sku.trim().toUpperCase()
            if (typedSku) {
                try {
                    const existing = await listProducts({
                        divisionId: values.divisionId,
                        sku: typedSku,
                    })
                    if (
                        existing.some(
                            (product) => product.sku.toUpperCase() === typedSku,
                        )
                    ) {
                        setError('sku', {
                            message: `SKU ${typedSku} already exists — product SKUs must be unique in this division`,
                        })
                        if (createWizard) setWizardStep(0)
                        return
                    }
                } catch {
                    // Lookup failure: fall back to the server-side unique check.
                }
            }
        }
        const attributes: Record<string, unknown> = {
            ...(editing ? (product?.attributes ?? {}) : {}),
        }
        // `imageGallery` (saved as attributes.gallery) is the full ordered photo list.
        delete attributes.images
        if (Object.values(measurements).some((v) => v.trim() !== '')) {
            attributes.measurements = measurements
        } else {
            delete attributes.measurements
        }
        if (videoUrls.length) attributes.videos = videoUrls
        else delete attributes.videos
        if (values.divisionId === LPG_DIVISION_ID && addOn) {
            attributes.addOn = true
        } else {
            delete attributes.addOn
        }
        const payload: ProductInput = {
            ...rest,
            sku: autoSku ? '' : values.sku.toUpperCase(),
            badge: values.badge || null,
            brand: values.brand.trim() || null,
            productType: values.productType,
            productConfig: values.productConfig,
            autoGenerateSku: !editing && autoSku,
            imageGallery,
            attributes,
            ...(mmCategory ? { category: mmCategory } : {}),
            catalogExpiryDate: values.catalogExpiryDate?.trim() || null,
        }
        if (optionsDraft) {
            payload.optionsVariants = optionsDraft
        }
        if (!editing) {
            payload.materialIds = materialIds
            payload.materialLinkMode = materialLinkMode
            payload.companyId = companyId
            payload.materialId = materialId
            // Family create ignores this; legacy createProduct requires it when tax is incomplete.
            payload.allowIncompleteTaxSetup = taxReady
                ? undefined
                : true
        }
        try {
            await onSubmit(payload)
        } catch (err) {
            const message =
                err instanceof Error
                    ? err.message
                    : 'Unable to create the product'
            setError('materialId', { message })
            if (createWizard) setWizardStep(1)
            return
        }
        clearProductFormDraft()
        setDraftRestored(false)
    }

    /** Discard the auto-saved draft and start from a blank product. */
    const discardDraft = () => {
        clearProductFormDraft()
        reset(toFormValues(null, defaultDivisionId))
        setWizardStep(0)
        setOptionsDraft(null)
        setDraftRestored(false)
        setOptionsAttempted(false)
    }

    /** Field + business checks for one wizard step (shared by Next and step clicks). */
    const validateWizardStep = async (step: number): Promise<boolean> => {
        const fields = CREATE_STEP_FIELDS[step] ?? []
        if (fields.length) {
            const ok = await trigger(fields as (keyof FormShape)[])
            if (!ok) return false
        }

        const values = getValues()
        if (step === 1) {
            if (!values.companyId?.trim()) {
                setError('companyId', { message: 'Select a company' })
                return false
            }
            // A SIMPLE product links exactly one existing material (its hidden
            // default variant). A VARIABLE product links one material per
            // variant in the Options & Variants step — nothing is required here.
            if (
                values.productConfig === 'SIMPLE' &&
                !values.materialId?.trim()
            ) {
                setError('materialId', {
                    message:
                        'Select the existing MM material this product sells',
                })
                return false
            }
        }
        if (step === 2) {
            if (
                values.price != null &&
                values.originalPrice != null &&
                values.originalPrice <= values.price
            ) {
                setError('originalPrice', {
                    message: 'Must be higher than the selling price',
                })
                return false
            }
        }
        return true
    }

    const goWizardNext = async () => {
        if (!(await validateWizardStep(wizardStep))) return
        setWizardStep((s) => Math.min(s + 1, CREATE_WIZARD_STEPS.length - 1))
    }

    /** Clickable steps: jump back freely; forward only through valid steps. */
    const goWizardTo = async (target: number) => {
        if (target <= wizardStep) {
            setWizardStep(target)
            return
        }
        for (let step = wizardStep; step < target; step++) {
            if (!(await validateWizardStep(step))) {
                setWizardStep(step)
                return
            }
        }
        setWizardStep(target)
    }

    const wizardStepHint = createWizard
        ? [
              'Choose storefront and product identity.',
              'Link the existing Material Master item this product sells.',
              'Set prices, badge, and storefront media.',
              'Description, specs, display order, and visibility.',
              'Define the option combinations the customer can pick.',
              'Review everything, then create the product and its links.',
          ][wizardStep]
        : null

    const showStep = (step: number) => editing || wizardStep === step

    /** Live price / SKU for the variant generator defaults. */
    const watchedPrice = useWatch({ control, name: 'price' }) ?? 0
    const watchedSku = useWatch({ control, name: 'sku' }) ?? ''
    const watchedOriginalPrice = useWatch({ control, name: 'originalPrice' })
    const watchedName = useWatch({ control, name: 'name' }) ?? ''
    /** The Review step is always the last wizard step. */
    const reviewStepIndex = CREATE_WIZARD_STEPS.length - 1

    return (
        <FormDialog
            isOpen={isOpen}
            onClose={onClose}
            width={1080}
            title={editing ? 'Edit Product' : 'Add New Product'}
            description={
                editing && product
                    ? `${product.sku} · ${product.name}`
                    : createWizard
                      ? (wizardStepHint ??
                        'Stock products must be linked to an MM material.')
                      : 'Stock products must be linked to an MM material so orders can reserve and fulfill inventory.'
            }
            icon={<HiOutlineCube />}
            headerExtra={
                createWizard ? (
                    <>
                        <div className="mt-3 hidden lg:block">
                            <Steps
                                current={wizardStep}
                                onChange={(index) => void goWizardTo(index)}
                            >
                                {CREATE_WIZARD_STEPS.map((title) => (
                                    <Steps.Item
                                        key={title}
                                        title={
                                            <span className="text-xs font-semibold">
                                                {title}
                                            </span>
                                        }
                                    />
                                ))}
                            </Steps>
                        </div>
                        <p className="mt-2 text-xs font-medium text-gray-500 lg:hidden">
                            Step {wizardStep + 1} of{' '}
                            {CREATE_WIZARD_STEPS.length} ·{' '}
                            <span className="text-gray-900">
                                {CREATE_WIZARD_STEPS[wizardStep]}
                            </span>
                        </p>
                    </>
                ) : undefined
            }
            footerClassName={createWizard ? '!justify-between' : undefined}
            footer={
                createWizard ? (
                    <>
                        <div>
                            {wizardStep > 0 ? (
                                <Button
                                    type="button"
                                    size="sm"
                                    icon={<HiOutlineArrowLeft />}
                                    disabled={saving}
                                    onClick={() =>
                                        setWizardStep((s) => Math.max(0, s - 1))
                                    }
                                >
                                    Back
                                </Button>
                            ) : null}
                        </div>
                        <div className="flex items-center gap-2">
                            <Button
                                type="button"
                                size="sm"
                                disabled={saving}
                                onClick={onClose}
                            >
                                Cancel
                            </Button>
                            {wizardStep < CREATE_WIZARD_STEPS.length - 1 ? (
                                <Button
                                    type="button"
                                    size="sm"
                                    variant="solid"
                                    disabled={uploading}
                                    onClick={() => void goWizardNext()}
                                >
                                    Next{' '}
                                    <HiOutlineArrowRight className="ml-1 inline" />
                                </Button>
                            ) : (
                                <Button
                                    size="sm"
                                    variant="solid"
                                    type="submit"
                                    form={FORM_ID}
                                    loading={saving}
                                    disabled={uploading}
                                >
                                    {wizardStep === reviewStepIndex
                                        ? 'Create Product and Materials'
                                        : 'Add product'}
                                </Button>
                            )}
                        </div>
                    </>
                ) : (
                    <div className="flex items-center gap-2">
                        <Button
                            type="button"
                            size="sm"
                            disabled={saving}
                            onClick={onClose}
                        >
                            Cancel
                        </Button>
                        <Button
                            size="sm"
                            variant="solid"
                            type="submit"
                            form={FORM_ID}
                            loading={saving}
                            disabled={uploading}
                        >
                            Save changes
                        </Button>
                    </div>
                )
            }
        >
            <Form id={FORM_ID} onSubmit={handleSubmit(onValid)}>
                {draftRestored ? (
                    <div className="mb-4 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
                        <span className="font-semibold">
                            Unsaved draft restored.
                        </span>
                        <span>Your in-progress product was auto-saved.</span>
                        <button
                            type="button"
                            className="font-medium underline"
                            onClick={discardDraft}
                        >
                            Discard draft
                        </button>
                    </div>
                ) : null}
                <div className="grid grid-cols-1 gap-x-4 md:grid-cols-2">
                    {showStep(0) ? (
                    <>
                    <Controller
                        name="divisionId"
                        control={control}
                        render={({ field }) => (
                            <input type="hidden" {...field} />
                        )}
                    />
                    {!editing ? (
                        <FormItem label="SKU source">
                            <Controller
                                name="autoGenerateSku"
                                control={control}
                                render={({ field }) => (
                                    <div className="flex h-12 items-center gap-3">
                                        <Switcher
                                            checked={field.value}
                                            onChange={(checked) => {
                                                field.onChange(checked)
                                                if (checked && divisionId) {
                                                    void suggestProductSku(
                                                        divisionId,
                                                    ).then((sku) =>
                                                        setValue('sku', sku),
                                                    )
                                                }
                                            }}
                                        />
                                        <span className="text-sm">
                                            {field.value
                                                ? 'Auto-generate SKU'
                                                : 'Manual SKU'}
                                        </span>
                                    </div>
                                )}
                            />
                        </FormItem>
                    ) : null}
                    <FormItem
                        label="SKU"
                        asterisk={!autoGenerateSku && !editing}
                        invalid={Boolean(errors.sku)}
                        errorMessage={errors.sku?.message}
                        extra={
                            editing ? (
                                <span className="text-xs text-gray-500">
                                    Fixed after creation
                                </span>
                            ) : autoGenerateSku ? (
                                <span className="text-xs text-gray-500">
                                    Assigned when you save (preview below)
                                </span>
                            ) : null
                        }
                    >
                        <Controller
                            name="sku"
                            control={control}
                            render={({ field }) => (
                                <Input
                                    placeholder="e.g. VIT-D3-90"
                                    disabled={editing || autoGenerateSku}
                                    {...field}
                                    onChange={(e) =>
                                        field.onChange(
                                            e.target.value.toUpperCase(),
                                        )
                                    }
                                />
                            )}
                        />
                    </FormItem>
                    <FormItem
                        label="Product name"
                        asterisk
                        className="md:col-span-2"
                        invalid={Boolean(errors.name)}
                        errorMessage={errors.name?.message}
                    >
                        <Controller
                            name="name"
                            control={control}
                            render={({ field }) => (
                                <Input
                                    placeholder="e.g. Vitamin D3 2000 IU"
                                    {...field}
                                />
                            )}
                        />
                    </FormItem>
                    <FormItem
                        label="Brand"
                        className="md:col-span-2"
                        invalid={Boolean(errors.brand)}
                        errorMessage={errors.brand?.message}
                    >
                        <Controller
                            name="brand"
                            control={control}
                            render={({ field }) => (
                                <Input
                                    placeholder="e.g. Kirkland"
                                    {...field}
                                />
                            )}
                        />
                    </FormItem>
                    {!editing ? (
                        <FormItem
                            label="Product configuration"
                            className="md:col-span-2"
                        >
                            <Controller
                                name="productConfig"
                                control={control}
                                render={({ field }) => (
                                    <div className="flex flex-col gap-2">
                                        <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-gray-200 p-3 transition hover:border-primary dark:border-gray-600">
                                            <input
                                                type="radio"
                                                className="mt-0.5"
                                                checked={field.value === 'SIMPLE'}
                                                onChange={() => field.onChange('SIMPLE')}
                                            />
                                            <div>
                                                <p className="text-sm font-medium text-gray-900 dark:text-gray-100">
                                                    Product without customer-selectable options
                                                </p>
                                                <p className="text-xs text-gray-500">
                                                    One item, one material, one stock level (e.g. Vitamin D3, Single-variant LPG tank)
                                                </p>
                                            </div>
                                        </label>
                                        <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-gray-200 p-3 transition hover:border-primary dark:border-gray-600">
                                            <input
                                                type="radio"
                                                className="mt-0.5"
                                                checked={field.value === 'VARIABLE'}
                                                onChange={() => field.onChange('VARIABLE')}
                                            />
                                            <div>
                                                <p className="text-sm font-medium text-gray-900 dark:text-gray-100">
                                                    Product with customer-selectable options
                                                </p>
                                                <p className="text-xs text-gray-500">
                                                    Size, Color, Flavor, Volume, Pack Quantity, etc. — each combination gets its own material and stock
                                                </p>
                                            </div>
                                        </label>
                                    </div>
                                )}
                            />
                        </FormItem>
                    ) : null}
                    </>
                    ) : null}
                    {showStep(1) ? (
                    <>
                    {editing ? (
                        productType !== 'STOCK_ITEM' ? (
                            <div className="md:col-span-2 rounded-lg border border-gray-200 p-4 text-sm text-gray-600 dark:border-gray-700">
                                <p className="font-semibold text-gray-900">
                                    No inventory link
                                </p>
                                <p className="mt-1 text-xs text-gray-500">
                                    This is a{' '}
                                    {productType === 'SERVICE'
                                        ? 'service'
                                        : 'non-stock'}{' '}
                                    product, so it has no Material Master
                                    link and orders never reserve or fulfill
                                    stock for it.
                                </p>
                            </div>
                        ) : productConfig === 'VARIABLE' ? (
                            <div className="md:col-span-2 rounded-lg border border-gray-200 p-4 text-sm text-gray-600 dark:border-gray-700">
                                <p className="font-semibold text-gray-900">
                                    Variants own their material
                                </p>
                                <p className="mt-1 text-xs text-gray-500">
                                    Each variant of this product has its own
                                    Material Master with independent stock.
                                    Change a variant&apos;s material link in the
                                    Options &amp; Variants step.
                                </p>
                            </div>
                        ) : (
                            <>
                                {(errors.materialIds ||
                                    errors.companyId) && (
                                    <p className="md:col-span-2 text-sm text-red-600">
                                        {errors.materialIds?.message ??
                                            errors.companyId?.message}
                                    </p>
                                )}
                                <ProductCatalogMaterialSection
                                    control={control}
                                    editing={editing}
                                    divisionId={divisionId}
                                    productDivisionId={product?.divisionId}
                                    initialMaterialIds={editMaterialIds}
                                    initialCompanyId={editCompanyId}
                                    mmStockRefreshKey={mmStockRefreshKey}
                                    onMaterialsLoaded={applyMaterialMeasurements}
                                />
                                {!editing && !taxReady ? (
                                    <div className="md:col-span-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
                                        <p className="font-semibold">
                                            Tax Classification Not Configured
                                        </p>
                                        <p className="mt-1">
                                            This material cannot be sold until
                                            MM Material Master has a complete,
                                            active tax configuration. Configure
                                            it in Material Master, or use the
                                            explicit incomplete-setup workflow.
                                        </p>
                                        <label className="mt-2 flex items-center gap-2 font-medium">
                                            <input
                                                type="checkbox"
                                                checked={
                                                    allowIncompleteTaxSetup
                                                }
                                                onChange={(e) =>
                                                    setAllowIncompleteTaxSetup(
                                                        e.target.checked,
                                                    )
                                                }
                                            />
                                            Create product with incomplete tax
                                            setup
                                        </label>
                                    </div>
                                ) : null}
                            </>
                        )
                    ) : (
                        <>
                            {(errors.materialId || errors.companyId) && (
                                <p className="md:col-span-2 text-sm text-red-600">
                                    {errors.materialId?.message ??
                                        errors.companyId?.message}
                                </p>
                            )}
                            <ProductMaterialSection
                                control={control}
                                disabled={saving || uploading}
                                productConfig={productConfig}
                            />
                            {!taxReady ? (
                                <div className="md:col-span-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
                                    <p className="font-semibold">
                                        Tax Classification Not Configured
                                    </p>
                                    <p className="mt-1">
                                        Zero stock does not block catalog
                                        listing. This material has no
                                        sale-ready tax setup in Material Master
                                        yet — you can still create the product
                                        and configure tax later.
                                    </p>
                                    <label className="mt-2 flex items-center gap-2 font-medium">
                                        <input
                                            type="checkbox"
                                            checked={allowIncompleteTaxSetup}
                                            onChange={(e) =>
                                                setAllowIncompleteTaxSetup(
                                                    e.target.checked,
                                                )
                                            }
                                        />
                                        Create product with incomplete tax
                                        setup
                                    </label>
                                </div>
                            ) : null}
                        </>
                    )}
                    {divisionId === LPG_DIVISION_ID ? (
                        <FormItem label="LPG add-on">
                            <Controller
                                name="addOn"
                                control={control}
                                render={({ field }) => (
                                    <div className="flex h-12 items-center gap-3">
                                        <Switcher
                                            checked={field.value}
                                            onChange={(checked) =>
                                                field.onChange(checked)
                                            }
                                        />
                                        <span className="text-sm">
                                            {field.value
                                                ? 'Add-on — needs a refill or set in the same order'
                                                : 'Can be ordered on its own'}
                                        </span>
                                    </div>
                                )}
                            />
                        </FormItem>
                    ) : null}
                    </>
                    ) : null}
                    {showStep(2) ? (
                    <>
                    <FormItem
                        label="Badge"
                        invalid={Boolean(errors.badge)}
                        errorMessage={errors.badge?.message}
                    >
                        <Controller
                            name="badge"
                            control={control}
                            render={({ field }) => (
                                <>
                                    <Input
                                        placeholder="e.g. Best Seller (optional)"
                                        {...field}
                                    />
                                    <div className="mt-2 flex flex-wrap gap-1.5">
                                        {BADGE_PRESETS.map((preset) => {
                                            const active =
                                                field.value === preset
                                            return (
                                                <button
                                                    key={preset}
                                                    type="button"
                                                    aria-pressed={active}
                                                    onClick={() =>
                                                        field.onChange(
                                                            active
                                                                ? ''
                                                                : preset,
                                                        )
                                                    }
                                                    className={
                                                        active
                                                            ? 'rounded-full border border-primary bg-primary px-2.5 py-0.5 text-xs font-semibold text-white'
                                                            : 'rounded-full border border-gray-200 px-2.5 py-0.5 text-xs text-gray-600 hover:border-primary hover:text-primary dark:border-gray-600 dark:text-gray-300'
                                                    }
                                                >
                                                    {preset}
                                                </button>
                                            )
                                        })}
                                    </div>
                                    <p className="mt-1 text-xs text-gray-500">
                                        Shown as a red label on the product
                                        photo in the shop.
                                    </p>
                                </>
                            )}
                        />
                    </FormItem>
                    <FormItem
                        label={
                            valuationCurrency
                                ? `Selling price (${valuationCurrency})`
                                : 'Selling price'
                        }
                        asterisk
                        invalid={Boolean(errors.price)}
                        errorMessage={errors.price?.message}
                    >
                        <Controller
                            name="price"
                            control={control}
                            render={({ field }) => (
                                <NumericInput
                                    placeholder="0.00"
                                    thousandSeparator=","
                                    decimalScale={2}
                                    fixedDecimalScale
                                    allowNegative={false}
                                    value={field.value}
                                    onValueChange={(v) =>
                                        field.onChange(v.floatValue)
                                    }
                                />
                            )}
                        />
                        {editing && product?.id && companyId ? (
                            <ProductDiscountPreview
                                companyId={companyId}
                                productId={product.id}
                                listUnitPrice={Number(watchedPrice) || 0}
                            />
                        ) : null}
                    </FormItem>
                    <FormItem
                        label={
                            valuationCurrency
                                ? `Original price (${valuationCurrency})`
                                : 'Original price'
                        }
                        extra={
                            valuationCurrency ? (
                                <span className="text-xs text-gray-500">
                                    Optional — matches MM valuation currency on
                                    the linked material
                                </span>
                            ) : (
                                <span className="text-xs text-gray-500">
                                    Optional — link an MM material to use its
                                    valuation currency (e.g. PHP)
                                </span>
                            )
                        }
                        invalid={Boolean(errors.originalPrice)}
                        errorMessage={errors.originalPrice?.message}
                    >
                        <Controller
                            name="originalPrice"
                            control={control}
                            render={({ field }) => (
                                <NumericInput
                                    placeholder="MSRP, shown struck through"
                                    thousandSeparator=","
                                    decimalScale={2}
                                    fixedDecimalScale
                                    allowNegative={false}
                                    value={field.value ?? ''}
                                    onValueChange={(v) =>
                                        field.onChange(v.floatValue)
                                    }
                                />
                            )}
                        />
                    </FormItem>
                    <FormItem
                        label="Product photos & videos"
                        className="md:col-span-2"
                        invalid={Boolean(errors.imageUrl)}
                        errorMessage={errors.imageUrl?.message}
                    >
                        <Controller
                            name="imageUrl"
                            control={control}
                            render={({ field: coverField }) => (
                                <Controller
                                    name="imageGallery"
                                    control={control}
                                    render={({ field: galleryField }) => (
                                        <Controller
                                            name="videoUrls"
                                            control={control}
                                            render={({ field: videoField }) => (
                                                <ProductCatalogImageGallery
                                                    coverUrl={coverField.value}
                                                    galleryUrls={
                                                        galleryField.value
                                                    }
                                                    videoUrls={videoField.value}
                                                    onCoverChange={
                                                        coverField.onChange
                                                    }
                                                    onGalleryChange={
                                                        galleryField.onChange
                                                    }
                                                    onVideosChange={
                                                        videoField.onChange
                                                    }
                                                    onUploadingChange={
                                                        setUploading
                                                    }
                                                    disabled={saving || !isOpen}
                                                />
                                            )}
                                        />
                                    )}
                                />
                            )}
                        />
                    </FormItem>
                    </>
                    ) : null}
                    {showStep(3) ? (
                    <>
                    <FormItem
                        label="Description"
                        className="md:col-span-2"
                        invalid={Boolean(errors.description)}
                        errorMessage={errors.description?.message}
                    >
                        <Controller
                            name="description"
                            control={control}
                            render={({ field }) => (
                                <Input
                                    textArea
                                    rows={3}
                                    placeholder="Short description shown on the product card"
                                    {...field}
                                />
                            )}
                        />
                    </FormItem>
                    <div className="md:col-span-2 mb-2">
                        <p className="text-sm font-semibold text-gray-800 dark:text-gray-100">
                            Specifications (shown in shop)
                        </p>
                        <p className="text-xs text-gray-500">
                            Auto-filled from the linked MM material — edit if
                            needed. Blank fields are hidden in the shop.
                        </p>
                    </div>
                    {MEASUREMENT_FIELDS.map(({ key, label, placeholder }) => (
                        <FormItem
                            key={key}
                            label={label}
                            invalid={Boolean(errors.measurements?.[key])}
                            errorMessage={errors.measurements?.[key]?.message}
                        >
                            <Controller
                                name={`measurements.${key}`}
                                control={control}
                                render={({ field }) => (
                                    <Input
                                        placeholder={placeholder}
                                        {...field}
                                    />
                                )}
                            />
                        </FormItem>
                    ))}
                    <FormItem
                        label="Display order"
                        invalid={Boolean(errors.sortOrder)}
                        errorMessage={errors.sortOrder?.message}
                    >
                        <Controller
                            name="sortOrder"
                            control={control}
                            render={({ field }) => (
                                <NumericInput
                                    placeholder="0"
                                    decimalScale={0}
                                    allowNegative={false}
                                    value={field.value}
                                    onValueChange={(v) =>
                                        field.onChange(v.floatValue ?? 0)
                                    }
                                />
                            )}
                        />
                        <p className="mt-1 text-xs text-gray-500">
                            Lower numbers show first.
                        </p>
                    </FormItem>
                    <FormItem label="Visible on storefront">
                        <Controller
                            name="isActive"
                            control={control}
                            render={({ field }) => (
                                <div className="flex h-12 items-center gap-3">
                                    <Switcher
                                        checked={field.value}
                                        onChange={(checked) =>
                                            field.onChange(checked)
                                        }
                                    />
                                    <span className="text-sm">
                                        {field.value ? 'Active' : 'Hidden'}
                                    </span>
                                </div>
                            )}
                        />
                    </FormItem>
                    </>
                    ) : null}
                </div>
                {editing && product?.attributes ? (
                    <p className="text-xs text-gray-500">
                        Detailed storefront content (features, specs, reviews)
                        is kept as-is.
                    </p>
                ) : null}
                {(productConfig === 'VARIABLE' && showStep(4)) || (editing && productConfig === 'VARIABLE') ? (
                    <div className="mt-6" ref={optionsSectionRef}>
                        <p className="mb-3 text-sm font-semibold text-gray-900">
                            Options & Variants
                        </p>
                        <ProductOptionsPanel
                            initial={optionsInitial}
                            value={optionsDraft}
                            onChange={setOptionsDraft}
                            errors={optionsIssues}
                            companyId={companyId || null}
                            parentPrice={watchedPrice || product?.price || 0}
                            parentCompareAt={
                                watchedOriginalPrice ??
                                product?.originalPrice ??
                                null
                            }
                            defaultSku={
                                watchedSku || product?.sku || ''
                            }
                            disabled={saving || uploading}
                        />
                        <p className="mt-2 text-xs text-gray-400">
                            A product with options requires the customer to pick
                            a variant (with its own SKU, price and MM stock
                            link) before checkout.
                        </p>
                    </div>
                ) : null}
                {createWizard && showStep(reviewStepIndex) ? (
                    <div className="mt-6">
                        <ProductReviewSection
                            control={control}
                            optionsDraft={optionsDraft}
                            productName={watchedName}
                            productSku={watchedSku}
                            productConfig={productConfig}
                        />
                    </div>
                ) : null}
            </Form>
        </FormDialog>
    )
}

export default ProductFormDialog
