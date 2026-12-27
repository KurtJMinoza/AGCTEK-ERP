'use client'

import Link from 'next/link'
import { useCallback, useMemo, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import type { ColumnDef } from '@tanstack/react-table'
import { HiOutlineCog } from 'react-icons/hi'
import Alert from '@/components/ui/Alert'
import Button from '@/components/ui/Button'
import Input from '@/components/ui/Input'
import Tabs from '@/components/ui/Tabs'
import AdaptiveCard from '@/components/shared/AdaptiveCard'
import DataTable from '@/components/shared/DataTable'
import PageContainer from '@/components/shared/PageContainer'
import PageHeader from '@/components/shared/PageHeader'
import StatusBadge from '@/components/shared/StatusBadge'
import usePermissions from '@/utils/hooks/usePermissions'
import type { Customer } from '@/modules/sd/services/customerMasterService'
import CrmSelect from '../components/CrmSelect'
import { useCrmCustomers } from '../hooks/useCrmCustomers'
import ResellersPage, { type ResellerCreateAction } from './Resellers'
import { crmPageBreadcrumbs } from '../utils/breadcrumbs'
import { crmTone, formatEnumLabel } from '../utils/format'

const { TabList, TabNav, TabContent } = Tabs

const statusFilterOptions = [
    { value: '', label: 'All statuses' },
    { value: 'ACTIVE', label: 'Active' },
    { value: 'BLOCKED', label: 'Blocked' },
]

export default function CustomersPage() {
    const router = useRouter()
    const searchParams = useSearchParams()
    const { can, loading: permissionsLoading } = usePermissions()
    const canResellers = can('crm.resellers', 'read')
    const canResellerSettings = can('crm.reseller-settings', 'read')
    const requestedResellers = searchParams.get('tab') === 'resellers'
    const showResellerTab = canResellers || (permissionsLoading && requestedResellers)
    const tab = requestedResellers && showResellerTab ? 'resellers' : 'customers'
    const [createRegistration, setCreateRegistration] = useState<ResellerCreateAction | null>(null)
    const onCreateAction = useCallback((action: ResellerCreateAction | null) => {
        setCreateRegistration(action)
    }, [])

    const selectTab = (value: string) => {
        const next = new URLSearchParams(searchParams.toString())
        if (value === 'resellers') next.set('tab', 'resellers')
        else next.delete('tab')
        const query = next.toString()
        router.replace(query ? `/crm/customers?${query}` : '/crm/customers', { scroll: false })
    }

    return (
        <PageContainer>
            <PageHeader
                title="Customers"
                description={
                    tab === 'resellers'
                        ? 'Applications to join the reseller program. Discount and rebate are recorded here and applied later.'
                        : 'Customer master is maintained in Sales & Distribution. Open a customer for the CRM 360° view.'
                }
                breadcrumbs={crmPageBreadcrumbs('/crm/customers')}
                actions={
                    tab === 'resellers' && (canResellerSettings || createRegistration?.visible) ? (
                        <div className="flex flex-wrap gap-2">
                            {canResellerSettings ? (
                                <Link href="/crm/settings/resellers">
                                    <Button variant="plain" icon={<HiOutlineCog />}>
                                        Settings
                                    </Button>
                                </Link>
                            ) : null}
                            {createRegistration?.visible ? (
                                <Button
                                    variant="solid"
                                    disabled={createRegistration.disabled}
                                    onClick={createRegistration.open}
                                >
                                    New registration
                                </Button>
                            ) : null}
                        </div>
                    ) : null
                }
            />

            {showResellerTab ? (
                <Tabs value={tab} onChange={selectTab}>
                    <TabList className="mb-4">
                        <TabNav value="customers">Customers</TabNav>
                        <TabNav value="resellers">Resellers</TabNav>
                    </TabList>
                    <TabContent value="customers">
                        <CustomerList />
                    </TabContent>
                    <TabContent value="resellers">
                        <ResellersPage onCreateAction={onCreateAction} />
                    </TabContent>
                </Tabs>
            ) : (
                <CustomerList />
            )}
        </PageContainer>
    )
}

function CustomerList() {
    const { customers, loading, error, params, setParams } = useCrmCustomers()
    const [page, setPage] = useState(1)
    const [pageSize, setPageSize] = useState(10)
    const pageCount = Math.max(1, Math.ceil(customers.length / pageSize) || 1)
    const currentPage = Math.min(page, pageCount)
    const rows = useMemo(() => {
        const start = (currentPage - 1) * pageSize
        return customers.slice(start, start + pageSize)
    }, [customers, currentPage, pageSize])

    const columns = useMemo<ColumnDef<Customer>[]>(
        () => [
            {
                header: 'Customer',
                cell: ({ row }) => (
                    <Link
                        href={`/crm/customers/${row.original.id}`}
                        className="block hover:text-primary"
                    >
                        <span className="font-medium">{row.original.companyName}</span>
                        <span className="block text-xs text-gray-500">
                            {row.original.customerNumber}
                        </span>
                    </Link>
                ),
            },
            {
                header: 'Contact',
                cell: ({ row }) => (
                    <div className="text-sm">
                        <p>{row.original.contactName}</p>
                        <p className="text-xs text-gray-500">{row.original.email}</p>
                    </div>
                ),
            },
            {
                header: 'Phone',
                cell: ({ row }) => row.original.phone || '—',
            },
            {
                header: 'Status',
                cell: ({ row }) => (
                    <StatusBadge tone={crmTone(row.original.status)}>
                        {formatEnumLabel(row.original.status)}
                    </StatusBadge>
                ),
            },
        ],
        [],
    )

    return (
        <>
            {error ? (
                <Alert showIcon type="danger" className="mb-4" title="API error">
                    {error}
                </Alert>
            ) : null}

            <AdaptiveCard className="mb-4">
                <div className="flex flex-col gap-3 md:flex-row md:items-center">
                    <Input
                        className="md:max-w-xs"
                        placeholder="Search number, company, contact, email…"
                        value={params.search ?? ''}
                        onChange={(e) => {
                            setPage(1)
                            setParams((current) => ({ ...current, search: e.target.value }))
                        }}
                    />
                    <CrmSelect
                        className="md:w-48"
                        options={statusFilterOptions}
                        value={params.status ?? ''}
                        onChange={(value) => {
                            setPage(1)
                            setParams((current) => ({
                                ...current,
                                status: (value || undefined) as Customer['status'] | undefined,
                            }))
                        }}
                    />
                </div>
            </AdaptiveCard>

            <AdaptiveCard>
                <DataTable
                    columns={columns}
                    data={rows}
                    loading={loading}
                    noData={!loading && customers.length === 0}
                    pagingData={{
                        total: customers.length,
                        pageIndex: currentPage,
                        pageSize,
                    }}
                    onPaginationChange={setPage}
                    onSelectChange={(nextSize) => {
                        setPage(1)
                        setPageSize(nextSize)
                    }}
                    getRowId={(row) => row.id}
                />
            </AdaptiveCard>
        </>
    )
}
