# FICO AR Phase 11 — Customer collections workbench

## Ownership

| Concern | Owner |
| --- | --- |
| Collection posting | Existing `FicoAccountsReceivableService.postCollection` / `postCustomerCollection` |
| Payment + allocations | `FicoArPayment` / `FicoArPaymentAllocation` |
| Unapplied remainder | `UNAPPLIED_RECEIPT` CREDIT open item (same AR recon) |
| Journals | `FicoJournalService` only (`AR_COLLECTION`) |
| Attachments | `FicoArPaymentAttachment` |

Do **not** introduce a second collection engine.

## Journal

Customer collection of amount T:

| Account | Debit | Credit |
| --- | --- | --- |
| Cash / Bank (method determination or override) | T | — |
| Accounts Receivable | — | T |

Invoice allocations reduce DEBIT open items once via payment allocations. Any unallocated remainder creates a CREDIT `UNAPPLIED_RECEIPT` available for Phase 10 clearing. Open-item balances are derived from CLEARED payment allocations + CLEARED clearing lines (no double reduction).

## API

- `GET /fico/accounts-receivable/collection-reference`
- `GET /fico/accounts-receivable/payments`
- `GET /fico/accounts-receivable/payments/:id`
- `POST /fico/accounts-receivable/collections` (existing; extended fields)
- `POST /fico/accounts-receivable/payments/:id/reverse`
- `GET|POST /fico/accounts-receivable/payments/:id/attachments`

Extended collection fields: `postingDate`, `remarks`, `treasuryAccountId`, optional `attachment`.

## UI

`ArAccountsReceivableWorkbench` — Record collection dialog with customer, dates, payment method, treasury/bank account, amount, reference, remarks, attachment, invoice allocation grid (oldest-due-first suggestion), live allocation summary, Collections tab with detail/reverse/journal navigation.
