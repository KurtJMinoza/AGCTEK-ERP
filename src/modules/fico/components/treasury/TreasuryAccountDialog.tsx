'use client'

import { useEffect, useState } from 'react'
import Dialog from '@/components/ui/Dialog'
import Button from '@/components/ui/Button'
import Input from '@/components/ui/Input'
import Select from '@/components/ui/Select'
import { FormItem } from '@/components/ui/Form'
import Alert from '@/components/ui/Alert'
import {
    treasuryService,
    type TreasuryAccount,
} from '../../services/treasuryService'
import { ficoGlAccountService } from '../../services/ficoService'
import type { FicoGlAccount } from '../../types'

const ACCOUNT_KINDS = [
    'BANK',
    'CASH_ON_HAND',
    'BRANCH_CASH',
    'CASHIER_SETTLEMENT',
    'CARD_CLEARING',
    'EWALLET_CLEARING',
]

type Props = {
    companyId: string
    open: boolean
    account?: TreasuryAccount | null
    onClose: () => void
    onSuccess: () => void
}

const TreasuryAccountDialog = ({
    companyId,
    open,
    account,
    onClose,
    onSuccess,
}: Props) => {
    const [glAccounts, setGlAccounts] = useState<FicoGlAccount[]>([])
    const [loadingGlAccounts, setLoadingGlAccounts] = useState(false)
    const [accountCode, setAccountCode] = useState('')
    const [accountName, setAccountName] = useState('')
    const [accountKind, setAccountKind] = useState('BANK')
    const [glAccountId, setGlAccountId] = useState('')
    const [currencyCode, setCurrencyCode] = useState('PHP')
    const [loading, setLoading] = useState(false)
    const [error, setError] = useState('')
    const eligibleBankGlAccounts = glAccounts.filter((account) => {
        if (
            account.accountType !== 'ASSET' ||
            !account.allowAutomaticPosting ||
            account.isReconciliationAccount ||
            account.taxCategory
        ) {
            return false
        }
        return !/receivable|inventory|tax|cogs|cost.of.goods|wip|write.off/i.test(
            `${account.accountName} ${account.accountGroup?.code ?? ''} ${account.accountGroup?.name ?? ''}`,
        )
    })
    const availableGlAccounts =
        accountKind === 'BANK' ? eligibleBankGlAccounts : glAccounts
    const glAccountOptions = availableGlAccounts.map((account) => ({
        value: account.id,
        label: `${account.accountCode} — ${account.accountName} (${account.accountType})`,
    }))

    useEffect(() => {
        if (!open) return
        setAccountCode(account?.accountCode ?? '')
        setAccountName(account?.accountName ?? '')
        setAccountKind(account?.accountKind ?? 'BANK')
        setGlAccountId(account?.glAccount.id ?? '')
        setCurrencyCode(account?.currencyCode ?? 'PHP')
        setError('')
    }, [account, open])

    useEffect(() => {
        if (!open || !companyId) return
        let cancelled = false
        setLoadingGlAccounts(true)
        void ficoGlAccountService
            .listCompanyAssignments(companyId)
            .then((assignments) => {
                if (cancelled) return
                setGlAccounts(
                    assignments
                        .filter(
                            ({ postingEnabled, glAccount }) =>
                                postingEnabled &&
                                glAccount?.status === 'ACTIVE' &&
                                glAccount.isPostingAccount,
                        )
                        .map((assignment) => assignment.glAccount!),
                )
            })
            .catch(() => {
                if (!cancelled)
                    setError('Unable to load G/L accounts for this company.')
            })
            .finally(() => {
                if (!cancelled) setLoadingGlAccounts(false)
            })
        return () => {
            cancelled = true
        }
    }, [companyId, open])

    const reset = () => {
        setAccountCode('')
        setAccountName('')
        setAccountKind('BANK')
        setGlAccountId('')
        setCurrencyCode('PHP')
        setError('')
    }

    const submit = async () => {
        if (!accountCode.trim() || !accountName.trim() || !glAccountId.trim()) {
            setError('Account code, name, and G/L account are required.')
            return
        }
        setLoading(true)
        setError('')
        try {
            await treasuryService.saveAccount(
                {
                    companyId,
                    accountCode: accountCode.trim(),
                    accountName: accountName.trim(),
                    accountKind,
                    glAccountId: glAccountId.trim(),
                    currencyCode: currencyCode.trim().toUpperCase(),
                    status: account?.status ?? 'ACTIVE',
                    postingBlocked: account?.postingBlocked ?? false,
                    paymentMethodCode: account?.paymentMethodCode ?? null,
                    providerCode: account?.providerCode ?? null,
                    bankName: account?.bankName ?? null,
                    accountNumberMask: account?.accountNumberMask ?? null,
                },
                account?.id,
            )
            reset()
            onSuccess()
            onClose()
        } catch (e) {
            setError(e instanceof Error ? e.message : 'Save failed')
        } finally {
            setLoading(false)
        }
    }

    return (
        <Dialog
            isOpen={open}
            width={480}
            onClose={onClose}
            onRequestClose={onClose}
        >
            <h4 className="mb-1 text-lg font-semibold">
                {account ? 'Edit treasury account' : 'New treasury account'}
            </h4>
            <p className="mb-4 text-sm text-gray-500">
                Link a bank or clearing account to a posting G/L account. No
                payment credentials are stored.
            </p>
            {error ? (
                <Alert showIcon className="mb-4" type="danger">
                    {error}
                </Alert>
            ) : null}
            <div className="space-y-4">
                <FormItem label="Account code">
                    <Input
                        value={accountCode}
                        onChange={(e) => setAccountCode(e.target.value)}
                    />
                </FormItem>
                <FormItem label="Display name">
                    <Input
                        value={accountName}
                        onChange={(e) => setAccountName(e.target.value)}
                    />
                </FormItem>
                <FormItem label="Kind">
                    <Select
                        value={{ value: accountKind, label: accountKind }}
                        options={ACCOUNT_KINDS.map((k) => ({
                            value: k,
                            label: k,
                        }))}
                        onChange={(opt) => {
                            setAccountKind(
                                (opt as { value: string } | null)?.value ??
                                    'BANK',
                            )
                            setGlAccountId('')
                        }}
                    />
                </FormItem>
                <FormItem
                    label={
                        accountKind === 'BANK'
                            ? 'Bank G/L account'
                            : 'G/L account'
                    }
                >
                    <Select
                        isSearchable
                        isLoading={loadingGlAccounts}
                        placeholder={
                            accountKind === 'BANK'
                                ? 'Search eligible bank asset accounts'
                                : 'Search company G/L accounts'
                        }
                        options={glAccountOptions}
                        value={
                            glAccountOptions.find(
                                (option) => option.value === glAccountId,
                            ) ?? null
                        }
                        noOptionsMessage={() =>
                            accountKind === 'BANK'
                                ? 'No eligible bank asset accounts assigned to this company'
                                : 'No active posting G/L accounts assigned to this company'
                        }
                        onChange={(option) =>
                            setGlAccountId(
                                (option as { value: string } | null)?.value ??
                                    '',
                            )
                        }
                    />
                    {account &&
                    !glAccountOptions.some(
                        (option) => option.value === account.glAccount.id,
                    ) ? (
                        <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">
                            The current G/L link is not eligible for a bank
                            account. Select an active, posting-enabled asset
                            account to use it for marketplace payouts.
                        </p>
                    ) : null}
                </FormItem>
                <FormItem label="Currency">
                    <Input
                        value={currencyCode}
                        maxLength={3}
                        onChange={(e) =>
                            setCurrencyCode(e.target.value.toUpperCase())
                        }
                    />
                </FormItem>
            </div>
            <div className="mt-6 flex justify-end gap-2">
                <Button variant="plain" onClick={onClose}>
                    Cancel
                </Button>
                <Button
                    variant="solid"
                    loading={loading}
                    onClick={() => void submit()}
                >
                    {account ? 'Save changes' : 'Save account'}
                </Button>
            </div>
        </Dialog>
    )
}

export default TreasuryAccountDialog
