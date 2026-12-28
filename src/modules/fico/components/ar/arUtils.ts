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

/** Marketplace AR is cleared only by the marketplace payout workflow. */
export const isMarketplaceReceivableOpenItem = (item: ArOpenItemRow) =>
    isReceivableOpenItem(item) && item.itemType === 'MARKETPLACE_RECEIVABLE'

/** Receivables eligible for ordinary customer collections and AR clearing. */
export const isOrdinaryReceivableOpenItem = (item: ArOpenItemRow) =>
    isReceivableOpenItem(item) && item.itemType !== 'MARKETPLACE_RECEIVABLE'

/** Credit memos, advances, unapplied receipts available for clearing. */
export const isCustomerCreditOpenItem = (item: ArOpenItemRow) =>
    item.direction === 'CREDIT' &&
    ['OPEN', 'PARTIALLY_CLEARED'].includes(item.status) &&
    arAmount(item.openAmount) > 0

export const customerDisplayName = (row: Pick<ArOpenItemRow, 'customer' | 'customerId'>) => {
    const c = row.customer
    if (!c) return row.customerId
    const contact = c.contactName?.trim()
    const company = c.companyName?.trim()
    if (contact && company && contact !== company) return contact
    return contact || company || c.customerNumber
}
