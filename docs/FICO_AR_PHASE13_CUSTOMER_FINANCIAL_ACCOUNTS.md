# FICO AR Phase 13 — Customer financial accounts

## Ownership

| Concern | Owner |
| --- | --- |
| Customer identity | SD (`SdCustomer`) |
| Company FI master | `FicoCustomerCompanyAccount` |
| Credit snapshot | `FicoArCreditProfile` via `recalculateCreditExposure` |
| Credit gate | `FicoArCreditCheckService` |

Do **not** create a parallel customer master.

## UI

`/modules/fico/accounts-receivable/customer-accounts`

List: customer code/name, company, recon account, payment terms, credit limit/exposure/available, outstanding/overdue, account status — with search, status filter, pagination, and detail navigation.

Detail settings (authorized update): recon account, payment terms, credit limit, credit block, posting block, collection block, account status. Outstanding balances are display-only from open items / credit profile.

## API

- `GET /fico/accounts-receivable/customer-accounts`
- `GET /fico/accounts-receivable/customer-accounts/:customerId`
- `PUT /fico/accounts-receivable/customer-accounts/:customerId` (existing; now audits + recalculates exposure)

## Credit exposure sync

`recalculateCreditExposure` (called after invoice/POS/collection/adjustment/clearing/reversal paths and after FI settings upsert):

1. Sum DEBIT open items (`OPEN` / `PARTIALLY_CLEARED`)
2. Subtract CREDIT open items (memos / advances / unapplied / write-off credits)
3. Add uninvoiced confirmed SD credit commitments **not** already linked to a posted AR document (`sourceSalesOrderId` / invoice→order), so a commitment does not double-count once it becomes a receivable

Users cannot manually overwrite accounting balances.
