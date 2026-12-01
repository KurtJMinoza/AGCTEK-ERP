import type { ArOpenItemRow } from '../../services/accountsReceivableService'

export const arAmount = (value: string | number | null | undefined) => {
    const n = Number(value)
    return Number.isFinite(n) ? n : 0
}

/** Customer receivable open items (invoices, charges, debit memos). */
export const isReceivableOpenItem = (item: ArOpenItemRow) =>
    item.direction === 'DEBIT' &&
    ['OPEN', 'PARTIALLY_CLEARED'].includes(item.status) &&
    arAmount(item.openAmount) > 0

/** Credit memos, advances, unapplied receipts available for clearing. */
export const isCustomerCreditOpenItem = (item: ArOpenItemRow) =>
    item.direction === 'CREDIT' &&
    ['OPEN', 'PARTIALLY_CLEARED'].includes(item.status) &&
    arAmount(item.openAmount) > 0
