'use client'

import { useMemo } from 'react'
import { type ColumnDef } from '@/components/shared/DataTable'
import RefCrudPage from '@/modules/mm/material-master/components/RefCrudPage'
import type { RefCrudField } from '@/modules/mm/material-master/components/RefCrudPage'
import { paymentTermsService } from '../services/paymentTermsService'
import type { PaymentTerms } from '../types'
import {
    SmCodeNameCell,
    SmPaymentDiscountCell,
    SmPlainCell,
} from '../components/SupplierTableCells'
import { supplierRefCrudTableDefaults } from '../utils/supplierPageUi'

const ROUTE_PATH = '/modules/mm/supplier-management/payment-terms'

const fields: RefCrudField[] = [
    {
        key: 'code',
        label: 'Code',
        autoGenerate: true,
        autoGenerateHint: 'Auto-generated (e.g. PT-000001)',
    },
    {
        key: 'name',
        label: 'Name',
        required: true,
        placeholder: 'e.g. Net 30, Due on Receipt, 2/10 Net 30',
    },
    {
        key: 'description',
        label: 'Description',
        placeholder: 'e.g. Payment due within 30 days of invoice date',
    },
    {
        key: 'kind',
        label: 'Kind',
        type: 'select',
        options: [
            { value: 'IMMEDIATE', label: 'Immediate' },
            { value: 'COD', label: 'Cash on delivery' },
            { value: 'NET', label: 'Net days' },
            { value: 'CUSTOM', label: 'Custom' },
            { value: 'INSTALLMENT', label: 'Installment' },
        ],
        helpText: 'Catalog classification for reporting and validation.',
    },
    {
        key: 'baselineMethod',
        label: 'Baseline method',
        type: 'select',
        options: [
            { value: 'INVOICE_DATE', label: 'Invoice date' },
            { value: 'GOODS_RECEIPT_DATE', label: 'Goods receipt date' },
            { value: 'POSTING_DATE', label: 'Posting date' },
            { value: 'CONTRACTUAL', label: 'Contractual / explicit' },
        ],
        helpText: 'Date used as the start of the credit period.',
    },
    {
        key: 'calendarRule',
        label: 'Calendar rule',
        type: 'select',
        options: [
            { value: 'NET_DAYS', label: 'Net days' },
            { value: 'END_OF_MONTH', label: 'End of month' },
        ],
    },
    {
        key: 'dueDays',
        label: 'Credit days',
        required: true,
        type: 'number',
        placeholder: 'e.g. 30',
        helpText: 'Number of days after the baseline when payment is due.',
    },
    {
        key: 'discountDays',
        label: 'Discount days',
        type: 'number',
        placeholder: 'e.g. 10',
        helpText: 'Optional early-payment window.',
    },
    {
        key: 'discountPercent',
        label: 'Discount %',
        type: 'number',
        placeholder: 'e.g. 2',
        helpText: 'Optional discount percent if paid within the discount days.',
    },
    {
        key: 'effectiveFrom',
        label: 'Effective from',
        placeholder: 'YYYY-MM-DD',
        helpText: 'Optional validity start date.',
    },
    {
        key: 'effectiveTo',
        label: 'Effective to',
        placeholder: 'YYYY-MM-DD',
        helpText: 'Optional validity end date.',
    },
    {
        key: 'isActive',
        label: 'Active',
        type: 'select',
        options: [
            { value: 'true', label: 'Active' },
            { value: 'false', label: 'Inactive' },
        ],
    },
]

const PaymentTermsPage = () => {
    const columns = useMemo<ColumnDef<PaymentTerms>[]>(
        () => [
            {
                header: 'Terms',
                accessorKey: 'code',
                size: 260,
                cell: ({ row }) => (
                    <SmCodeNameCell
                        code={row.original.code}
                        name={row.original.name}
                        description={row.original.description}
                    />
                ),
            },
            {
                header: 'Kind',
                accessorKey: 'kind',
                size: 110,
                cell: ({ row }) => (
                    <SmPlainCell>{row.original.kind ?? 'CUSTOM'}</SmPlainCell>
                ),
            },
            {
                header: 'Baseline',
                accessorKey: 'baselineMethod',
                size: 140,
                cell: ({ row }) => (
                    <SmPlainCell>
                        {row.original.baselineMethod ?? 'INVOICE_DATE'}
                    </SmPlainCell>
                ),
            },
            {
                header: 'Due',
                accessorKey: 'dueDays',
                size: 90,
                cell: ({ row }) => (
                    <SmPlainCell mono>{row.original.dueDays}</SmPlainCell>
                ),
            },
            {
                header: 'Discount',
                id: 'discount',
                size: 140,
                cell: ({ row }) => (
                    <SmPaymentDiscountCell
                        discountDays={row.original.discountDays}
                        discountPercent={row.original.discountPercent}
                        dueDays={row.original.dueDays}
                    />
                ),
            },
        ],
        [],
    )

    return (
        <RefCrudPage<PaymentTerms>
            routePath={ROUTE_PATH}
            title="Payment Terms"
            description="Central payment-term master used by purchasing and Accounts Payable due-date calculation."
            fields={fields}
            columns={columns}
            fetchAll={paymentTermsService.list}
            createItem={async (data) =>
                paymentTermsService.create({
                    ...data,
                    isActive:
                        data.isActive === undefined
                            ? undefined
                            : String(data.isActive) !== 'false',
                })
            }
            updateItem={async (id, data) =>
                paymentTermsService.update(id, {
                    ...data,
                    isActive:
                        data.isActive === undefined
                            ? undefined
                            : String(data.isActive) !== 'false',
                })
            }
            deleteItem={paymentTermsService.delete}
            getItemLabel={(item) => `${item.code} — ${item.name}`}
            {...supplierRefCrudTableDefaults}
            tableMobile={{
                title: (row) => row.code,
                subtitle: (row) => row.name,
                fields: [
                    { label: 'Kind', value: (row) => String(row.kind ?? 'CUSTOM') },
                    { label: 'Due days', value: (row) => String(row.dueDays) },
                    {
                        label: 'Discount',
                        value: (row) =>
                            row.discountDays
                                ? `${row.discountPercent}% / ${row.discountDays}d`
                                : '—',
                    },
                ],
            }}
        />
    )
}

export default PaymentTermsPage
