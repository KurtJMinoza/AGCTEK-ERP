# FICO Phase 07 — Accounts Receivable

## Database (Prisma)

- `FicoCustomerCompanyAccount` — company-scoped customer financial master (recon account, terms, credit limit).
- `FicoArCreditProfile` — exposure/limit snapshots (recalculated from open items).
- `FicoArDocument` / `FicoArDocumentLine` — immutable AR source documents.
- `FicoArOpenItem` — authoritative aging and allocation balances.
- `FicoArPayment` / `FicoArPaymentAllocation` — collections (incl. unallocated remainder).
- `FicoArClearing` / `FicoArClearingLine` — credit/advance netting (Phase 10 write path live).
- `FicoArDocumentAttachment` — adjustment supporting documents (Phase 12).
- `FicoJournalEntry.customerId` — partner link for AR journals.

Migration: `backend/prisma/migrations/20261130120000_fico_phase07_accounts_receivable/`.
See also Phase 09–14: `docs/FICO_AR_PHASE09_POS_SYNC_INTEGRITY.md`, `docs/FICO_AR_PHASE10_CUSTOMER_OPEN_ITEM_CLEARING.md`, `docs/FICO_AR_PHASE11_CUSTOMER_COLLECTIONS_WORKBENCH.md`, `docs/FICO_AR_PHASE12_CUSTOMER_ADJUSTMENTS_REVERSALS.md`, `docs/FICO_AR_PHASE13_CUSTOMER_FINANCIAL_ACCOUNTS.md`, `docs/FICO_AR_PHASE14_COLLECTION_PROPOSALS.md`.

## SD / POS integration

| Event | Behavior |
| --- | --- |
| `PosSaleCompleted` | If `outstandingBalance > 0`: revenue journal + AR document/open item for outstanding only. If zero: existing journal-only path (no stray receivable). |
| `PosCollectionCompleted` | Collection journal + payment allocations; over-collection → `UNAPPLIED_RECEIPT` open item. |
| `SdSalesInvoicePosted` | Issued unpaid `SdSalesInvoice` → Dr AR / Cr revenue + document lines + open item (`FicoArSalesInvoiceListener` on POD issue). |

## API (`/api/v1/fico/accounts-receivable`)

- `GET dashboard`, `open-items`, `aging`, `reconciliation`, `payments`, `collection-reference`, `clearings`, `open-items/:id/clearing-history`, `documents`, `adjustment-reasons`, `customer-accounts`, `collection-proposals`
- `POST collections`, `payments/:id/reverse`, `documents` (credit/debit memo, advance, write-off), `documents/:id/reverse`, `clearings`, `clearings/:id/reverse`, `collection-proposals/generate`
- `PUT customer-accounts/:customerId`
- See Phase 11–14 docs for collections, adjustments, customer FI accounts, and collection proposals

Permission: `fico.accounts-receivable`.

## UI

`/modules/fico/accounts-receivable` — overview KPIs, open items, collections, collection proposals, clearings, adjustments, aging, reconciliation.  
`/modules/fico/accounts-receivable/customer-accounts` — customer FI master.

## Follow-ups

- Customer statements / audit parity with AP supplier accounts, residual-item mode parity with AP Phase 13, full tax lines on SD invoice posting.