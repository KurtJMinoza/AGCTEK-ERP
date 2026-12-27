'use client'

import { useEffect, useState } from 'react'
import useSWR from 'swr'
import Alert from '@/components/ui/Alert'
import Button from '@/components/ui/Button'
import Checkbox from '@/components/ui/Checkbox'
import Input from '@/components/ui/Input'
import AdaptiveCard from '@/components/shared/AdaptiveCard'
import DataTable from '@/components/shared/DataTable'
import PageContainer from '@/components/shared/PageContainer'
import PageHeader from '@/components/shared/PageHeader'
import StatusBadge from '@/components/shared/StatusBadge'
import type { ColumnDef } from '@tanstack/react-table'
import { useMemo } from 'react'
import usePermissions from '@/utils/hooks/usePermissions'
import AuditTrail from '../components/AuditTrail'
import CrmSelect from '../components/CrmSelect'
import {
    apiCreateResellerTier,
    apiGetAuditTrail,
    apiGetResellerSettings,
    apiListResellerSettingsCompanies,
    apiListResellerTiers,
    apiUpdateResellerSettings,
    apiUpdateResellerTier,
} from '../services/crmApi'
import { getApiErrorMessage } from '@/modules/scm/utils/apiError'
import { crmResellerSettingsBreadcrumbs } from '../utils/breadcrumbs'
import { crmTone, formatMoney } from '../utils/format'
import { useSdCatalog } from '../components/ProductLinesEditor'
import {
    RESELLER_MEMBERSHIP_MODES,
    type ResellerCompany,
    type ResellerSettings,
    type ResellerTier,
} from '../types'

const MONEY = /^\d{1,16}(\.\d{1,2})?$/

export default function ResellerSettingsPage() {
    const { can, loading: permissionsLoading } = usePermissions()
    const canEdit = can('crm.reseller-settings', 'update')
    const [companies, setCompanies] = useState<ResellerCompany[]>([])
    const [companyId, setCompanyId] = useState('')
    const [companyError, setCompanyError] = useState<string | null>(null)
    const [notice, setNotice] = useState<string | null>(null)
    const [error, setError] = useState<string | null>(null)
    const [busy, setBusy] = useState(false)
    const [historyToken, setHistoryToken] = useState(0)
    const [draft, setDraft] = useState({ code: '', name: '', packageAmount: '', discountPct: '', rebatePct: '' })
    const [holdDays, setHoldDays] = useState('7')
    const [maxMonths, setMaxMonths] = useState('')
    const [maxOrders, setMaxOrders] = useState('')
    const [termMonths, setTermMonths] = useState('12')
    const [minPurchase, setMinPurchase] = useState('0.00')
    const [graceDays, setGraceDays] = useState('30')
    const catalog = useSdCatalog(canEdit)
    const productOptions = useMemo(
        () =>
            catalog.products
                .filter((product) => (product.productConfig ?? 'SIMPLE') === 'SIMPLE')
                .map((product) => ({ value: product.id, label: `${product.sku} · ${product.name}` })),
        [catalog.products],
    )

    useEffect(() => {
        let active = true
        apiListResellerSettingsCompanies()
            .then((rows) => {
                if (!active) return
                setCompanies(rows)
                if (rows[0]) setCompanyId(rows[0].id)
            })
            .catch(() => {
                if (active) setCompanyError('Unable to load companies')
            })
        return () => {
            active = false
        }
    }, [])

    const settings = useSWR(companyId ? ['crm-reseller-settings', companyId] : null, () =>
        apiGetResellerSettings(companyId),
    )
    const tiers = useSWR(companyId ? ['crm-reseller-tiers', companyId] : null, () =>
        apiListResellerTiers(companyId),
    )

    useEffect(() => {
        if (!settings.data) return
        setHoldDays(String(settings.data.rebateHoldDays ?? 7))
        setMaxMonths(settings.data.rebateMaxMonths?.toString() ?? '')
        setMaxOrders(settings.data.rebateMaxOrders?.toString() ?? '')
        setTermMonths(String(settings.data.membershipTermMonths ?? 12))
        setMinPurchase(settings.data.renewalMinPurchase ?? '0.00')
        setGraceDays(String(settings.data.renewalGraceDays ?? 30))
    }, [settings.data])

    const saveSettings = async (patch: Partial<Omit<ResellerSettings, 'id' | 'companyId'>>) => {
        if (!settings.data) return
        setBusy(true)
        setError(null)
        try {
            await apiUpdateResellerSettings(companyId, {
                enabled: settings.data.enabled,
                rebateBase: settings.data.rebateBase ?? 'NET_PRODUCT',
                packageEarnsRebate: settings.data.packageEarnsRebate ?? false,
                rebateHoldDays: settings.data.rebateHoldDays ?? 7,
                rebateMaxMonths: settings.data.rebateMaxMonths ?? null,
                rebateMaxOrders: settings.data.rebateMaxOrders ?? null,
                membershipMode: settings.data.membershipMode ?? 'VOLUME_RENEWAL',
                membershipTermMonths: settings.data.membershipTermMonths ?? 12,
                renewalMinPurchase: settings.data.renewalMinPurchase ?? '0.00',
                renewalGraceDays: settings.data.renewalGraceDays ?? 30,
                ...patch,
            })
            setNotice('Reseller settings saved.')
            setHistoryToken((value) => value + 1)
            await settings.mutate()
        } catch (err) {
            setError(getApiErrorMessage(err, 'Could not update the program'))
        } finally {
            setBusy(false)
        }
    }

    const saveTier = async (tier: ResellerTier, patch: Partial<ResellerTier>) => {
        setBusy(true)
        setError(null)
        try {
            await apiUpdateResellerTier(tier.id, patch)
            const productOnly = Object.keys(patch).every(
                (key) => key === 'packageProductId' || key === 'upgradeProductId',
            )
            setNotice(
                productOnly
                    ? `Products for ${tier.name} saved.`
                    : 'A new tier version was saved. Existing registrations keep their original amounts.',
            )
            setHistoryToken((value) => value + 1)
            await tiers.mutate()
        } catch (err) {
            setError(getApiErrorMessage(err, 'Could not update the tier'))
        } finally {
            setBusy(false)
        }
    }

    const locked = busy || settings.isLoading || !canEdit

    const columns = useMemo<ColumnDef<ResellerTier>[]>(
        () => [
            { header: 'Code', accessorKey: 'code' },
            { header: 'Name', accessorKey: 'name' },
            {
                header: 'Package',
                cell: ({ row }) => formatMoney(Number(row.original.packageAmount), 'PHP'),
            },
            { header: 'Discount', cell: ({ row }) => `${row.original.discountPct}%` },
            { header: 'Rebate', cell: ({ row }) => `${row.original.rebatePct}%` },
            ...(['packageProductId', 'upgradeProductId'] as const).map(
                (field) =>
                    ({
                        header: field === 'packageProductId' ? 'Package product' : 'Upgrade product',
                        id: field,
                        cell: ({ row }) => {
                            const linked =
                                field === 'packageProductId' ? row.original.packageProduct : row.original.upgradeProduct
                            const label = linked ? `${linked.sku} · ${linked.name}` : null
                            if (!canEdit) {
                                return label ?? (field === 'upgradeProductId' ? 'Same as package' : 'Not set')
                            }
                            const options =
                                linked && !productOptions.some((option) => option.value === linked.id)
                                    ? [{ value: linked.id, label: `${label} (not sellable)` }, ...productOptions]
                                    : productOptions
                            return (
                                <div className="min-w-[200px]">
                                    <CrmSelect
                                        options={options}
                                        value={row.original[field]}
                                        placeholder={field === 'upgradeProductId' ? 'Same as package' : 'Not set'}
                                        isClearable
                                        isLoading={catalog.loading}
                                        isDisabled={busy}
                                        onChange={(value) => void saveTier(row.original, { [field]: value })}
                                    />
                                </div>
                            )
                        },
                    }) satisfies ColumnDef<ResellerTier>,
            ),
            {
                header: 'Status',
                cell: ({ row }) => (
                    <StatusBadge tone={crmTone(row.original.isActive ? 'ACTIVE' : 'SUSPENDED')}>
                        {row.original.isActive ? 'Active' : 'Inactive'}
                    </StatusBadge>
                ),
            },
            ...(canEdit
                ? [
                      {
                          header: '',
                          id: 'actions',
                          cell: ({ row }) => (
                              <Button
                                  size="xs"
                                  disabled={busy}
                                  onClick={() =>
                                      void saveTier(row.original, { isActive: !row.original.isActive })
                                  }
                              >
                                  {row.original.isActive ? 'Deactivate' : 'Activate'}
                              </Button>
                          ),
                      } satisfies ColumnDef<ResellerTier>,
                  ]
                : []),
        ],
        // saveTier closes over company state; the button only toggles the row it is given.
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [busy, canEdit, productOptions, catalog.loading],
    )

    const addTier = async () => {
        if (!MONEY.test(draft.packageAmount) || !MONEY.test(draft.discountPct) || !MONEY.test(draft.rebatePct)) {
            setError('Amounts must be decimal text, for example 1488.00')
            return
        }
        setBusy(true)
        setError(null)
        try {
            await apiCreateResellerTier({ companyId, ...draft, code: draft.code.trim().toUpperCase() })
            setDraft({ code: '', name: '', packageAmount: '', discountPct: '', rebatePct: '' })
            setNotice('Tier added.')
            await tiers.mutate()
        } catch (err) {
            setError(getApiErrorMessage(err, 'Could not add the tier'))
        } finally {
            setBusy(false)
        }
    }

    return (
        <PageContainer>
            <PageHeader
                title="Reseller program"
                description="Turn registrations on, keep the package tiers, and set how recruiter rebates are earned. Paying a rebate out is still a finance step."
                breadcrumbs={crmResellerSettingsBreadcrumbs()}
            />
            {companyError ? <Alert showIcon type="danger" className="mb-4">{companyError}</Alert> : null}
            {error ? <Alert showIcon type="danger" className="mb-4">{error}</Alert> : null}
            {notice ? <Alert showIcon type="success" className="mb-4">{notice}</Alert> : null}
            {!permissionsLoading && !canEdit ? (
                <Alert showIcon type="info" className="mb-4">
                    You can view these settings. Changing them needs Update on Reseller Settings for your role (Super Admin Settings › Roles).
                </Alert>
            ) : null}
            <div className="mb-4 max-w-sm">
                <CrmSelect
                    options={companies.map((company) => ({
                        value: company.id,
                        label: company.code ? `${company.code} · ${company.name}` : company.name,
                    }))}
                    value={companyId}
                    placeholder="Company"
                    onChange={(value) => {
                        setCompanyId(value ?? '')
                        setNotice(null)
                        setError(null)
                    }}
                />
            </div>
            {companyId ? (
                <>
                    <AdaptiveCard className="mb-4" bodyClass="p-4">
                        <Checkbox
                            checked={Boolean(settings.data?.enabled)}
                            disabled={locked}
                            onChange={(checked) => void saveSettings({ enabled: Boolean(checked) })}
                        >
                            Accept new reseller registrations
                        </Checkbox>
                        <div className="mt-4 grid gap-3 md:grid-cols-2">
                            <div>
                                <p className="mb-1 text-sm">Rebate base</p>
                                <CrmSelect
                                    options={[
                                        { value: 'NET_PRODUCT', label: 'Net product total' },
                                        { value: 'INVOICE_TOTAL', label: 'Invoice total' },
                                    ]}
                                    value={settings.data?.rebateBase ?? 'NET_PRODUCT'}
                                    isDisabled={locked}
                                    onChange={(value) =>
                                        void saveSettings({
                                            rebateBase: value === 'INVOICE_TOTAL' ? 'INVOICE_TOTAL' : 'NET_PRODUCT',
                                        })
                                    }
                                />
                                <p className="mt-1 text-xs text-gray-500">
                                    Net product total is the merchandise after discounts, without shipping or tax.
                                </p>
                            </div>
                            <div>
                                <p className="mb-1 text-sm">Hold before payable (days)</p>
                                <Input
                                    type="number"
                                    value={holdDays}
                                    disabled={locked}
                                    onChange={(event) => setHoldDays(event.target.value)}
                                    onBlur={() => {
                                        const days = Number(holdDays)
                                        if (!Number.isInteger(days) || days < 0 || days > 3650) return
                                        if (days === settings.data?.rebateHoldDays) return
                                        void saveSettings({ rebateHoldDays: days })
                                    }}
                                />
                            </div>
                            <div>
                                <p className="mb-1 text-sm">Stop after months (blank = unlimited)</p>
                                <Input
                                    value={maxMonths}
                                    disabled={locked}
                                    onChange={(event) => setMaxMonths(event.target.value)}
                                    onBlur={() => {
                                        const raw = maxMonths.trim()
                                        const next = raw === '' ? null : Number(raw)
                                        if (next !== null && (!Number.isInteger(next) || next < 1)) return
                                        if (next === (settings.data?.rebateMaxMonths ?? null)) return
                                        void saveSettings({ rebateMaxMonths: next })
                                    }}
                                />
                            </div>
                            <div>
                                <p className="mb-1 text-sm">Stop after orders (blank = unlimited)</p>
                                <Input
                                    value={maxOrders}
                                    disabled={locked}
                                    onChange={(event) => setMaxOrders(event.target.value)}
                                    onBlur={() => {
                                        const raw = maxOrders.trim()
                                        const next = raw === '' ? null : Number(raw)
                                        if (next !== null && (!Number.isInteger(next) || next < 1)) return
                                        if (next === (settings.data?.rebateMaxOrders ?? null)) return
                                        void saveSettings({ rebateMaxOrders: next })
                                    }}
                                />
                            </div>
                        </div>
                        <div className="mt-3">
                            <Checkbox
                                checked={Boolean(settings.data?.packageEarnsRebate)}
                                disabled={locked}
                                onChange={(checked) => void saveSettings({ packageEarnsRebate: Boolean(checked) })}
                            >
                                Package and upgrade orders earn the recruiter a rebate
                            </Checkbox>
                            <p className="mt-1 text-xs text-gray-500">
                                Approving a registration or an upgrade creates a paid sales order for the tier&apos;s product. This decides whether that order earns the recruiter a rebate.
                            </p>
                        </div>
                    </AdaptiveCard>
                    <AdaptiveCard className="mb-4" bodyClass="p-4">
                        <h6 className="mb-1">Membership</h6>
                        <p className="mb-3 text-sm text-gray-500">
                            How long a reseller stays active. An expired reseller loses the discount and earns no new
                            rebates until reactivated, which starts a new term.
                        </p>
                        <div className="grid gap-3 md:grid-cols-2">
                            <div>
                                <p className="mb-1 text-sm">Membership rule</p>
                                <CrmSelect
                                    options={[
                                        { value: 'VOLUME_RENEWAL', label: 'Renew on purchase volume' },
                                        { value: 'FIXED_TERM', label: 'Fixed term, then expire' },
                                        { value: 'LIFETIME', label: 'Never expires' },
                                    ]}
                                    value={settings.data?.membershipMode ?? 'VOLUME_RENEWAL'}
                                    isDisabled={locked}
                                    onChange={(value) => {
                                        const mode = RESELLER_MEMBERSHIP_MODES.find((m) => m === value)
                                        if (mode) void saveSettings({ membershipMode: mode })
                                    }}
                                />
                            </div>
                            {settings.data?.membershipMode !== 'LIFETIME' ? (
                                <>
                                    <div>
                                        <p className="mb-1 text-sm">Term (months)</p>
                                        <Input
                                            type="number"
                                            value={termMonths}
                                            disabled={locked}
                                            onChange={(event) => setTermMonths(event.target.value)}
                                            onBlur={() => {
                                                const months = Number(termMonths)
                                                if (!Number.isInteger(months) || months < 1 || months > 120) return
                                                if (months === settings.data?.membershipTermMonths) return
                                                void saveSettings({ membershipTermMonths: months })
                                            }}
                                        />
                                        <p className="mt-1 text-xs text-gray-500">
                                            Applies to new and renewed terms. Current terms keep their end date.
                                        </p>
                                    </div>
                                    {settings.data?.membershipMode === 'VOLUME_RENEWAL' ? (
                                        <div>
                                            <p className="mb-1 text-sm">Minimum purchases per term (PHP)</p>
                                            <Input
                                                value={minPurchase}
                                                disabled={locked}
                                                onChange={(event) => setMinPurchase(event.target.value)}
                                                onBlur={() => {
                                                    const raw = minPurchase.trim()
                                                    if (!MONEY.test(raw)) return
                                                    if (Number(raw) === Number(settings.data?.renewalMinPurchase)) return
                                                    void saveSettings({ renewalMinPurchase: raw })
                                                }}
                                            />
                                            <p className="mt-1 text-xs text-gray-500">
                                                The reseller&apos;s own paid orders after discounts. Package and upgrade orders do not count. 0 renews everyone.
                                            </p>
                                        </div>
                                    ) : null}
                                    <div>
                                        <p className="mb-1 text-sm">Grace period (days)</p>
                                        <Input
                                            type="number"
                                            value={graceDays}
                                            disabled={locked}
                                            onChange={(event) => setGraceDays(event.target.value)}
                                            onBlur={() => {
                                                const days = Number(graceDays)
                                                if (!Number.isInteger(days) || days < 0 || days > 365) return
                                                if (days === settings.data?.renewalGraceDays) return
                                                void saveSettings({ renewalGraceDays: days })
                                            }}
                                        />
                                        <p className="mt-1 text-xs text-gray-500">
                                            Time after the term ends to reach the minimum before the reseller expires.
                                        </p>
                                    </div>
                                </>
                            ) : null}
                        </div>
                    </AdaptiveCard>
                    <AdaptiveCard className="mb-4">
                        <DataTable columns={columns} data={tiers.data ?? []} loading={tiers.isLoading} hidePagination />
                    </AdaptiveCard>
                    {canEdit ? (
                    <AdaptiveCard className="mb-4" bodyClass="p-4">
                        <h6 className="mb-3">New tier</h6>
                        <div className="grid gap-3 md:grid-cols-5">
                            <Input placeholder="Code" value={draft.code} onChange={(e) => setDraft((d) => ({ ...d, code: e.target.value }))} />
                            <Input placeholder="Name" value={draft.name} onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))} />
                            <Input placeholder="Amount" value={draft.packageAmount} onChange={(e) => setDraft((d) => ({ ...d, packageAmount: e.target.value }))} />
                            <Input placeholder="Discount %" value={draft.discountPct} onChange={(e) => setDraft((d) => ({ ...d, discountPct: e.target.value }))} />
                            <Input placeholder="Rebate %" value={draft.rebatePct} onChange={(e) => setDraft((d) => ({ ...d, rebatePct: e.target.value }))} />
                        </div>
                        <Button className="mt-3" size="sm" variant="solid" loading={busy} disabled={!draft.code || !draft.name} onClick={() => void addTier()}>
                            Add tier
                        </Button>
                    </AdaptiveCard>
                    ) : null}
                    <h6 className="mb-2">History</h6>
                    <AuditTrail
                        sourceKey={`reseller-settings:${companyId}`}
                        refreshToken={historyToken}
                        load={() => apiGetAuditTrail({ kind: 'reseller-settings', id: companyId, companyId })}
                    />
                </>
            ) : null}
        </PageContainer>
    )
}
