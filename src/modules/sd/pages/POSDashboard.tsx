'use client'

import dynamic from 'next/dynamic'
import {
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
    type KeyboardEvent,
} from 'react'
import { createPortal } from 'react-dom'
import { useRouter } from 'next/navigation'
import {
    HiOutlineCamera,
    HiOutlineClock,
    HiOutlineExclamation,
    HiOutlineLogout,
    HiOutlineMinus,
    HiOutlineOfficeBuilding,
    HiOutlinePlus,
    HiOutlinePrinter,
    HiOutlineClipboardList,
    HiOutlineCog,
    HiOutlineQrcode,
    HiOutlineSearch,
    HiOutlineShoppingCart,
    HiOutlineSwitchHorizontal,
    HiOutlineTrash,
} from 'react-icons/hi'
import AdaptiveCard from '@/components/shared/AdaptiveCard'
import { type ColumnDef } from '@/components/shared/DataTable'
import SdDataTable from '../components/SdDataTable'
import ConfirmDialog from '@/components/shared/ConfirmDialog'
import Loading from '@/components/shared/Loading'
import NumericInput from '@/components/shared/NumericInput'
import Input from '@/components/ui/Input'
import Button from '@/components/ui/Button'
import Dialog from '@/components/ui/Dialog'
import Notification from '@/components/ui/Notification'
import toast from '@/components/ui/toast'
import { toRetailProduct } from '@/services/storefront/retailService'
import {
    RETAIL_DIVISION_ID,
    type RetailProduct,
} from '@/types/storefront/retail'
import { useDivisionProducts } from '../hooks/useDivisionProducts'
import { usePOSCatalogSearch } from '../hooks/usePOSCatalogSearch'
import { usePOSLiveStock } from '../hooks/usePOSLiveStock'
import { useSalesBranches } from '../hooks/useSalesBranches'
import { useBarcodeWedge } from '../hooks/useBarcodeWedge'
import {
    usePOSCartStore,
    posLineKey,
    type POSCartItem,
    type POSCartSnapshot,
    type POSVariant,
} from '../store/usePOSCartStore'
import {
    productOptionVariantsService,
    type ProductVariantDefinition,
} from '../services/productOptionVariantsService'
import { fetchStorefrontAvailabilityBatch } from '../services/productCatalogService'
import { lookupProductBarcode } from '../services/productBarcodeService'
import { getCustomers } from '../services/customerMasterService'
import {
    closePosSession,
    completePendingPosSale,
    completePosCheckout,
    correctPosTransactionDate,
    createPosCustomer,
    discardPosHold,
    getPosReceipt,
    listPosOrders,
    getCurrentPosSession,
    getPosSessionCollections,
    holdPosSale,
    listPosHolds,
    markPosSalaryDeductionPaid,
    newIdempotencyKey,
    pricePOSCart,
    quotePosCart,
    resumePosHold,
    setPosSessionBusinessDate,
    voidPosSale,
    verifyPendingPayment,
    type PosHold,
    type PosQuote,
    type PosReceipt,
    type PosSession,
    type PosSessionCollections,
} from '../services/posService'
import { PosHoldPayloadSchema } from '../types/pos.schema'
import POSReceiptSheet from '../components/POSReceiptSheet'
import POSCheckoutPanel, {
    type POSCustomerOption,
} from '../components/POSCheckoutPanel'
import POSTenderDialog, {
    type TenderResult,
} from '../components/POSTenderDialog'
import POSCustomerDialog, {
    type PosCustomerDetails,
} from '../components/POSCustomerDialog'
import POSCollectionDialog from '../components/POSCollectionDialog'
import PosTransactionAccountingDialog from '../components/PosTransactionAccountingDialog'
import POSTransactionsDialog, {
    POSTransactionsCountBadge,
    posReceiptKey,
} from '../components/POSTransactionsDialog'
import POSVoidDialog from '../components/POSVoidDialog'
import POSPaymentCorrectionDialog from '../components/POSPaymentCorrectionDialog'
import POSTransactionSettingsDialog from '../components/POSTransactionSettingsDialog'
import POSCorrectTransactionDateDialog from '../components/POSCorrectTransactionDateDialog'
import { PcProductThumbnail } from '../components/ProductCatalogTableCells'
import {
    POS_GATEWAY_PATH,
    useActivePOSBranch,
} from '../store/usePOSBranchStore'
import { printPosReceipt } from '../utils/printPosReceipt'
import useCurrentSession from '@/utils/hooks/useCurrentSession'
import useResourceAccess from '@/utils/hooks/useResourceAccess'
import usePermissions from '@/utils/hooks/usePermissions'

const CameraBarcodeScanner = dynamic(
    () => import('@/modules/mm/barcode-rfid/components/CameraBarcodeScanner'),
    { ssr: false },
)

/** Latest register transactions loaded into the history (and counted on its badge). */
const TRANSACTIONS_LIMIT = 50

const formatPrice = (value: number) =>
    new Intl.NumberFormat('en-PH', {
        style: 'currency',
        currency: 'PHP',
        minimumFractionDigits: 2,
    }).format(value)

const notify = (
    type: 'success' | 'danger' | 'info',
    title: string,
    message: string,
) =>
    toast.push(
        <Notification type={type} title={title} closable>
            {message}
        </Notification>,
        { placement: 'top-end' },
    )

const POSDashboard = () => {
    const router = useRouter()
    const { hydrated, branch } = useActivePOSBranch()
    const branchId = branch?.id ?? null
    const { canCreate, canUpdate, canDelete } = useResourceAccess('sd.pos')
    const { role } = usePermissions()
    const canCorrectPayment =
        canUpdate &&
        ['admin', 'super_admin'].includes((role ?? '').trim().toLowerCase())
    const { session } = useCurrentSession()
    const cashierUserId = session?.user?.id ?? null
    const { branches } = useSalesBranches()

    useEffect(() => {
        if (hydrated && !branchId) router.replace(POS_GATEWAY_PATH)
    }, [hydrated, branchId, router])

    const items = usePOSCartStore((s) => s.items)
    const subtotal = usePOSCartStore((s) => s.getCartTotal())
    const discountAmount = usePOSCartStore((s) => s.discountAmount)
    const customer = usePOSCartStore((s) => s.customer)
    const addItem = usePOSCartStore((s) => s.addItem)
    const updateQuantity = usePOSCartStore((s) => s.updateQuantity)
    const removeItem = usePOSCartStore((s) => s.removeItem)
    const clearCart = usePOSCartStore((s) => s.clearCart)
    const setDiscountAmount = usePOSCartStore((s) => s.setDiscountAmount)
    const setCustomer = usePOSCartStore((s) => s.setCustomer)
    const snapshotCart = usePOSCartStore((s) => s.snapshot)
    const restoreCart = usePOSCartStore((s) => s.restore)

    /** The branch of the terminal and its company (the POS scope). */
    const activeBranch = useMemo(
        () => branches.find((row) => row.id === branchId) ?? null,
        [branches, branchId],
    )
    const companyId = activeBranch?.companyId ?? null

    /** Company-scoped retail catalog — other companies' SKUs are not sellable here. */
    const catalog = useDivisionProducts(
        RETAIL_DIVISION_ID,
        toRetailProduct,
        companyId,
    )
    /** Parent with multiple variants → cashier picks the exact one. */
    const [variantPicker, setVariantPicker] = useState<{
        product: ReturnType<typeof toRetailProduct>
        variants: ProductVariantDefinition[]
    } | null>(null)

    const skuInputRef = useRef<HTMLInputElement>(null)
    /**
     * Idempotency key of the sale in flight. The key is kept for the same cart
     * so a retry after a lost answer returns the same sale instead of posting
     * it twice; a changed cart gets a new key.
     */
    const checkoutKeyRef = useRef<{ key: string; signature: string } | null>(
        null,
    )
    const [sku, setSku] = useState('')
    const [searchFocused, setSearchFocused] = useState(false)
    const [activeIndex, setActiveIndex] = useState(-1)
    const [checkingOut, setCheckingOut] = useState(false)
    const [confirmVoidOpen, setConfirmVoidOpen] = useState(false)
    const [receipt, setReceipt] = useState<PosReceipt | null>(null)
    /** Receipt # to auto-print once after checkout; reprints never re-post the sale. */
    const pendingAutoPrintKeyRef = useRef<string | null>(null)
    const [printingReceipt, setPrintingReceipt] = useState(false)
    const [receiptPrintCount, setReceiptPrintCount] = useState(0)
    const printIsolateRef = useRef<HTMLDivElement | null>(null)
    const [cameraOpen, setCameraOpen] = useState(false)
    const [addingSku, setAddingSku] = useState(false)

    /** Collection dialog for partially paid sales. */
    const [collectTarget, setCollectTarget] = useState<PosReceipt | null>(null)
    const [accountingTarget, setAccountingTarget] = useState<PosReceipt | null>(
        null,
    )

    /** Tender screen state. */
    const [tenderOpen, setTenderOpen] = useState(false)
    /** Bumped per sale so the tender screen starts empty every time. */
    const [tenderKey, setTenderKey] = useState(0)
    /** Server quote of the running cart: the amount the cashier must collect. */
    const [quote, setQuote] = useState<PosQuote | null>(null)
    const [quoting, setQuoting] = useState(false)
    /** Cashier shift state. */
    const [shift, setShift] = useState<PosSession | null>(null)
    const [collections, setCollections] =
        useState<PosSessionCollections | null>(null)
    const [terminalCode] = useState('POS-01')
    const [closeShiftOpen, setCloseShiftOpen] = useState(false)
    const [countedCash, setCountedCash] = useState('0')
    /** Held sales. */
    const [holdsOpen, setHoldsOpen] = useState(false)
    const [holds, setHolds] = useState<PosHold[]>([])
    const [holdsLoading, setHoldsLoading] = useState(false)
    /** Customer picker options (SD Customer Master). */
    const [customerOptions, setCustomerOptions] = useState<POSCustomerOption[]>(
        [],
    )
    const [customersLoading, setCustomersLoading] = useState(false)
    const [addingCustomer, setAddingCustomer] = useState(false)
    const [customerDialogOpen, setCustomerDialogOpen] = useState(false)
    /** Transaction history of the register. */
    const [transactionsOpen, setTransactionsOpen] = useState(false)
    const [transactionsLoading, setTransactionsLoading] = useState(false)
    const [receipts, setReceipts] = useState<PosReceipt[]>([])
    /** Rows added by the last sale / void, highlighted in the history. */
    const [newReceiptKeys, setNewReceiptKeys] = useState<ReadonlySet<string>>(
        () => new Set(),
    )
    const receiptsRef = useRef<PosReceipt[]>([])
    /** The sale that is voided (the void dialog). */
    const [voidTarget, setVoidTarget] = useState<PosReceipt | null>(null)
    const [voiding, setVoiding] = useState(false)
    const [paymentCorrectionTarget, setPaymentCorrectionTarget] =
        useState<PosReceipt | null>(null)
    const [paymentCorrectionSaving, setPaymentCorrectionSaving] = useState(false)
    /** Cashier business-date override for new sales in the open shift. */
    const [txSettingsOpen, setTxSettingsOpen] = useState(false)
    const [txSettingsSaving, setTxSettingsSaving] = useState(false)
    /** Supervisor correction of a posted receipt's commercial date. */
    const [correctDateTarget, setCorrectDateTarget] =
        useState<PosReceipt | null>(null)
    const [correctDateSaving, setCorrectDateSaving] = useState(false)
    /** Sale whose checkout stopped and is being finished. */
    const [completingId, setCompletingId] = useState<string | null>(null)
    const [markingPaidId, setMarkingPaidId] = useState<string | null>(null)
    /** Last scanned code, shown next to the scan field for feedback. */
    const [lastScan, setLastScan] = useState<{
        code: string
        at: number
    } | null>(null)

    /** Live search over the loaded catalog plus the central barcode registry. */
    const search = usePOSCatalogSearch(catalog.products, sku, companyId)
    const searchRows =
        search.products.length + (search.barcode !== null ? 1 : 0)
    const showSearch = searchFocused && sku.trim().length > 0 && catalog.ready

    const itemCount = useMemo(
        () => items.reduce((sum, row) => sum + row.quantity, 0),
        [items],
    )

    /** Live MM stock for every cart line; re-read whenever the cart changes. */
    const stockLines = useMemo(
        () =>
            items.map((item) => ({
                sku: item.product.sku,
                variantId: item.variant?.id ?? null,
            })),
        [items],
    )
    const { availabilityFor, refresh: refreshStock } = usePOSLiveStock(
        RETAIL_DIVISION_ID,
        stockLines,
    )

    /** Drop a prior company's cart when the terminal company changes. */
    const lastCompanyRef = useRef<string | null>(null)
    useEffect(() => {
        if (!companyId) return
        if (
            lastCompanyRef.current &&
            lastCompanyRef.current !== companyId &&
            items.length > 0
        ) {
            clearCart()
        }
        lastCompanyRef.current = companyId
    }, [companyId, clearCart, items.length])

    /** Reads the open shift of the register and the money it collected. */
    const loadShift = useCallback(async () => {
        if (!companyId) {
            setShift(null)
            setCollections(null)
            return
        }
        try {
            const current = await getCurrentPosSession(
                companyId,
                branchId,
                terminalCode.trim() || undefined,
            )
            setShift(current)
            setCollections(
                current ? await getPosSessionCollections(current.id) : null,
            )
        } catch {
            setShift(null)
            setCollections(null)
        } finally {
        }
    }, [companyId, branchId, terminalCode])

    useEffect(() => {
        void Promise.resolve().then(() => loadShift())
    }, [loadShift])

    /** Cash expected in the drawer: float + cash tenders − change given. */
    const expectedCash = shift
        ? Number(
              (
                  shift.openingCash +
                  (collections?.cashCollected ?? 0) -
                  (collections?.cashChange ?? 0)
              ).toFixed(2),
          )
        : 0

    const handleCloseShift = async () => {
        if (!shift) return
        try {
            const closed = await closePosSession(shift.id, {
                countedCash: Number(countedCash) || 0,
            })
            const variance = Number(closed.varianceCash ?? 0)
            setShift(null)
            setCollections(null)
            setCloseShiftOpen(false)
            notify(
                variance === 0 ? 'success' : 'danger',
                'Shift closed',
                variance === 0
                    ? 'The drawer balanced.'
                    : `Cash variance ${formatPrice(variance)}.`,
            )
        } catch (error) {
            notify(
                'danger',
                'Could not close the shift',
                error instanceof Error
                    ? error.message
                    : 'Unable to close the shift',
            )
        }
    }

    const handleSaveTransactionSettings = async (input: {
        businessDate: string | null
        reason: string
    }) => {
        if (!shift) return
        setTxSettingsSaving(true)
        try {
            const updated = await setPosSessionBusinessDate(shift.id, {
                businessDate: input.businessDate,
                reason: input.reason,
                setBy: cashierUserId,
            })
            setShift(updated)
            setTxSettingsOpen(false)
            notify(
                'success',
                'Transaction settings saved',
                updated.businessDate
                    ? `New sales will use ${updated.businessDate}.`
                    : 'New sales will use today.',
            )
        } catch (error) {
            notify(
                'danger',
                'Could not update settings',
                error instanceof Error
                    ? error.message
                    : 'Unable to update the POS business date',
            )
            throw error
        } finally {
            setTxSettingsSaving(false)
        }
    }

    const handleCorrectTransactionDate = async (input: {
        transactionDate: string
        reason: string
    }) => {
        if (!correctDateTarget || !cashierUserId) {
            throw new Error('Supervisor session is required.')
        }
        setCorrectDateSaving(true)
        try {
            const result = await correctPosTransactionDate(
                correctDateTarget.salesOrderId,
                {
                    transactionDate: input.transactionDate,
                    reason: input.reason,
                    supervisorUserId: cashierUserId,
                },
            )
            const skipped = result.linkedUpdates.filter(
                (row) => row.status === 'SKIPPED',
            ).length
            setCorrectDateTarget(null)
            await loadTransactions(true)
            notify(
                'success',
                'Transaction date corrected',
                skipped > 0
                    ? `Updated to ${input.transactionDate}. ${skipped} linked posting date(s) kept immutable.`
                    : `Updated to ${input.transactionDate}.`,
            )
        } catch (error) {
            notify(
                'danger',
                'Could not correct date',
                error instanceof Error
                    ? error.message
                    : 'Unable to correct the transaction date',
            )
            throw error
        } finally {
            setCorrectDateSaving(false)
        }
    }

    /** Parks the cart while another customer is served. */
    const handleHold = async () => {
        if (!companyId) {
            notify(
                'danger',
                'No company scope',
                'The branch of this terminal has no company; the sale cannot be held.',
            )
            return
        }
        try {
            await holdPosSale({
                companyId,
                branchId,
                posSessionId: shift?.id ?? null,
                customerName: customer?.name ?? null,
                payload: snapshotCart(),
                createdBy: cashierUserId,
            })
            clearCart()
            notify(
                'success',
                'Sale held',
                'The cart is parked. Resume it from the summary panel.',
            )
        } catch (error) {
            notify(
                'danger',
                'Could not hold the sale',
                error instanceof Error
                    ? error.message
                    : 'Unable to hold the sale',
            )
        }
    }

    const openHolds = async () => {
        if (!companyId) {
            notify(
                'danger',
                'No company scope',
                'The branch of this terminal has no company; held sales cannot be loaded.',
            )
            return
        }
        setHoldsOpen(true)
        setHoldsLoading(true)
        try {
            setHolds(
                await listPosHolds({ companyId, branchId, status: 'HELD' }),
            )
        } catch (error) {
            notify(
                'danger',
                'Could not load the held sales',
                error instanceof Error
                    ? error.message
                    : 'Unable to load the held sales',
            )
        } finally {
            setHoldsLoading(false)
        }
    }

    const handleResumeHold = async (hold: PosHold) => {
        if (items.length > 0) {
            notify(
                'danger',
                'Cart not empty',
                'Void or complete the current cart before resuming a held sale.',
            )
            return
        }
        try {
            // Parse first: a payload that cannot be read must not consume the
            // held sale on the server.
            const parsed = PosHoldPayloadSchema.parse(hold.payload)
            await resumePosHold(hold.id)
            restoreCart(parsed as unknown as POSCartSnapshot)
            setHoldsOpen(false)
            notify(
                'success',
                'Sale resumed',
                'The parked cart is back on the terminal.',
            )
        } catch (error) {
            notify(
                'danger',
                'Could not resume the sale',
                error instanceof Error
                    ? error.message
                    : 'Unable to resume the sale',
            )
        }
    }

    const handleDiscardHold = async (hold: PosHold) => {
        try {
            await discardPosHold(hold.id)
            setHolds((rows) => rows.filter((row) => row.id !== hold.id))
            notify(
                'info',
                'Held sale discarded',
                'The parked cart was dropped.',
            )
        } catch (error) {
            notify(
                'danger',
                'Could not discard the sale',
                error instanceof Error
                    ? error.message
                    : 'Unable to discard the held sale',
            )
        }
    }

    /** Customer Master options for the picker of the summary panel. */
    const loadCustomers = useCallback(
        async (term?: string) => {
            if (customersLoading) return
            setCustomersLoading(true)
            try {
                const rows = await getCustomers({
                    status: 'ACTIVE',
                    search: term?.trim() || undefined,
                })
                setCustomerOptions(
                    rows.map((row) => ({
                        value: row.id,
                        name: row.companyName,
                        label: `${row.companyName} (${row.customerNumber})`,
                        accountType: row.customerAccountType,
                    })),
                )
            } catch (error) {
                notify(
                    'danger',
                    'Could not load the customers',
                    error instanceof Error
                        ? error.message
                        : 'Unable to load the customers',
                )
            } finally {
                setCustomersLoading(false)
            }
        },
        [customersLoading],
    )

    /** Adds a customer with details (the customer form of the register). */
    const handleSaveCustomer = async (
        details: PosCustomerDetails,
    ): Promise<void> => {
        setAddingCustomer(true)
        try {
            const created = await createPosCustomer({
                name: details.name,
                contactName: details.contactName,
                email: details.email,
                phone: details.phone,
                customerAccountType: details.customerAccountType,
                creditLimit: details.creditLimit,
                createdBy: cashierUserId,
            })
            setCustomer({
                id: created.id,
                name: created.companyName,
                accountType: created.customerAccountType,
            })
            await loadCustomers('')
            setCustomerDialogOpen(false)
            notify(
                'success',
                'Customer added',
                `${created.companyName} is now in the customer list.`,
            )
        } catch (error) {
            notify(
                'danger',
                'Could not add the customer',
                error instanceof Error
                    ? error.message
                    : 'Unable to add the customer to the detail form',
            )
            throw error
        } finally {
            setAddingCustomer(false)
        }
    }

    /**
     * The POS sales of the register (transaction history). Loaded with the
     * register and after every sale / void so the Transactions badge is live;
     * `markNew` highlights the rows that action added.
     */
    const loadTransactions = useCallback(
        async (markNew = false) => {
            setTransactionsLoading(true)
            try {
                const rows = await listPosOrders({
                    companyId,
                    branchId,
                    limit: TRANSACTIONS_LIMIT,
                })
                if (markNew && receiptsRef.current.length) {
                    const seen = new Set(receiptsRef.current.map(posReceiptKey))
                    const added = rows
                        .map(posReceiptKey)
                        .filter((key) => !seen.has(key))
                    if (added.length) setNewReceiptKeys(new Set(added))
                }
                receiptsRef.current = rows
                setReceipts(rows)
            } catch (error) {
                notify(
                    'danger',
                    'Could not load the transactions',
                    error instanceof Error
                        ? error.message
                        : 'Unable to load the transactions',
                )
            } finally {
                setTransactionsLoading(false)
            }
        },
        [companyId, branchId],
    )

    useEffect(() => {
        if (!companyId) return
        void Promise.resolve().then(() => loadTransactions())
    }, [companyId, loadTransactions])

    const openTransactions = () => {
        setTransactionsOpen(true)
        void loadTransactions()
    }

    const closeTransactions = () => {
        setTransactionsOpen(false)
        setNewReceiptKeys(new Set())
    }

    /** Payroll collected a salary-deduction sale. */
    const handleMarkSalaryPaid = async (row: PosReceipt) => {
        setMarkingPaidId(row.salesOrderId)
        try {
            const updated = await markPosSalaryDeductionPaid(
                row.salesOrderId,
                cashierUserId,
            )
            if (receipt?.salesOrderId === row.salesOrderId) {
                setReceipt(updated)
            }
            await loadTransactions(true)
            notify(
                'success',
                'Marked paid',
                `${updated.receiptNumber} salary deduction is now paid.`,
            )
        } catch (error) {
            notify(
                'danger',
                'Payment not updated',
                error instanceof Error
                    ? error.message
                    : 'Unable to mark salary deduction paid',
            )
        } finally {
            setMarkingPaidId(null)
        }
    }

    const handleVerifyPendingPayment = async (
        row: PosReceipt,
        paymentId: string,
    ) => {
        if (!cashierUserId) return
        try {
            const updated = await verifyPendingPayment(paymentId, cashierUserId)
            if (receipt?.salesOrderId === row.salesOrderId) {
                setReceipt(await getPosReceipt(row.salesOrderId))
            }
            await loadTransactions(true)
            await loadShift()
            notify(
                'success',
                'Payment verified',
                `${updated.collectionNumber} was posted and the POS receivable was reduced.`,
            )
        } catch (error) {
            notify(
                'danger',
                'Payment not verified',
                error instanceof Error
                    ? error.message
                    : 'Unable to verify the pending payment',
            )
        } finally {
        }
    }

    /** Finishes a sale whose checkout stopped after the order was recorded. */
    const handleCompletePending = async (row: PosReceipt) => {
        setCompletingId(row.salesOrderId)
        try {
            const completed = await completePendingPosSale(
                row.salesOrderId,
                cashierUserId,
            )
            pendingAutoPrintKeyRef.current = completed.receiptNumber
            setReceiptPrintCount(0)
            setReceipt(completed)
            void refreshStock()
            void loadShift()
            await loadTransactions(true)
            notify(
                'success',
                'Sale completed',
                `${completed.receiptNumber} is completed; the stock left the shelf.`,
            )
        } catch (error) {
            notify(
                'danger',
                'Sale not completed',
                error instanceof Error
                    ? error.message
                    : 'Unable to complete the sale',
            )
        } finally {
            setCompletingId(null)
        }
    }

    /** Voids a completed sale: the stock returns and the tenders are cancelled. */
    const handleVoidSale = async (reason: string) => {
        if (!voidTarget) return
        setVoiding(true)
        try {
            await voidPosSale(voidTarget.salesOrderId, reason, cashierUserId)
            const fresh = await getPosReceipt(voidTarget.salesOrderId)
            setReceipt(fresh)
            setVoidTarget(null)
            void refreshStock()
            void loadShift()
            await loadTransactions(true)
            notify(
                'success',
                'Sale voided',
                `${fresh.receiptNumber} is voided; the stock and the drawer are back.`,
            )
        } finally {
            setVoiding(false)
        }
    }

    const handlePaymentCorrection = async () => {
        setPaymentCorrectionSaving(true)
        try {
            setPaymentCorrectionTarget(null)
            await loadTransactions(true)
            await loadShift()
        } finally {
            setPaymentCorrectionSaving(false)
        }
    }

    /** Sellable quantity of one line, or null when the stock is not known yet. */
    const availableFor = useCallback(
        (item: Pick<POSCartItem, 'product' | 'variant'>) => {
            const stock = availabilityFor(
                item.product.sku,
                item.variant?.id ?? null,
            )
            if (!stock) return null
            if (stock.state === 'NON_INVENTORY') return Number.POSITIVE_INFINITY
            return Math.max(0, stock.availableQuantity)
        },
        [availabilityFor],
    )

    /** Quantity already in the cart for one product/variant. */
    const cartQuantityFor = useCallback(
        (sku: string, variantId?: string | null) =>
            items
                .filter(
                    (item) =>
                        posLineKey(item) ===
                        (variantId ? `${sku}#${variantId}` : sku),
                )
                .reduce((sum, item) => sum + item.quantity, 0),
        [items],
    )

    /** Lines the cart holds more of than the live stock allows. */
    const shortLines = useMemo(
        () =>
            items.filter((item) => {
                const available = availableFor(item)
                return available !== null && item.quantity > available
            }),
        [items, availableFor],
    )

    /**
     * Live sellable quantity for one product, read on demand so the check runs
     * against the current MM ledger and not a cached cart snapshot.
     */
    const fetchAvailable = useCallback(
        async (sku: string, variantId?: string | null) => {
            try {
                const rows = await fetchStorefrontAvailabilityBatch(
                    RETAIL_DIVISION_ID,
                    [{ sku, variantId: variantId ?? null }],
                )
                const row = rows[0]
                if (!row) return null
                if (row.state === 'NON_INVENTORY')
                    return Number.POSITIVE_INFINITY
                return Math.max(0, row.availableQuantity)
            } catch {
                // Stock unknown (offline / API down). The checkout ATP gate is
                // the authority — the terminal must still be able to take a sale.
                return null
            }
        },
        [],
    )

    /**
     * Adds a line to the cart after checking it against the live stock. The
     * server re-checks at checkout, so this is the cashier-facing guard.
     */
    const addToCart = useCallback(
        async (product: RetailProduct, variant?: POSVariant) => {
            const variantId = variant?.id ?? null
            const available = await fetchAvailable(product.sku, variantId)
            const wanted = cartQuantityFor(product.sku, variantId) + 1
            if (available !== null && wanted > available) {
                notify(
                    'danger',
                    'Not enough stock',
                    available === 0
                        ? `${product.name} is out of stock.`
                        : `Only ${available} left in stock for ${product.name}.`,
                )
                return false
            }
            addItem(product, 1, variant)
            return true
        },
        [addItem, cartQuantityFor, fetchAvailable],
    )

    /** Quantity step up, guarded by the live stock. */
    const increaseQuantity = useCallback(
        async (item: POSCartItem) => {
            const available = await fetchAvailable(
                item.product.sku,
                item.variant?.id ?? null,
            )
            if (available !== null && item.quantity + 1 > available) {
                notify(
                    'danger',
                    'Not enough stock',
                    `Only ${available} left in stock for ${item.product.name}.`,
                )
                return
            }
            updateQuantity(posLineKey(item), item.quantity + 1)
        },
        [fetchAvailable, updateQuantity],
    )

    /** Preview of the amount due — the server quote owns the amount due. */
    const lineDiscountAmount = quote?.lineDiscountAmount ?? 0
    const quotedLineByCartKey = useMemo(() => {
        const lines = new Map<
            string,
            PosQuote['lines'][number]
        >()
        for (const line of quote?.lines ?? []) {
            const key = line.variantId
                ? `${line.sku}#${line.variantId}`
                : line.sku
            lines.set(key, line)
        }
        return lines
    }, [quote])
    const amountDue =
        quote?.total ??
        Number((subtotal - lineDiscountAmount - discountAmount).toFixed(2))
    const canCheckout =
        items.length > 0 &&
        amountDue > 0 &&
        !checkingOut &&
        !quoting &&
        catalog.ready

    /**
     * Asks the server what the cart is worth: prices, discount and the MM tax
     * configuration. The tender screen collects exactly this amount.
     */
    const refreshQuote = useCallback(async () => {
        if (!companyId || items.length === 0) {
            setQuote(null)
            return null
        }
        setQuoting(true)
        try {
            const priced = await pricePOSCart(
                items.map((item) => ({
                    sku: item.product.sku,
                    quantity: item.quantity,
                    ...(item.variant
                        ? {
                              variantId: item.variant.id,
                              variantName: item.variant.name,
                              unitPrice: item.variant.unitPrice,
                          }
                        : {}),
                })),
            )
            const result = await quotePosCart({
                companyId,
                branchId,
                divisionId: RETAIL_DIVISION_ID,
                customerId: customer?.id,
                discountAmount: discountAmount || undefined,
                lines: priced.lines.map((line) => ({
                    sku: line.sku,
                    ...(line.variantId ? { variantId: line.variantId } : {}),
                    ...(line.variantName
                        ? { variantName: line.variantName }
                        : {}),
                    description: line.name,
                    quantity: line.quantity,
                    unitPrice: line.unitPrice,
                })),
            })
            setQuote(result)
            return result
        } catch (error) {
            setQuote(null)
            notify(
                'danger',
                'Could not price the cart',
                error instanceof Error
                    ? error.message
                    : 'Unable to price the cart',
            )
            return null
        } finally {
            setQuoting(false)
        }
    }, [branchId, companyId, items, discountAmount, customer?.id])

    // Keep the quote in step with the cart.
    useEffect(() => {
        if (!companyId || items.length === 0) {
            setQuote(null)
            return
        }
        const timer = setTimeout(() => {
            void refreshQuote()
        }, 300)
        return () => clearTimeout(timer)
    }, [companyId, items, discountAmount, refreshQuote])

    const focusScanner = () => skuInputRef.current?.focus()

    const resolveProduct = useCallback(
        (code: string) => {
            const normalized = code.trim()
            if (!normalized) return null
            const lower = normalized.toLowerCase()
            return (
                catalog.products.find((p) => p.sku.toLowerCase() === lower) ??
                catalog.products.find(
                    (p) => p.productId.toLowerCase() === lower,
                ) ??
                catalog.products.find(
                    (p) => p.itemId.toLowerCase() === lower,
                ) ??
                null
            )
        },
        [catalog.products],
    )

    const handleAdd = useCallback(
        async (override?: string, options?: { focus?: boolean }) => {
            const code = (override ?? sku).trim()
            if (!code) return
            if (!catalog.ready) {
                notify(
                    'danger',
                    'Catalog not loaded',
                    catalog.error ??
                        'Products are still loading. Try again in a moment.',
                )
                if (catalog.error) void catalog.reload()
                return
            }
            setAddingSku(true)
            const product = resolveProduct(code)
            setSku('')
            setActiveIndex(-1)
            if (options?.focus !== false) focusScanner()
            if (!product) {
                if (!companyId) {
                    notify(
                        'danger',
                        'No company scope',
                        'Select a branch before scanning products.',
                    )
                    setAddingSku(false)
                    return
                }
                // Variant barcode (SD): company-scoped scanner lookup.
                try {
                    const variant =
                        await productOptionVariantsService.findVariantByBarcode(
                            code,
                            companyId,
                        )
                    const parent = catalog.products.find(
                        (p) =>
                            p.productId === variant.product?.id ||
                            p.sku.toLowerCase() ===
                                variant.product?.sku?.toLowerCase(),
                    )
                    if (!parent) {
                        notify(
                            'danger',
                            'Variant not in catalog',
                            `${code} matched ${variant.variantName}, but its parent SKU is not in this company's POS catalog.`,
                        )
                        setAddingSku(false)
                        return
                    }
                    await addToCart(parent, {
                        id: variant.id,
                        name: variant.variantName,
                        sku: variant.sku,
                        unitPrice: Number(variant.price ?? parent.basePrice),
                    })
                    setAddingSku(false)
                    return
                } catch {
                    /* not an SD variant barcode — try the central registry */
                }

                // Central barcode registry: MM primary / alternative barcode,
                // then SD variant barcode (same lookup MM, SD and POS share).
                try {
                    const hit = await lookupProductBarcode(code, companyId)
                    const listing = hit.listing
                    if (listing) {
                        const parent = catalog.products.find(
                            (p) =>
                                p.productId === listing.productId ||
                                p.sku.toLowerCase() ===
                                    listing.productSku.toLowerCase(),
                        )
                        if (!parent) {
                            notify(
                                'danger',
                                'Not in the POS catalog',
                                `${listing.productName} is not in this company's Product Catalog.`,
                            )
                            setAddingSku(false)
                            return
                        }
                        await addToCart(parent, {
                            id: listing.variantId,
                            name: listing.variantName,
                            sku: listing.variantSku,
                            unitPrice: listing.price,
                        })
                        setAddingSku(false)
                        return
                    }
                    if (hit.found) {
                        notify(
                            'info',
                            'Not in Product Catalog',
                            `${hit.material?.name ?? code} is in Material Master but not listed in Product Catalog, so it cannot be sold at POS.`,
                        )
                        setAddingSku(false)
                        return
                    }
                    notify(
                        'danger',
                        'Barcode not found',
                        `${code} is not in this company's Product Catalog.`,
                    )
                    setAddingSku(false)
                    return
                } catch (error) {
                    notify(
                        'danger',
                        'Barcode lookup failed',
                        error instanceof Error
                            ? error.message
                            : 'Unable to look up the barcode. Try again.',
                    )
                    setAddingSku(false)
                    return
                }
            }
            // Products with options: ask the cashier to choose the exact variant.
            try {
                const payload =
                    await productOptionVariantsService.getForProduct(
                        product.productId,
                    )
                if (payload.hasVariants) {
                    const active = payload.variants.filter(
                        (variant) => variant.isActive,
                    )
                    if (active.length === 0) {
                        notify(
                            'danger',
                            'No variants available',
                            `${product.name} has no active variants.`,
                        )
                        setAddingSku(false)
                        return
                    }
                    if (active.length === 1) {
                        const only = active[0]
                        await addToCart(product, {
                            id: only.id,
                            name: only.variantName,
                            sku: only.sku,
                            unitPrice: Number(only.price ?? product.basePrice),
                        })
                        setAddingSku(false)
                        return
                    }
                    setVariantPicker({
                        product,
                        variants: [...active].sort(
                            (a, b) =>
                                Number(b.isDefault) - Number(a.isDefault) ||
                                a.sortOrder - b.sortOrder,
                        ),
                    })
                    // The picker needs the camera dialog out of the way.
                    setCameraOpen(false)
                    setAddingSku(false)
                    return
                }
            } catch {
                /* variant lookup failed — treat as a simple product */
            }
            await addToCart(product)
            setAddingSku(false)
        },
        [
            addToCart,
            catalog.error,
            catalog.products,
            catalog.ready,
            catalog.reload,
            companyId,
            resolveProduct,
            sku,
        ],
    )

    const handleScanKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
        if (event.key === 'ArrowDown' && searchRows > 0) {
            event.preventDefault()
            setSearchFocused(true)
            setActiveIndex((index) => (index + 1) % searchRows)
            return
        }
        if (event.key === 'ArrowUp' && searchRows > 0) {
            event.preventDefault()
            setSearchFocused(true)
            setActiveIndex((index) => (index <= 0 ? searchRows - 1 : index - 1))
            return
        }
        if (event.key === 'Escape') {
            setSearchFocused(false)
            setActiveIndex(-1)
            return
        }
        if (event.key === 'Enter') {
            event.preventDefault()
            if (activeIndex >= 0 && activeIndex < search.products.length) {
                selectSearchProduct(search.products[activeIndex])
                return
            }
            if (activeIndex >= 0 && search.barcode) {
                void selectBarcodeHit(search.barcode.code)
                return
            }
            if (sku.trim()) setLastScan({ code: sku.trim(), at: Date.now() })
            void handleAdd()
        }
    }

    /** Picking a catalog row is the same path as scanning its SKU. */
    const selectSearchProduct = useCallback(
        (product: RetailProduct) => {
            setSearchFocused(false)
            setActiveIndex(-1)
            void handleAdd(product.sku)
        },
        [handleAdd],
    )

    /**
     * Picking a barcode-registry row: Product Catalog listing → cart.
     * Materials / unknown barcodes are not sellable at POS.
     */
    const selectBarcodeHit = useCallback(
        async (code: string) => {
            setSearchFocused(false)
            setActiveIndex(-1)
            const hit =
                search.barcode?.code === code ? search.barcode.result : null
            const listing = hit?.listing
            if (listing) {
                const parent = catalog.products.find(
                    (p) =>
                        p.productId === listing.productId ||
                        p.sku.toLowerCase() ===
                            listing.productSku.toLowerCase(),
                )
                if (parent) {
                    setSku('')
                    await addToCart(parent, {
                        id: listing.variantId,
                        name: listing.variantName,
                        sku: listing.variantSku,
                        unitPrice: listing.price,
                    })
                    return
                }
                notify(
                    'danger',
                    'Not in the POS catalog',
                    `${listing.productName} is not in this company's Product Catalog.`,
                )
                setSku('')
                return
            }
            setSku('')
            if (hit?.found) {
                notify(
                    'info',
                    'Not in Product Catalog',
                    `${hit.material?.name ?? code} is not listed in Product Catalog.`,
                )
                return
            }
            notify(
                'danger',
                'Barcode not found',
                `${code} is not in this company's Product Catalog.`,
            )
        },
        [addToCart, catalog.products, search.barcode],
    )

    const handleCameraDetected = useCallback(
        (value: string) => {
            const trimmed = value.trim()
            if (!trimmed) return
            // Keep focus inside the open camera dialog, not the scan field.
            void handleAdd(trimmed, { focus: false })
        },
        [handleAdd],
    )

    const handleConfirmVoid = () => {
        clearCart()
        setConfirmVoidOpen(false)
        notify('info', 'Transaction voided', 'Cart cleared.')
    }

    /**
     * Completes the sale: the server prices the cart, adds the tax from the MM
     * tax configuration, captures the tenders and posts the goods issue.
     */
    const handleCompleteSale = async (result: TenderResult) => {
        const {
            tenders,
            paymentMode,
            downPaymentType,
            downPaymentPct,
            downPaymentAmount,
            dueDate,
            remarks,
        } = result
        if (!branchId || !companyId) {
            notify(
                'danger',
                'No branch',
                'Select the branch this terminal sells for.',
            )
            return
        }
        // The live stock decides: a line the cart holds more of than the MM
        // ledger allows cannot be sold.
        if (shortLines.length) {
            const [first] = shortLines
            const available = availableFor(first)
            notify(
                'danger',
                'Not enough stock',
                `Only ${available} left in stock for ${first.product.name}. Reduce the quantity before checkout.`,
            )
            return
        }
        setCheckingOut(true)
        try {
            const priced = await pricePOSCart(
                items.map((item) => ({
                    sku: item.product.sku,
                    quantity: item.quantity,
                    ...(item.variant
                        ? {
                              variantId: item.variant.id,
                              variantName: item.variant.name,
                              unitPrice: item.variant.unitPrice,
                          }
                        : {}),
                })),
            )
            const signature = JSON.stringify({
                items: items.map((item) => [
                    item.product.sku,
                    item.quantity,
                    item.variant?.id ?? null,
                ]),
                discount: discountAmount,
                customer: customer?.id ?? null,
            })
            const current = checkoutKeyRef.current
            const entry =
                current && current.signature === signature
                    ? current
                    : { key: newIdempotencyKey('pos'), signature }
            checkoutKeyRef.current = entry
            const result = await completePosCheckout({
                posSessionId: shift?.id,
                companyId: companyId ?? '',
                terminalCode: terminalCode.trim() || undefined,
                idempotencyKey: entry.key,
                divisionId: RETAIL_DIVISION_ID,
                branchId,
                customerId: customer?.id ?? 'WALK-IN',
                customerName: customer?.name ?? 'Walk-in',
                cashierUserId: cashierUserId ?? undefined,
                createdBy: cashierUserId ?? undefined,
                discountAmount: discountAmount || undefined,
                lines: priced.lines.map((line) => ({
                    sku: line.sku,
                    ...(line.variantId ? { variantId: line.variantId } : {}),
                    ...(line.variantName
                        ? { variantName: line.variantName }
                        : {}),
                    description: line.name,
                    quantity: line.quantity,
                    unitPrice: line.unitPrice,
                })),
                tenders,
                ...(paymentMode ? { paymentMode } : {}),
                ...(downPaymentType ? { downPaymentType } : {}),
                ...(downPaymentPct !== undefined ? { downPaymentPct } : {}),
                ...(downPaymentAmount !== undefined
                    ? { downPaymentAmount }
                    : {}),
                ...(dueDate ? { dueDate } : {}),
                ...(remarks ? { remarks } : {}),
            })
            clearCart()
            checkoutKeyRef.current = null
            setTenderOpen(false)
            pendingAutoPrintKeyRef.current = result.receiptNumber
            setReceiptPrintCount(0)
            setReceipt(result)
            void refreshStock()
            void loadShift()
            void loadTransactions(true)
        } catch (error) {
            notify(
                'danger',
                'Checkout failed',
                error instanceof Error
                    ? error.message
                    : 'Unable to complete sale.',
            )
            void catalog.reload()
            void refreshStock()
        } finally {
            setCheckingOut(false)
        }
    }

    useEffect(() => {
        if (branchId) focusScanner()
    }, [branchId])

    /**
     * Prints the open receipt on A4 through the browser print dialog.
     * Reprint / retry only re-sends the same receipt — never another sale.
     */
    const handlePrintReceipt = useCallback(async () => {
        if (!receipt || printingReceipt) return
        setPrintingReceipt(true)
        try {
            // Wait for the print-isolate portal to paint before cloning it.
            await new Promise<void>((resolve) =>
                requestAnimationFrame(() =>
                    requestAnimationFrame(() => resolve()),
                ),
            )
            const result = await printPosReceipt(printIsolateRef.current)
            if (result.ok && !result.cancelled) {
                setReceiptPrintCount((count) => count + 1)
                notify('success', 'Receipt printed', result.message)
            } else if (result.cancelled) {
                notify('info', 'Print closed', result.message)
            } else {
                notify('danger', 'Print failed', result.message)
            }
        } catch (error) {
            notify(
                'danger',
                'Print failed',
                error instanceof Error
                    ? error.message
                    : 'Unable to print the receipt. The sale was not changed.',
            )
        } finally {
            setPrintingReceipt(false)
        }
    }, [printingReceipt, receipt])

    // After checkout (or completing a pending sale), send the receipt once.
    useEffect(() => {
        if (!receipt) return
        if (pendingAutoPrintKeyRef.current !== receipt.receiptNumber) return
        pendingAutoPrintKeyRef.current = null
        void handlePrintReceipt()
    }, [receipt, handlePrintReceipt])

    // A USB scanner works without clicking the scan field first; a scan while
    // the last sale's receipt is open closes it and starts the next sale.
    useBarcodeWedge({
        enabled: Boolean(branchId),
        inputRef: skuInputRef,
        allowInModal: () =>
            receipt !== null &&
            document.querySelectorAll('[aria-modal="true"]').length === 1,
        onScan: (code) => {
            setLastScan({ code, at: Date.now() })
            setReceipt(null)
            setSearchFocused(false)
            void handleAdd(code)
        },
    })

    const columns = useMemo<ColumnDef<POSCartItem>[]>(
        () => [
            {
                header: 'ITEM',
                id: 'item',
                size: 340,
                cell: ({ row }) => {
                    const { product, variant } = row.original
                    return (
                        <div className="flex min-w-0 items-center gap-3">
                            <PcProductThumbnail
                                src={product.imageUrl}
                                alt={product.name}
                            />
                            <div className="min-w-0">
                                <div className="truncate font-semibold heading-text">
                                    {product.name}
                                </div>
                                <div className="mt-0.5 flex items-center gap-1.5 text-xs text-gray-500">
                                    <span className="truncate">
                                        {variant ? variant.name : product.sku}
                                    </span>
                                    {variant ? (
                                        <span className="shrink-0 rounded-md bg-gray-100 px-1.5 py-0.5 font-mono text-[10px] font-medium text-gray-600 dark:bg-gray-700 dark:text-gray-300">
                                            {variant.sku}
                                        </span>
                                    ) : null}
                                </div>
                            </div>
                        </div>
                    )
                },
            },
            {
                header: 'QTY',
                id: 'quantity',
                size: 150,
                cell: ({ row }) => {
                    const { product, quantity } = row.original
                    const available = availableFor(row.original)
                    const atLimit =
                        available !== null &&
                        available !== Number.POSITIVE_INFINITY &&
                        quantity >= available
                    return (
                        <div className="flex items-center gap-1.5">
                            <Button
                                size="sm"
                                variant="default"
                                className="shrink-0"
                                icon={<HiOutlineMinus />}
                                aria-label={`Decrease ${product.name}`}
                                onClick={() =>
                                    updateQuantity(
                                        posLineKey(row.original),
                                        quantity - 1,
                                    )
                                }
                            />
                            <span className="min-w-[1.75rem] text-center text-base font-semibold tabular-nums">
                                {quantity}
                            </span>
                            <Button
                                size="sm"
                                variant="default"
                                className="shrink-0"
                                disabled={atLimit}
                                title={
                                    atLimit
                                        ? `Only ${available} in stock`
                                        : undefined
                                }
                                icon={<HiOutlinePlus />}
                                aria-label={`Increase ${product.name}`}
                                onClick={() =>
                                    void increaseQuantity(row.original)
                                }
                            />
                        </div>
                    )
                },
            },
            {
                header: 'STOCK',
                id: 'stock',
                size: 110,
                cell: ({ row }) => {
                    const available = availableFor(row.original)
                    if (available === null) {
                        return (
                            <span className="text-xs text-gray-400">
                                checking…
                            </span>
                        )
                    }
                    if (available === Number.POSITIVE_INFINITY) {
                        return <span className="text-xs text-gray-500">—</span>
                    }
                    const short = row.original.quantity > available
                    return (
                        <div className="text-sm">
                            <div
                                className={
                                    short
                                        ? 'font-semibold text-red-600 dark:text-red-400'
                                        : 'font-medium text-gray-600 dark:text-gray-300'
                                }
                            >
                                {short
                                    ? `Only ${available} left`
                                    : `${available} in stock`}
                            </div>
                            {short ? (
                                <div className="text-xs text-red-500">
                                    over by {row.original.quantity - available}
                                </div>
                            ) : null}
                        </div>
                    )
                },
            },
            {
                header: 'TOTAL',
                id: 'total',
                size: 130,
                meta: { className: 'text-right' },
                cell: ({ row }) => {
                    const catalogUnitPrice =
                        row.original.variant?.unitPrice ??
                        row.original.product.basePrice
                    const quotedLine = quotedLineByCartKey.get(
                        posLineKey(row.original),
                    )
                    const unitPrice = quotedLine?.unitPrice ?? catalogUnitPrice
                    const lineTotal = quotedLine?.lineTotal ?? row.original.itemTotal
                    const automaticDiscount =
                        quotedLine?.discountAmount ?? 0
                    return (
                        <div className="text-right">
                            <div className="whitespace-nowrap text-base font-bold tabular-nums heading-text">
                                {formatPrice(lineTotal)}
                            </div>
                            {automaticDiscount > 0 ? (
                                <>
                                    <div className="whitespace-nowrap text-xs tabular-nums text-gray-500">
                                        <span className="line-through">
                                            {formatPrice(
                                                quotedLine?.listUnitPrice ??
                                                    catalogUnitPrice,
                                            )}
                                        </span>{' '}
                                        {formatPrice(unitPrice)} each
                                    </div>
                                    <div className="whitespace-nowrap text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                                        {quotedLine?.discountName ??
                                            quotedLine?.discountCode ??
                                            'Automatic discount'}{' '}
                                        −{formatPrice(automaticDiscount)} each
                                    </div>
                                </>
                            ) : (
                                <div className="whitespace-nowrap text-xs text-gray-500 tabular-nums">
                                    {formatPrice(unitPrice)} each
                                </div>
                            )}
                        </div>
                    )
                },
            },
            {
                header: () => <span className="sr-only">Actions</span>,
                id: 'actions',
                size: 60,
                meta: { className: 'text-right' },
                cell: ({ row }) => {
                    const { product } = row.original
                    return (
                        <Button
                            size="sm"
                            variant="plain"
                            className="shrink-0 text-gray-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-500/10 dark:hover:text-red-400"
                            icon={<HiOutlineTrash />}
                            aria-label={`Remove ${product.name}`}
                            onClick={() => removeItem(posLineKey(row.original))}
                        />
                    )
                },
            },
        ],
        [
            availableFor,
            increaseQuantity,
            quotedLineByCartKey,
            removeItem,
            updateQuantity,
        ],
    )

    if (!hydrated || !branch) {
        return (
            <div className="flex min-h-screen w-full items-center justify-center bg-white dark:bg-gray-900">
                <Loading loading />
            </div>
        )
    }

    return (
        <div className="flex min-h-screen w-full flex-col bg-gray-50 dark:bg-gray-900">
            <header className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-3 border-b border-gray-200 bg-white px-4 py-3 sm:px-6 dark:border-gray-700 dark:bg-gray-800">
                <div className="flex min-w-0 items-center gap-3">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gray-100 text-xl text-gray-700 dark:bg-gray-700 dark:text-gray-200">
                        <HiOutlineOfficeBuilding />
                    </div>
                    <div className="min-w-0">
                        <div className="text-xs font-semibold tracking-wide text-gray-500 uppercase">
                            POS Terminal
                        </div>
                        <h5 className="truncate font-bold">
                            Terminal: {branch.label}
                        </h5>
                    </div>
                </div>
                <div className="flex items-center gap-2">
                    <Button
                        size="sm"
                        icon={<HiOutlineSwitchHorizontal />}
                        disabled={items.length > 0 || checkingOut}
                        title={
                            items.length > 0
                                ? 'Finish or void the current sale first'
                                : undefined
                        }
                        onClick={() => router.push(POS_GATEWAY_PATH)}
                    >
                        Change branch
                    </Button>
                    <Button
                        size="sm"
                        variant="plain"
                        icon={<HiOutlineLogout />}
                        onClick={() => router.push('/modules/sd')}
                    >
                        Exit POS
                    </Button>
                </div>
            </header>

            <div className="grid flex-1 grid-cols-1 gap-4 p-3 sm:gap-6 sm:p-6 xl:grid-cols-12 xl:items-start">
                {/* TOP — scan and search, with the register status in its header. */}
                <div className="xl:col-span-12">
                    <AdaptiveCard className="border border-gray-200 shadow-sm dark:border-gray-700">
                        <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
                            <div>
                                <h3 className="text-lg font-bold heading-text">
                                    Scan items
                                </h3>
                                <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
                                    Scan with a USB barcode scanner at any time
                                    — no need to click the field first. You can
                                    also type the SKU or product name to search
                                    live, or scan with your device camera.
                                </p>
                            </div>
                            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-gray-500 dark:text-gray-400">
                                <span className="font-semibold heading-text">
                                    {terminalCode.trim() || 'POS-01'}
                                </span>
                                <Button
                                    size="sm"
                                    variant="plain"
                                    icon={<HiOutlineClipboardList />}
                                    onClick={openTransactions}
                                >
                                    <span className="inline-flex items-center">
                                        Transactions
                                        <POSTransactionsCountBadge
                                            count={receipts.length}
                                            max={TRANSACTIONS_LIMIT - 1}
                                        />
                                    </span>
                                </Button>
                                {shift ? (
                                    <>
                                        <span>
                                            Float{' '}
                                            {formatPrice(shift.openingCash)}
                                        </span>
                                        <span>
                                            Cash{' '}
                                            {formatPrice(
                                                collections?.cashCollected ?? 0,
                                            )}
                                        </span>
                                        <span>
                                            Tenders{' '}
                                            {collections?.tenderCount ?? 0}
                                        </span>
                                        {shift.businessDate ? (
                                            <span
                                                className="rounded-full bg-amber-50 px-2 py-0.5 font-medium text-amber-800 dark:bg-amber-500/10 dark:text-amber-200"
                                                title={
                                                    shift.businessDateReason ??
                                                    undefined
                                                }
                                            >
                                                Biz date {shift.businessDate}
                                            </span>
                                        ) : null}
                                        {canUpdate ? (
                                            <Button
                                                size="sm"
                                                variant="plain"
                                                icon={<HiOutlineCog />}
                                                onClick={() =>
                                                    setTxSettingsOpen(true)
                                                }
                                            >
                                                Tx settings
                                            </Button>
                                        ) : null}
                                        <Button
                                            size="sm"
                                            variant="plain"
                                            icon={<HiOutlineClock />}
                                            onClick={() => {
                                                setCountedCash(
                                                    expectedCash.toFixed(2),
                                                )
                                                setCloseShiftOpen(true)
                                            }}
                                        >
                                            Close shift
                                        </Button>
                                    </>
                                ) : null}
                            </div>
                        </div>

                        <div className="rounded-xl border-2 border-dashed border-gray-200 bg-gray-50/80 p-4 dark:border-gray-600 dark:bg-gray-800/40">
                            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                                <label className="text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">
                                    Scan SKU / barcode
                                </label>
                                <div className="flex items-center gap-2 text-xs">
                                    {lastScan ? (
                                        <span
                                            key={lastScan.at}
                                            className="animate-[pulse_0.6s_ease-in-out_2] rounded-full bg-primary-subtle px-2 py-0.5 font-mono text-primary"
                                            title="Last scanned code"
                                        >
                                            Last scanned: {lastScan.code}
                                        </span>
                                    ) : null}
                                    <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-2 py-0.5 font-medium text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300">
                                        <span className="relative flex h-2 w-2">
                                            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-60" />
                                            <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
                                        </span>
                                        USB scanner ready
                                    </span>
                                </div>
                            </div>
                            <div className="relative">
                                <Input
                                    ref={skuInputRef}
                                    autoFocus
                                    autoComplete="off"
                                    className="h-14 border-gray-200 bg-white pr-12 font-mono text-lg tracking-wide dark:border-gray-600 dark:bg-gray-900"
                                    placeholder="Scan or type SKU, barcode, or product name…"
                                    value={sku}
                                    onChange={(e) => {
                                        setSku(e.target.value)
                                        setActiveIndex(-1)
                                        setSearchFocused(true)
                                    }}
                                    onFocus={() => setSearchFocused(true)}
                                    onBlur={() => setSearchFocused(false)}
                                    onKeyDown={handleScanKeyDown}
                                />
                                <button
                                    type="button"
                                    className="absolute top-1/2 right-2 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-lg text-gray-500 transition-colors hover:bg-gray-100 hover:text-primary dark:hover:bg-gray-700"
                                    aria-label="Scan with camera"
                                    title="Scan with camera"
                                    onClick={() => setCameraOpen(true)}
                                >
                                    <HiOutlineCamera className="text-xl" />
                                </button>

                                {showSearch ? (
                                    <div className="absolute inset-x-0 top-full z-30 mt-2 overflow-hidden rounded-xl border border-gray-200 bg-white shadow-xl dark:border-gray-700 dark:bg-gray-800">
                                        <ul className="max-h-80 overflow-y-auto py-1">
                                            {search.products.map(
                                                (product, index) => (
                                                    <li key={product.productId}>
                                                        <button
                                                            type="button"
                                                            className={`flex w-full items-center gap-3 px-3 py-2 text-left transition-colors ${
                                                                index ===
                                                                activeIndex
                                                                    ? 'bg-primary-subtle dark:bg-primary/15'
                                                                    : 'hover:bg-gray-50 dark:hover:bg-gray-700/50'
                                                            }`}
                                                            onMouseDown={(
                                                                event,
                                                            ) =>
                                                                event.preventDefault()
                                                            }
                                                            onMouseEnter={() =>
                                                                setActiveIndex(
                                                                    index,
                                                                )
                                                            }
                                                            onClick={() =>
                                                                selectSearchProduct(
                                                                    product,
                                                                )
                                                            }
                                                        >
                                                            <PcProductThumbnail
                                                                src={
                                                                    product.imageUrl
                                                                }
                                                                alt={
                                                                    product.name
                                                                }
                                                            />
                                                            <span className="min-w-0 flex-1">
                                                                <span className="block truncate text-sm font-medium heading-text">
                                                                    {
                                                                        product.name
                                                                    }
                                                                </span>
                                                                <span className="block truncate font-mono text-xs text-gray-500">
                                                                    {
                                                                        product.sku
                                                                    }
                                                                    {product.category
                                                                        ? ` · ${product.category}`
                                                                        : ''}
                                                                </span>
                                                            </span>
                                                            <span className="shrink-0 text-sm font-semibold tabular-nums heading-text">
                                                                {formatPrice(
                                                                    product.basePrice,
                                                                )}
                                                            </span>
                                                        </button>
                                                    </li>
                                                ),
                                            )}

                                            {search.barcode ? (
                                                <li>
                                                    <button
                                                        type="button"
                                                        className={`flex w-full items-center gap-3 px-3 py-2 text-left transition-colors ${
                                                            activeIndex ===
                                                            search.products
                                                                .length
                                                                ? 'bg-primary-subtle dark:bg-primary/15'
                                                                : 'hover:bg-gray-50 dark:hover:bg-gray-700/50'
                                                        }`}
                                                        onMouseDown={(event) =>
                                                            event.preventDefault()
                                                        }
                                                        onMouseEnter={() =>
                                                            setActiveIndex(
                                                                search.products
                                                                    .length,
                                                            )
                                                        }
                                                        onClick={() =>
                                                            void selectBarcodeHit(
                                                                search.barcode!
                                                                    .code,
                                                            )
                                                        }
                                                    >
                                                        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-gray-100 text-lg text-gray-500 dark:bg-gray-700 dark:text-gray-300">
                                                            <HiOutlineQrcode />
                                                        </span>
                                                        <span className="min-w-0 flex-1">
                                                            <span className="block truncate text-sm font-medium heading-text">
                                                                {search.barcode
                                                                    .result
                                                                    .found
                                                                    ? (search
                                                                          .barcode
                                                                          .result
                                                                          .listing
                                                                          ?.productName ??
                                                                      search
                                                                          .barcode
                                                                          .result
                                                                          .material
                                                                          ?.name ??
                                                                      search
                                                                          .barcode
                                                                          .code)
                                                                    : `Not found: ${search.barcode.code}`}
                                                            </span>
                                                            <span className="block truncate font-mono text-xs text-gray-500">
                                                                {
                                                                    search
                                                                        .barcode
                                                                        .code
                                                                }
                                                                {' · '}
                                                                {search.barcode
                                                                    .result
                                                                    .found
                                                                    ? search
                                                                          .barcode
                                                                          .result
                                                                          .listing
                                                                        ? 'In catalog — Enter to add'
                                                                        : 'Not in Product Catalog'
                                                                    : 'Not in Product Catalog'}
                                                            </span>
                                                        </span>
                                                        {search.barcode.result
                                                            .listing ? (
                                                            <span className="shrink-0 text-sm font-semibold tabular-nums heading-text">
                                                                {formatPrice(
                                                                    search
                                                                        .barcode
                                                                        .result
                                                                        .listing
                                                                        .price,
                                                                )}
                                                            </span>
                                                        ) : null}
                                                    </button>
                                                </li>
                                            ) : null}

                                            {searchRows === 0 ? (
                                                <li className="flex items-center gap-2 px-3 py-3 text-sm text-gray-500">
                                                    <HiOutlineSearch className="text-base" />
                                                    No matching Product Catalog
                                                    item.
                                                </li>
                                            ) : null}
                                        </ul>
                                        {searchRows > 0 ? (
                                            <div className="border-t border-gray-100 px-3 py-1.5 text-[11px] text-gray-500 dark:border-gray-700">
                                                {searchRows} result
                                                {searchRows === 1 ? '' : 's'} ·
                                                ↑↓ to choose · Enter to add
                                            </div>
                                        ) : null}
                                    </div>
                                ) : null}
                            </div>
                        </div>

                        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                            {canCreate && (
                                <Button
                                    block
                                    size="lg"
                                    variant="solid"
                                    className="h-12"
                                    icon={
                                        <HiOutlineQrcode className="text-lg" />
                                    }
                                    loading={addingSku}
                                    disabled={!sku.trim() && !catalog.ready}
                                    onClick={() => void handleAdd()}
                                >
                                    Add item
                                </Button>
                            )}
                            <Button
                                block
                                size="lg"
                                variant="default"
                                className="h-12"
                                icon={<HiOutlineCamera className="text-lg" />}
                                disabled={addingSku}
                                onClick={() => setCameraOpen(true)}
                            >
                                Scan with camera
                            </Button>
                            <Button
                                block
                                size="lg"
                                variant="plain"
                                className="h-12"
                                disabled={!catalog.ready && !catalog.error}
                                loading={!catalog.ready && !catalog.error}
                                onClick={() => void catalog.reload()}
                            >
                                Refresh catalog
                            </Button>
                        </div>
                    </AdaptiveCard>
                </div>

                {/* CENTER — the cart */}
                <div className="flex flex-col gap-6 xl:col-span-7">
                    <AdaptiveCard className="border border-gray-200 shadow-sm dark:border-gray-700">
                        <div className="mb-4 flex items-center justify-between gap-3">
                            <div className="flex items-center gap-2">
                                <h3 className="text-base font-semibold heading-text">
                                    Cart
                                </h3>
                                {items.length > 0 ? (
                                    <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1.5 text-xs font-semibold tabular-nums text-neutral">
                                        {itemCount}
                                    </span>
                                ) : null}
                            </div>
                            {items.length > 0 ? (
                                <div className="text-right">
                                    <div className="text-[10px] font-semibold uppercase tracking-wider text-gray-500">
                                        {lineDiscountAmount > 0
                                            ? 'Items after discounts'
                                            : 'Subtotal'}
                                    </div>
                                    <div className="text-lg font-bold tabular-nums heading-text">
                                        {formatPrice(quote?.subtotal ?? subtotal)}
                                    </div>
                                    {lineDiscountAmount > 0 ? (
                                        <div className="text-xs tabular-nums text-gray-500 line-through">
                                            {formatPrice(subtotal)}
                                        </div>
                                    ) : null}
                                </div>
                            ) : null}
                        </div>
                        {shortLines.length > 0 ? (
                            <div className="mb-4 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300">
                                <HiOutlineExclamation className="mt-0.5 shrink-0 text-lg" />
                                <span>
                                    Stock changed:{' '}
                                    {shortLines
                                        .map(
                                            (line) =>
                                                `${line.product.name} (only ${availableFor(line)} left)`,
                                        )
                                        .join(', ')}
                                    . Reduce the quantity before checkout.
                                </span>
                            </div>
                        ) : null}
                        <SdDataTable
                            columns={columns}
                            data={items}
                            noData={items.length === 0}
                            hidePagination
                            customNoDataIcon={
                                <div className="flex flex-col items-center gap-2 py-8 text-center">
                                    <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-primary-subtle text-2xl text-primary-deep dark:bg-primary/15 dark:text-primary-light">
                                        <HiOutlineShoppingCart />
                                    </span>
                                    <span className="font-semibold heading-text">
                                        Cart is empty
                                    </span>
                                    <span className="max-w-[18rem] text-sm text-gray-500">
                                        Scan a barcode or pick an item from the
                                        catalog to start a sale.
                                    </span>
                                </div>
                            }
                        />
                    </AdaptiveCard>
                </div>

                {/* RIGHT — the order summary */}
                <div className="xl:col-span-5">
                    <POSCheckoutPanel
                        itemCount={itemCount}
                        lineCount={items.length}
                        subtotal={subtotal}
                        lineDiscountAmount={lineDiscountAmount}
                        discountAmount={discountAmount}
                        onDiscountChange={setDiscountAmount}
                        amountDue={quote?.total ?? null}
                        taxAmount={quote?.taxAmount ?? null}
                        customer={customer}
                        onCustomerChange={setCustomer}
                        customerOptions={customerOptions}
                        onLoadCustomers={() => void loadCustomers()}
                        onSearchCustomers={(term: string) =>
                            void loadCustomers(term)
                        }
                        onOpenCustomerDialog={() => setCustomerDialogOpen(true)}
                        addingCustomer={addingCustomer}
                        customersLoading={customersLoading}
                        canPay={canCheckout}
                        onPay={() => {
                            // Quote the cart on the server right before the
                            // tender screen opens: the amount due includes the
                            // MM tax, which the terminal cannot compute.
                            void refreshQuote().then((result) => {
                                if (!result) return
                                setTenderKey((key) => key + 1)
                                setTenderOpen(true)
                            })
                        }}
                        onHold={() => void handleHold()}
                        onResume={() => void openHolds()}
                        onVoid={() => setConfirmVoidOpen(true)}
                        formatPrice={formatPrice}
                    />
                </div>
            </div>

            <Dialog
                isOpen={variantPicker !== null}
                width={520}
                shouldReturnFocusAfterClose={false}
                onAfterClose={focusScanner}
                onClose={() => setVariantPicker(null)}
                onRequestClose={() => setVariantPicker(null)}
            >
                <h5 className="mb-1">Choose a variant</h5>
                <p className="mb-4 text-sm text-gray-500">
                    {variantPicker?.product.name}
                </p>
                <div className="flex max-h-[50vh] flex-col gap-2 overflow-y-auto">
                    {variantPicker?.variants.map((variant) => (
                        <button
                            key={variant.id}
                            type="button"
                            className="flex items-center justify-between gap-3 rounded-lg border border-gray-200 px-3 py-2.5 text-left hover:border-primary hover:bg-gray-50 dark:border-gray-700 dark:hover:bg-gray-800"
                            onClick={async () => {
                                if (!variantPicker) return
                                const product = variantPicker.product
                                await addToCart(product, {
                                    id: variant.id,
                                    name: variant.variantName,
                                    sku: variant.sku,
                                    unitPrice: Number(
                                        variant.price ?? product.basePrice,
                                    ),
                                })
                                setVariantPicker(null)
                                focusScanner()
                            }}
                        >
                            <span className="min-w-0">
                                <span className="block truncate text-sm font-medium">
                                    {variant.variantName}
                                    {variant.isDefault ? (
                                        <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-700">
                                            Default
                                        </span>
                                    ) : null}
                                </span>
                                <span className="block truncate font-mono text-xs text-gray-400">
                                    {variant.sku}
                                </span>
                            </span>
                            <span className="shrink-0 text-sm font-semibold">
                                {formatPrice(Number(variant.price))}
                            </span>
                        </button>
                    ))}
                </div>
                <div className="mt-4 flex justify-end">
                    <Button size="sm" onClick={() => setVariantPicker(null)}>
                        Cancel
                    </Button>
                </div>
            </Dialog>

            <CameraBarcodeScanner
                isOpen={cameraOpen}
                continuous
                onClose={() => {
                    setCameraOpen(false)
                    focusScanner()
                }}
                onDetected={handleCameraDetected}
            />

            <ConfirmDialog
                isOpen={confirmVoidOpen}
                type="danger"
                title="Void this cart?"
                cancelText="Cancel"
                confirmText="Void cart"
                confirmButtonProps={{
                    customColorClass: () =>
                        'bg-red-500 hover:bg-red-600 text-white',
                }}
                shouldReturnFocusAfterClose={false}
                onAfterClose={focusScanner}
                onClose={() => setConfirmVoidOpen(false)}
                onRequestClose={() => setConfirmVoidOpen(false)}
                onCancel={() => setConfirmVoidOpen(false)}
                onConfirm={handleConfirmVoid}
            >
                <p>
                    Are you sure you want to clear this cart? All scanned items
                    will be removed. Nothing was charged.
                </p>
            </ConfirmDialog>
            {/* Transaction history — reprint a receipt or void a sale. */}
            <POSTransactionsDialog
                isOpen={transactionsOpen}
                loading={transactionsLoading}
                receipts={receipts}
                newKeys={newReceiptKeys}
                onShowReceipt={(row) => {
                    pendingAutoPrintKeyRef.current = null
                    setReceiptPrintCount(0)
                    setReceipt(row)
                    closeTransactions()
                }}
                onVoid={(row) => setVoidTarget(row)}
                onComplete={(row) => void handleCompletePending(row)}
                onMarkSalaryPaid={(row) => void handleMarkSalaryPaid(row)}
                onCollect={(row) => {
                    setCollectTarget(row)
                    closeTransactions()
                }}
                onAccounting={(row) => {
                    setAccountingTarget(row)
                }}
                onCorrectDate={
                    canDelete ? (row) => setCorrectDateTarget(row) : undefined
                }
                onCorrectPayment={
                    canCorrectPayment
                        ? (row) => {
                              setPaymentCorrectionTarget(row)
                              closeTransactions()
                          }
                        : undefined
                }
                onVerifyPendingPayment={
                    canUpdate
                        ? (row, paymentId) =>
                              void handleVerifyPendingPayment(row, paymentId)
                        : undefined
                }
                onClose={closeTransactions}
                completingId={completingId}
                markingPaidId={markingPaidId}
                formatPrice={formatPrice}
            />
            <PosTransactionAccountingDialog
                isOpen={Boolean(accountingTarget)}
                receipt={accountingTarget}
                companyId={companyId}
                canRetryPosting={canUpdate}
                formatPrice={formatPrice}
                onCollect={(row) => {
                    setCollectTarget(row)
                    setAccountingTarget(null)
                }}
                onClose={() => setAccountingTarget(null)}
            />
            <POSCollectionDialog
                isOpen={Boolean(collectTarget)}
                receipt={collectTarget}
                cashierUserId={cashierUserId}
                posSessionId={shift?.id ?? null}
                onClose={() => setCollectTarget(null)}
                onCollected={() => {
                    setCollectTarget(null)
                    void loadTransactions(true)
                    void loadShift()
                }}
                formatPrice={formatPrice}
            />
            {/* Void of a completed sale. */}
            {voidTarget ? (
                <POSVoidDialog
                    isOpen
                    receiptNumber={voidTarget.receiptNumber}
                    amount={voidTarget.total}
                    saving={voiding}
                    onVoid={handleVoidSale}
                    onClose={() => setVoidTarget(null)}
                    formatPrice={formatPrice}
                />
            ) : null}

            <POSPaymentCorrectionDialog
                isOpen={Boolean(paymentCorrectionTarget)}
                receipt={paymentCorrectionTarget}
                posSessionId={shift?.id ?? null}
                saving={paymentCorrectionSaving}
                onCorrect={handlePaymentCorrection}
                onClose={() => setPaymentCorrectionTarget(null)}
                formatPrice={formatPrice}
            />

            <POSTransactionSettingsDialog
                isOpen={txSettingsOpen}
                shift={shift}
                saving={txSettingsSaving}
                onSave={handleSaveTransactionSettings}
                onClose={() => setTxSettingsOpen(false)}
            />

            <POSCorrectTransactionDateDialog
                isOpen={Boolean(correctDateTarget)}
                receipt={correctDateTarget}
                saving={correctDateSaving}
                onCorrect={handleCorrectTransactionDate}
                onClose={() => setCorrectDateTarget(null)}
            />

            {/* Customer form — a customer who is not in the master yet. */}
            {customerDialogOpen ? (
                <POSCustomerDialog
                    isOpen
                    saving={addingCustomer}
                    onSave={handleSaveCustomer}
                    onClose={() => setCustomerDialogOpen(false)}
                />
            ) : null}

            <POSTenderDialog
                key={tenderKey}
                isOpen={tenderOpen}
                amountDue={amountDue}
                cashierUserId={cashierUserId}
                customerName={customer?.name ?? null}
                customerAccountType={customer?.accountType ?? null}
                customerId={customer?.id ?? null}
                completing={checkingOut}
                onClose={() => setTenderOpen(false)}
                onAfterClose={focusScanner}
                onComplete={(result) => void handleCompleteSale(result)}
                formatPrice={formatPrice}
            />

            {/* Held sales — resume or discard a parked cart. */}
            <Dialog
                isOpen={holdsOpen}
                width={520}
                shouldReturnFocusAfterClose={false}
                onAfterClose={focusScanner}
                onClose={() => setHoldsOpen(false)}
                onRequestClose={() => setHoldsOpen(false)}
            >
                <h5 className="mb-1">Held sales</h5>
                <p className="mb-4 text-sm text-gray-500">
                    Carts parked at this register. Resume one to continue the
                    sale.
                </p>
                {holdsLoading ? (
                    <p className="text-sm text-gray-500">Loading held sales…</p>
                ) : holds.length === 0 ? (
                    <p className="text-sm text-gray-500">
                        No held sale at this branch.
                    </p>
                ) : (
                    <div className="flex max-h-[50vh] flex-col gap-2 overflow-y-auto">
                        {holds.map((hold) => (
                            <div
                                key={hold.id}
                                className="flex items-center justify-between gap-3 rounded-lg border border-gray-200 px-3 py-2.5 dark:border-gray-700"
                            >
                                <div className="min-w-0">
                                    <div className="truncate text-sm font-semibold heading-text">
                                        {hold.customerName ?? 'Walk-in'}
                                    </div>
                                    <div className="text-xs text-gray-500">
                                        {new Date(
                                            hold.createdAt,
                                        ).toLocaleString('en-PH')}
                                    </div>
                                </div>
                                <div className="flex shrink-0 items-center gap-2">
                                    <Button
                                        size="sm"
                                        variant="solid"
                                        onClick={() =>
                                            void handleResumeHold(hold)
                                        }
                                    >
                                        Resume
                                    </Button>
                                    <Button
                                        size="sm"
                                        variant="plain"
                                        icon={<HiOutlineTrash />}
                                        aria-label="Discard held sale"
                                        onClick={() =>
                                            void handleDiscardHold(hold)
                                        }
                                    />
                                </div>
                            </div>
                        ))}
                    </div>
                )}
                <div className="mt-4 flex justify-end">
                    <Button size="sm" onClick={() => setHoldsOpen(false)}>
                        Close
                    </Button>
                </div>
            </Dialog>

            {/* Close the shift: per-method reconciliation. */}
            <Dialog
                isOpen={closeShiftOpen}
                width={560}
                shouldReturnFocusAfterClose={false}
                onAfterClose={focusScanner}
                onClose={() => setCloseShiftOpen(false)}
                onRequestClose={() => setCloseShiftOpen(false)}
            >
                <h5 className="mb-1">Close shift</h5>
                <p className="mb-4 text-sm text-gray-500">
                    Register {shift?.terminalCode} · reconcile the drawer.
                </p>

                {/* ── Cash section ── */}
                <div className="mb-4 rounded-xl border border-gray-200 p-3 dark:border-gray-700">
                    <h6 className="mb-2 text-xs font-semibold uppercase tracking-wide text-gray-500">
                        Cash
                    </h6>
                    <div className="space-y-1 text-sm">
                        <div className="flex justify-between">
                            <span className="text-gray-500">Opening float</span>
                            <span className="tabular-nums font-semibold">
                                {formatPrice(shift?.openingCash ?? 0)}
                            </span>
                        </div>
                        <div className="flex justify-between">
                            <span className="text-gray-500">Cash tendered</span>
                            <span className="tabular-nums">
                                {formatPrice(collections?.cashCollected ?? 0)}
                            </span>
                        </div>
                        <div className="flex justify-between">
                            <span className="text-gray-500">Change given</span>
                            <span className="tabular-nums">
                                − {formatPrice(collections?.cashChange ?? 0)}
                            </span>
                        </div>
                        <div className="flex justify-between border-t border-gray-100 pt-1 font-semibold dark:border-gray-700">
                            <span>Expected cash in drawer</span>
                            <span className="tabular-nums">
                                {formatPrice(expectedCash)}
                            </span>
                        </div>
                    </div>
                    <div className="mt-3">
                        <label className="mb-1 block text-xs font-semibold uppercase tracking-wide text-gray-500">
                            Counted cash
                        </label>
                        <NumericInput
                            placeholder="0.00"
                            thousandSeparator=","
                            decimalScale={2}
                            fixedDecimalScale
                            allowNegative={false}
                            value={countedCash}
                            onValueChange={(v) =>
                                setCountedCash(v.value ?? '0')
                            }
                        />
                        {(() => {
                            const variance =
                                Number(countedCash || 0) - expectedCash
                            return (
                                <p
                                    className={`mt-1 text-xs font-semibold ${variance === 0 ? 'text-emerald-600' : variance > 0 ? 'text-amber-600' : 'text-red-600'}`}
                                >
                                    Variance: {formatPrice(variance)}
                                    {variance === 0
                                        ? ' ✓'
                                        : variance > 0
                                          ? ' (over)'
                                          : ' (short)'}
                                </p>
                            )
                        })()}
                    </div>
                </div>

                {/* ── Non-cash collections ── */}
                {collections &&
                Object.keys(collections.net).filter((m) => m !== 'CASH')
                    .length > 0 ? (
                    <div className="mb-4 rounded-xl border border-gray-200 p-3 dark:border-gray-700">
                        <h6 className="mb-2 text-xs font-semibold uppercase tracking-wide text-gray-500">
                            Non-cash collections
                        </h6>
                        <table className="w-full text-sm">
                            <thead>
                                <tr className="text-left text-[11px] uppercase tracking-wide text-gray-400">
                                    <th className="pb-1">Method</th>
                                    <th className="pb-1 text-right">
                                        Collected
                                    </th>
                                    <th className="pb-1 text-right">Pending</th>
                                    <th className="pb-1 text-right">Net</th>
                                </tr>
                            </thead>
                            <tbody>
                                {Object.keys(collections.net)
                                    .filter((m) => m !== 'CASH')
                                    .map((method) => (
                                        <tr
                                            key={method}
                                            className="border-t border-gray-100 dark:border-gray-700"
                                        >
                                            <td className="py-1 font-medium">
                                                {method.replace(/_/g, ' ')}
                                            </td>
                                            <td className="py-1 text-right tabular-nums">
                                                {formatPrice(
                                                    collections.collected[
                                                        method
                                                    ] ?? 0,
                                                )}
                                            </td>
                                            <td className="py-1 text-right tabular-nums text-amber-600">
                                                {(collections.pending[method] ??
                                                    0) > 0
                                                    ? formatPrice(
                                                          collections.pending[
                                                              method
                                                          ],
                                                      )
                                                    : '—'}
                                            </td>
                                            <td className="py-1 text-right tabular-nums font-semibold">
                                                {formatPrice(
                                                    collections.net[method] ??
                                                        0,
                                                )}
                                            </td>
                                        </tr>
                                    ))}
                            </tbody>
                        </table>
                    </div>
                ) : null}

                {/* ── Receivables ── */}
                {collections && collections.totalReceivable > 0 ? (
                    <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50/50 p-3 dark:border-amber-500/30 dark:bg-amber-500/5">
                        <h6 className="mb-1 text-xs font-semibold uppercase tracking-wide text-amber-700 dark:text-amber-300">
                            Salary-loan receivables
                        </h6>
                        {Object.entries(collections.receivable).map(
                            ([method, amount]) => (
                                <div
                                    key={method}
                                    className="flex justify-between text-sm"
                                >
                                    <span>{method.replace(/_/g, ' ')}</span>
                                    <span className="tabular-nums font-semibold">
                                        {formatPrice(amount)}
                                    </span>
                                </div>
                            ),
                        )}
                        <div className="mt-1 flex justify-between border-t border-amber-200 pt-1 text-sm font-semibold dark:border-amber-500/30">
                            <span>Total receivable</span>
                            <span className="tabular-nums">
                                {formatPrice(collections.totalReceivable)}
                            </span>
                        </div>
                    </div>
                ) : null}

                {/* ── Summary ── */}
                {collections ? (
                    <div className="mb-4 space-y-1 text-sm">
                        <div className="flex justify-between">
                            <span className="text-gray-500">
                                Total collected
                            </span>
                            <span className="tabular-nums font-semibold">
                                {formatPrice(collections.totalCollected)}
                            </span>
                        </div>
                        <div className="flex justify-between">
                            <span className="text-gray-500">Total pending</span>
                            <span className="tabular-nums text-amber-600">
                                {formatPrice(collections.totalPending)}
                            </span>
                        </div>
                        {collections.totalRefunded > 0 ? (
                            <div className="flex justify-between">
                                <span className="text-gray-500">
                                    Total refunded
                                </span>
                                <span className="tabular-nums text-red-600">
                                    − {formatPrice(collections.totalRefunded)}
                                </span>
                            </div>
                        ) : null}
                        <div className="flex justify-between">
                            <span className="text-gray-500">
                                Tenders processed
                            </span>
                            <span className="tabular-nums">
                                {collections.tenderCount}
                            </span>
                        </div>
                    </div>
                ) : null}

                <div className="flex justify-end gap-2">
                    <Button size="sm" onClick={() => setCloseShiftOpen(false)}>
                        Cancel
                    </Button>
                    <Button
                        size="sm"
                        variant="solid"
                        onClick={() => void handleCloseShift()}
                    >
                        Close shift
                    </Button>
                </div>
            </Dialog>

            <Dialog
                isOpen={receipt !== null}
                width={900}
                shouldReturnFocusAfterClose={false}
                onAfterClose={focusScanner}
                onClose={() => {
                    setReceipt(null)
                    setPrintingReceipt(false)
                }}
                onRequestClose={() => {
                    if (printingReceipt) return
                    setReceipt(null)
                }}
            >
                <h5 className="mb-4">
                    {receipt?.status === 'COMPLETED'
                        ? 'Sale complete'
                        : `Sale ${receipt?.status ?? ''}`.trim()}
                </h5>
                {receipt && receipt.status === 'CANCELLED' ? (
                    <p className="mb-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300">
                        This sale is voided
                        {receipt.voidReason
                            ? `: ${receipt.voidReason}`
                            : '.'}{' '}
                        The stock returned and the payment was taken out of the
                        drawer.
                    </p>
                ) : null}
                {receipt &&
                receipt.status !== 'COMPLETED' &&
                receipt.status !== 'CANCELLED' ? (
                    <p className="mb-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
                        This sale is not completed. Check the order before
                        handing the receipt to the customer.
                    </p>
                ) : null}
                {printingReceipt ? (
                    <p className="mb-3 rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-xs text-sky-800 dark:border-sky-500/30 dark:bg-sky-500/10 dark:text-sky-200">
                        Sending to the printer… Confirm or cancel in the print
                        dialog. The sale is already saved.
                    </p>
                ) : null}
                {receipt ? (
                    <div className="max-h-[60vh] overflow-y-auto rounded border border-gray-200 dark:border-gray-700">
                        {/* Same size as the printed copies (see BASE_SCALE in printPosReceipt). */}
                        <div style={{ zoom: 0.88 }}>
                            <POSReceiptSheet
                                receipt={receipt}
                                branchName={branch?.label}
                            />
                        </div>
                    </div>
                ) : null}
                {receipt ? (
                    <p className="mt-2 text-xs text-gray-500 dark:text-gray-400">
                        Prints two copies on one A4 sheet. Cut along the dashed
                        line.
                    </p>
                ) : null}
                <div className="mt-4 flex flex-wrap justify-end gap-2">
                    {canCreate && (
                        <Button
                            size="sm"
                            disabled={printingReceipt}
                            onClick={() => setReceipt(null)}
                        >
                            New sale
                        </Button>
                    )}
                    {receipt?.status === 'COMPLETED' ? (
                        <Button
                            size="sm"
                            variant="plain"
                            className="!text-red-500"
                            disabled={printingReceipt}
                            onClick={() => setVoidTarget(receipt)}
                        >
                            Void sale
                        </Button>
                    ) : null}
                    <Button
                        size="sm"
                        variant="solid"
                        icon={<HiOutlinePrinter />}
                        loading={printingReceipt}
                        disabled={!receipt || printingReceipt}
                        onClick={() => void handlePrintReceipt()}
                    >
                        {receiptPrintCount > 0 ? 'Reprint' : 'Print'}
                    </Button>
                </div>
            </Dialog>
            {receipt
                ? createPortal(
                      <div
                          ref={printIsolateRef}
                          className="print-isolate print-isolate--a4 hidden print:block"
                      >
                          <POSReceiptSheet
                              receipt={receipt}
                              branchName={branch?.label}
                          />
                      </div>,
                      document.body,
                  )
                : null}
        </div>
    )
}

export default POSDashboard
