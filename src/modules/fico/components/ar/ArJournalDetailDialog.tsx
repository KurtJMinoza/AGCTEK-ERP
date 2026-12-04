'use client'

import { useEffect, useState } from 'react'
import Alert from '@/components/ui/Alert'
import Button from '@/components/ui/Button'
import Dialog from '@/components/ui/Dialog'
import Skeleton from '@/components/ui/Skeleton'
import { notifyError } from '../FicoCompanySelect'
import JournalEntryDetailView from '../journal/JournalEntryDetailView'
import { ficoJournalService } from '../../services/ficoService'
import type { FicoAuditEntry, FicoJournalEntryDetail } from '../../types'

const LEGACY_APPROVAL_ACTIONS = new Set([
    'JOURNAL_SUBMIT',
    'JOURNAL_APPROVE',
    'JOURNAL_REJECT',
    'JOURNAL_RESUBMIT',
])

type Props = {
    companyId: string
    journalId: string | null
    open: boolean
    onClose: () => void
}

export default function ArJournalDetailDialog({
    companyId,
    journalId,
    open,
    onClose,
}: Props) {
    const [entry, setEntry] = useState<FicoJournalEntryDetail | null>(null)
    const [audit, setAudit] = useState<FicoAuditEntry[]>([])
    const [loading, setLoading] = useState(false)
    const [error, setError] = useState('')

    useEffect(() => {
        if (!open || !journalId || !companyId) return

        let cancelled = false
        queueMicrotask(() => {
            if (cancelled) return
            setLoading(true)
            setEntry(null)
            setAudit([])
            setError('')
        })

        Promise.all([
            ficoJournalService.get(journalId, companyId),
            ficoJournalService.approvalHistory(journalId, companyId),
        ])
            .then(([detail, history]) => {
                if (cancelled) return
                setEntry(detail)
                setAudit(
                    history.filter(
                        (item) => !LEGACY_APPROVAL_ACTIONS.has(item.action),
                    ),
                )
            })
            .catch((loadError) => {
                if (cancelled) return
                setError(
                    loadError instanceof Error
                        ? loadError.message
                        : 'Unable to load the journal entry.',
                )
                notifyError(loadError, 'Unable to load the journal entry.')
            })
            .finally(() => {
                if (!cancelled) setLoading(false)
            })

        return () => {
            cancelled = true
        }
    }, [companyId, journalId, open])

    return (
        <Dialog
            isOpen={open}
            width={1120}
            onClose={onClose}
            onRequestClose={onClose}
        >
            <div className="flex min-h-0 flex-col">
                <div className="border-b border-gray-100 pb-4 pr-10 dark:border-gray-800">
                    <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-primary">
                        General ledger
                    </p>
                    <h4 className="mt-1 text-xl font-semibold text-gray-900 dark:text-gray-100">
                        {entry?.documentNumber ?? 'Journal entry'}
                    </h4>
                    <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
                        Read-only posting detail linked to this receivable open item.
                    </p>
                </div>

                <div className="max-h-[calc(100dvh-7rem)] overflow-y-auto py-4 pr-1">
                    {error ? (
                        <Alert showIcon type="danger" className="mb-4">
                            {error}
                        </Alert>
                    ) : null}

                    {loading ? (
                        <div className="space-y-3">
                            <Skeleton className="h-24 w-full" />
                            <Skeleton className="h-56 w-full" />
                        </div>
                    ) : entry ? (
                        <JournalEntryDetailView
                            entry={entry}
                            companyLabel={entry.company?.name ?? entry.company?.code}
                            audit={audit}
                        />
                    ) : !error ? (
                        <p className="py-10 text-center text-sm text-gray-500">
                            Select a journal entry to view its posting detail.
                        </p>
                    ) : null}
                </div>

                <div className="flex justify-end border-t border-gray-100 pt-3 dark:border-gray-800">
                    <Button size="sm" variant="plain" onClick={onClose}>
                        Close
                    </Button>
                </div>
            </div>
        </Dialog>
    )
}
