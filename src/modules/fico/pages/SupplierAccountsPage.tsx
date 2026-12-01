'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import PageContainer from '@/components/shared/PageContainer'
import PageHeader from '@/components/shared/PageHeader'
import AdaptiveCard from '@/components/shared/AdaptiveCard'
import StatusBadge from '@/components/shared/StatusBadge'
import Button from '@/components/ui/Button'
import Input from '@/components/ui/Input'
import Select from '@/components/ui/Select'
import Checkbox from '@/components/ui/Checkbox'
import {
    FicoCompanySelect,
    useFicoCompanies,
} from '../components/FicoCompanySelect'
import FicoResponsiveGroupedTabBar from '../components/workbench/FicoResponsiveGroupedTabBar'
import FicoLedgerTable from '../components/workbench/FicoLedgerTable'
import type { ColumnDef } from '../components/FicoResponsiveTable'
import type { FicoTabGroup } from '../components/workbench/FicoGroupedTabBar'
import { accountsPayableService } from '../services/accountsPayableService'
import { supplierService } from '@/modules/mm/supplier-management/services/supplierService'
import { apAmount } from '../components/ap/apUtils'

type Row = Record<string, unknown>
type Option = { value: string; label: string }

const TAB_GROUPS: FicoTabGroup[] = [
    {
        label: 'Account',
        tabs: [
            { value: 'overview', label: 'Overview' },
            { value: 'profile', label: 'Financial Profile' },
            { value: 'bank', label: 'Bank Information' },
        ],
    },
    {
        label: 'Transactions',
        tabs: [
            { value: 'invoices', label: 'Invoices' },
            { value: 'open-items', label: 'Open Items' },
            { value: 'payments', label: 'Payments' },
            { value: 'adjustments', label: 'Credits & Debit Adjustments' },
            { value: 'advances', label: 'Advances' },
        ],
    },
    {
        label: 'Analysis',
        tabs: [
            { value: 'statement', label: 'Account Statement' },
            { value: 'audit', label: 'Audit History' },
        ],
    },
]

const str = (row: Row, key: string) => {
    const value = row[key]
    return value === null || value === undefined ? '—' : String(value)
}
const num = (row: Row, key: string) => apAmount(row[key] as number | string | null)
const money = (value: number) =>
    value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })

const SupplierAccountsPage = () => {
    const {
        companies,
        companyId,
        setCompanyId,
        loading: companiesLoading,
    } = useFicoCompanies()
    const [suppliers, setSuppliers] = useState<Option[]>([])
    const [supplierId, setSupplierId] = useState('')
    const [tab, setTab] = useState('overview')
    const [loading, setLoading] = useState(false)
    const [error, setError] = useState('')
    const [form, setForm] = useState<Row>({})
    const [openItems, setOpenItems] = useState<Row[]>([])
    const [documents, setDocuments] = useState<Row[]>([])
    const [payments, setPayments] = useState<Row[]>([])
    const [reference, setReference] = useState<Row | null>(null)
    const [statement, setStatement] = useState<Row | null>(null)
    const [audit, setAudit] = useState<Row[]>([])

    useEffect(() => {
        if (!companyId) {
            setSuppliers([])
            return
        }
        supplierService
            .list({ page: 1, pageSize: 200, status: 'ACTIVE' })
            .then((res) =>
                setSuppliers(
                    (res.data ?? []).map((s) => ({
                        value: s.id,
                        label: `${s.supplierCode} — ${s.supplierName}`,
                    })),
                ),
            )
            .catch(() => setSuppliers([]))
    }, [companyId])

    const reload = useCallback(async () => {
        if (!companyId || !supplierId) return
        setLoading(true)
        setError('')
        try {
            const [account, items, docs, pays, refs] = await Promise.all([
                accountsPayableService.fetchSupplierAccount(supplierId, companyId),
                accountsPayableService.fetchOpenItems({ companyId, supplierId }),
                accountsPayableService.fetchDocuments({ companyId, supplierId }),
                accountsPayableService.fetchPayments({ companyId, supplierId }),
                accountsPayableService.fetchReferenceData(companyId, supplierId),
            ])
            setForm(account as Row)
            setOpenItems(items as unknown as Row[])
            setDocuments(docs as unknown as Row[])
            setPayments(pays as unknown as Row[])
            setReference(refs as Row)
        } catch (e) {
            setError(e instanceof Error ? e.message : 'Unable to load supplier account')
        } finally {
            setLoading(false)
        }
    }, [companyId, supplierId])

    useEffect(() => {
        void reload()
    }, [reload])

    useEffect(() => {
        if (!companyId || !supplierId) return
        if (tab === 'statement') {
            accountsPayableService
                .fetchSupplierStatement({ companyId, supplierId })
                .then((row) => setStatement(row as Row))
                .catch(() => setStatement(null))
        }
        if (tab === 'audit') {
            accountsPayableService
                .fetchSupplierAudit(supplierId, companyId)
                .then((rows) => setAudit(rows))
                .catch(() => setAudit([]))
        }
    }, [companyId, supplierId, tab])

    const totals = useMemo(() => {
        const outstanding = openItems.reduce(
            (sum, row) => sum + num(row, 'openAmount'),
            0,
        )
        const overdue = openItems.reduce(
            (sum, row) =>
                sum + (str(row, 'status') === 'OVERDUE' ? num(row, 'openAmount') : 0),
            0,
        )
        const credits = openItems.reduce(
            (sum, row) =>
                sum + (str(row, 'direction') === 'DEBIT' ? num(row, 'openAmount') : 0),
            0,
        )
        const paid = payments.reduce((sum, row) => sum + num(row, 'totalAmount'), 0)
        return { outstanding, overdue, credits, paid }
    }, [openItems, payments])

    const setField = (key: string, value: unknown) =>
        setForm((current) => ({ ...current, [key]: value }))

    const saveProfile = async () => {
        if (!supplierId || !companyId) return
        setLoading(true)
        try {
            await accountsPayableService.saveSupplierAccount(supplierId, {
                companyId,
                supplierAccountGroup: form.supplierAccountGroup,
                reconciliationAccountId: form.reconciliationAccountId,
                paymentTermsId: form.paymentTermsId,
                defaultPaymentMethodCode: form.defaultPaymentMethodCode,
                transactionCurrencyCode: form.transactionCurrencyCode,
                defaultPurchaseTaxCodeId: form.defaultPurchaseTaxCodeId,
                withholdingTaxCodeId: form.withholdingTaxCodeId,
                taxIdentificationNumber: form.taxIdentificationNumber,
                taxClassification: form.taxClassification,
                invoiceToleranceAmount: form.invoiceToleranceAmount,
                invoiceTolerancePercent: form.invoiceTolerancePercent,
                invoiceToleranceGroup: form.invoiceToleranceGroup,
                vatApplicable: Boolean(form.vatApplicable),
                financialClassification: form.financialClassification,
                postingBlocked: Boolean(form.postingBlocked),
                paymentBlocked: Boolean(form.paymentBlocked),
                status: str(form, 'status') === '—' ? 'ACTIVE' : str(form, 'status'),
            })
            await reload()
        } catch (e) {
            setError(e instanceof Error ? e.message : 'Unable to save profile')
        } finally {
            setLoading(false)
        }
    }

    const approvalRows = useMemo(
        () => (Array.isArray(reference?.bankApprovals) ? reference.bankApprovals : []) as Row[],
        [reference],
    )

    const docColumns = useMemo<ColumnDef<Row>[]>(
        () => [
            { header: 'Document', accessorKey: 'referenceNumber', size: 160 },
            { header: 'Type', accessorKey: 'documentType', size: 170 },
            { header: 'Posted', accessorKey: 'postingDate', size: 120 },
            {
                header: 'Amount',
                accessorKey: 'liabilityAmount',
                size: 130,
                cell: ({ row }) => money(num(row.original, 'liabilityAmount')),
            },
            {
                header: 'Status',
                accessorKey: 'status',
                size: 110,
                cell: ({ row }) => (
                    <StatusBadge
                        tone={str(row.original, 'status') === 'POSTED' ? 'success' : 'warning'}
                    >
                        {str(row.original, 'status')}
                    </StatusBadge>
                ),
            },
        ],
        [],
    )

    const openItemColumns = useMemo<ColumnDef<Row>[]>(
        () => [
            { header: 'Reference', accessorKey: 'referenceNumber', size: 170 },
            { header: 'Type', accessorKey: 'itemType', size: 150 },
            { header: 'Due', accessorKey: 'dueDate', size: 120 },
            {
                header: 'Open',
                accessorKey: 'openAmount',
                size: 130,
                cell: ({ row }) => money(num(row.original, 'openAmount')),
            },
            { header: 'Direction', accessorKey: 'direction', size: 100 },
            {
                header: 'Status',
                accessorKey: 'status',
                size: 130,
                cell: ({ row }) => (
                    <StatusBadge
                        tone={
                            str(row.original, 'status') === 'CLEARED'
                                ? 'success'
                                : 'warning'
                        }
                    >
                        {str(row.original, 'status')}
                    </StatusBadge>
                ),
            },
        ],
        [],
    )

    const paymentColumns = useMemo<ColumnDef<Row>[]>(
        () => [
            { header: 'Number', accessorKey: 'paymentNumber', size: 170 },
            { header: 'Date', accessorKey: 'paymentDate', size: 120 },
            { header: 'Method', accessorKey: 'paymentMethodCode', size: 140 },
            {
                header: 'Amount',
                accessorKey: 'totalAmount',
                size: 130,
                cell: ({ row }) => money(num(row.original, 'totalAmount')),
            },
            { header: 'Status', accessorKey: 'status', size: 110 },
        ],
        [],
    )

    const auditColumns = useMemo<ColumnDef<Row>[]>(
        () => [
            { header: 'When', accessorKey: 'createdAt', size: 180 },
            { header: 'Action', accessorKey: 'action', size: 240 },
            { header: 'Entity', accessorKey: 'entityType', size: 200 },
            { header: 'Actor', accessorKey: 'actorId', size: 160 },
        ],
        [],
    )

    const selectedSupplier = suppliers.find((s) => s.value === supplierId)

    return (
        <PageContainer>
            <PageHeader
                title="Supplier Accounts"
                description="Company-specific AP financial profile, balances, documents and bank approvals."
                actions={
                    <div className="flex flex-wrap items-center gap-2">
                        <FicoCompanySelect
                            companies={companies}
                            value={companyId}
                            onChange={setCompanyId}
                            loading={companiesLoading}
                            allowAll={false}
                        />
                        <Button size="sm" loading={loading} onClick={() => void reload()}>
                            Refresh
                        </Button>
                    </div>
                }
            />

            <AdaptiveCard className="mb-4">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
                    <div className="min-w-0 flex-1">
                        <Select
                            placeholder="Select supplier"
                            options={suppliers}
                            value={selectedSupplier}
                            onChange={(option: Option | null) => setSupplierId(option?.value ?? '')}
                        />
                    </div>
                    <p className="text-xs text-gray-500 dark:text-gray-400">
                        Identity comes from Materials Management · Supplier Master.
                    </p>
                </div>
                {error ? <p className="mt-3 text-sm text-red-600">{error}</p> : null}
            </AdaptiveCard>

            {!companyId || !supplierId ? null : (
                <>
                    <FicoResponsiveGroupedTabBar
                        value={tab}
                        onChange={setTab}
                        groups={TAB_GROUPS}
                        className="mb-4"
                    />

                    {tab === 'overview' ? (
                        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                            {[
                                ['Outstanding payable', totals.outstanding],
                                ['Current / credits', totals.credits],
                                ['Payments posted', totals.paid],
                                ['Open items', openItems.length],
                            ].map(([label, value]) => (
                                <AdaptiveCard key={String(label)}>
                                    <p className="text-xs uppercase tracking-wide text-gray-500">
                                        {label}
                                    </p>
                                    <p className="mt-1 text-xl font-semibold">
                                        {typeof value === 'number' &&
                                        label !== 'Open items'
                                            ? money(value)
                                            : String(value)}
                                    </p>
                                </AdaptiveCard>
                            ))}
                        </div>
                    ) : null}

                    {tab === 'profile' ? (
                        <AdaptiveCard>
                            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                                <Input
                                    placeholder="Account group"
                                    value={str(form, 'supplierAccountGroup') === '—' ? '' : str(form, 'supplierAccountGroup')}
                                    onChange={(e) => setField('supplierAccountGroup', e.target.value)}
                                />
                                <Input
                                    placeholder="Tax classification"
                                    value={str(form, 'taxClassification') === '—' ? '' : str(form, 'taxClassification')}
                                    onChange={(e) => setField('taxClassification', e.target.value)}
                                />
                                <Input
                                    placeholder="Tolerance group"
                                    value={str(form, 'invoiceToleranceGroup') === '—' ? '' : str(form, 'invoiceToleranceGroup')}
                                    onChange={(e) => setField('invoiceToleranceGroup', e.target.value)}
                                />
                                <Input
                                    placeholder="Financial classification"
                                    value={str(form, 'financialClassification') === '—' ? '' : str(form, 'financialClassification')}
                                    onChange={(e) => setField('financialClassification', e.target.value)}
                                />
                                <Input
                                    placeholder="Payment terms ID"
                                    value={str(form, 'paymentTermsId') === '—' ? '' : str(form, 'paymentTermsId')}
                                    onChange={(e) => setField('paymentTermsId', e.target.value)}
                                />
                                <Input
                                    placeholder="Reconciliation account ID"
                                    value={str(form, 'reconciliationAccountId') === '—' ? '' : str(form, 'reconciliationAccountId')}
                                    onChange={(e) => setField('reconciliationAccountId', e.target.value)}
                                />
                                <label className="flex items-center gap-2 text-sm">
                                    <Checkbox
                                        checked={Boolean(form.vatApplicable)}
                                        onChange={(checked) => setField('vatApplicable', checked)}
                                    />
                                    VAT applicable
                                </label>
                                <label className="flex items-center gap-2 text-sm">
                                    <Checkbox
                                        checked={Boolean(form.paymentBlocked)}
                                        onChange={(checked) => setField('paymentBlocked', checked)}
                                    />
                                    Payment blocked
                                </label>
                                <label className="flex items-center gap-2 text-sm">
                                    <Checkbox
                                        checked={Boolean(form.postingBlocked)}
                                        onChange={(checked) => setField('postingBlocked', checked)}
                                    />
                                    Posting blocked
                                </label>
                            </div>
                            <div className="mt-4 flex justify-end">
                                <Button variant="solid" loading={loading} onClick={() => void saveProfile()}>
                                    Save financial profile
                                </Button>
                            </div>
                        </AdaptiveCard>
                    ) : null}

                    {tab === 'bank' ? (
                        <AdaptiveCard>
                            <p className="mb-3 text-xs text-gray-500">
                                Account numbers are masked here. Full values remain in MM Supplier Master.
                            </p>
                            {approvalRows.map((approval) => {
                                const bank = (approval.supplierBankAccount ?? {}) as Row
                                return (
                                    <div
                                        key={String(approval.id)}
                                        className="mb-3 flex flex-col gap-2 rounded-lg border border-gray-200 p-3 dark:border-gray-700 sm:flex-row sm:items-center"
                                    >
                                        <div className="min-w-0 flex-1">
                                            <p className="text-sm font-medium">{str(bank, 'bankName')}</p>
                                            <p className="font-mono text-xs text-gray-500">
                                                {str(bank, 'accountNumber')}
                                            </p>
                                        </div>
                                        <StatusBadge
                                            tone={
                                                str(approval, 'verificationStatus') === 'VERIFIED'
                                                    ? 'success'
                                                    : 'warning'
                                            }
                                        >
                                            {str(approval, 'verificationStatus')}
                                        </StatusBadge>
                                        <Button
                                            size="xs"
                                            onClick={() =>
                                                void accountsPayableService
                                                    .saveSupplierBankApproval(
                                                        supplierId,
                                                        str(approval, 'supplierBankAccountId'),
                                                        {
                                                            companyId,
                                                            status: str(approval, 'status') === '—' ? 'ACTIVE' : str(approval, 'status'),
                                                            verificationStatus: 'VERIFIED',
                                                        },
                                                    )
                                                    .then(() => void reload())
                                            }
                                        >
                                            Mark verified
                                        </Button>
                                    </div>
                                )
                            })}
                            {approvalRows.length === 0 ? (
                                <p className="text-sm text-gray-500">No approved bank accounts.</p>
                            ) : null}
                        </AdaptiveCard>
                    ) : null}

                    {tab === 'invoices' ? (
                        <FicoLedgerTable
                            title="Supplier invoices"
                            columns={docColumns}
                            data={documents}
                            loading={loading}
                            noData={documents.length === 0}
                        />
                    ) : null}

                    {tab === 'open-items' ? (
                        <FicoLedgerTable
                            title="Open items"
                            columns={openItemColumns}
                            data={openItems}
                            loading={loading}
                            noData={openItems.length === 0}
                        />
                    ) : null}

                    {tab === 'payments' ? (
                        <FicoLedgerTable
                            title="Payments"
                            columns={paymentColumns}
                            data={payments}
                            loading={loading}
                            noData={payments.length === 0}
                        />
                    ) : null}

                    {tab === 'adjustments' ? (
                        <FicoLedgerTable
                            title="Credit and debit adjustments"
                            columns={docColumns}
                            data={documents.filter((row) =>
                                ['CREDIT_MEMO', 'DEBIT_ADJUSTMENT'].includes(
                                    str(row, 'documentType'),
                                ),
                            )}
                            loading={loading}
                        />
                    ) : null}

                    {tab === 'advances' ? (
                        <FicoLedgerTable
                            title="Advances"
                            columns={docColumns}
                            data={documents.filter(
                                (row) => str(row, 'documentType') === 'ADVANCE',
                            )}
                            loading={loading}
                        />
                    ) : null}

                    {tab === 'statement' ? (
                        <AdaptiveCard>
                            <p className="mb-3 text-sm font-medium">Account statement</p>
                            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                                {[
                                    ['Opening', 'openingBalance'],
                                    ['Debits', 'totalDebits'],
                                    ['Credits', 'totalCredits'],
                                    ['Closing', 'closingBalance'],
                                ].map(([label, key]) => (
                                    <div key={key}>
                                        <p className="text-xs uppercase text-gray-500">{label}</p>
                                        <p className="text-lg font-semibold">
                                            {money(num(statement ?? {}, String(key)))}
                                        </p>
                                    </div>
                                ))}
                            </div>
                            <div className="mt-4">
                                <FicoLedgerTable
                                    columns={[
                                        { header: 'Date', accessorKey: 'date', size: 130 },
                                        { header: 'Reference', accessorKey: 'reference', size: 180 },
                                        { header: 'Description', accessorKey: 'description', size: 240 },
                                        {
                                            header: 'Amount',
                                            accessorKey: 'amount',
                                            size: 130,
                                            cell: ({ row }) =>
                                                money(num(row.original, 'amount')),
                                        },
                                        {
                                            header: 'Balance',
                                            accessorKey: 'runningBalance',
                                            size: 130,
                                            cell: ({ row }) =>
                                                money(num(row.original, 'runningBalance')),
                                        },
                                    ]}
                                    data={(Array.isArray(statement?.entries)
                                        ? statement.entries
                                        : []) as Row[]}
                                    hidePagination
                                />
                            </div>
                        </AdaptiveCard>
                    ) : null}

                    {tab === 'audit' ? (
                        <FicoLedgerTable
                            title="Audit history"
                            description="Financial profile and bank approval changes for this supplier/company."
                            columns={auditColumns}
                            data={audit}
                            loading={loading}
                            noData={audit.length === 0}
                        />
                    ) : null}
                </>
            )}
        </PageContainer>
    )
}

export default SupplierAccountsPage
