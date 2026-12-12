# FICO AR Phase 14 — Collection proposals and monitoring

## Intent

Operational follow-up for incoming customer payments. **Not** an AP payment-run clone: proposals never disburse cash and never post journals.

## Ownership

| Concern | Owner |
| --- | --- |
| Proposal / follow-up | `FicoArCollectionProposal` / `FicoArCollectionProposalService` |
| Actual collection posting | Existing `postCollection` / `FicoArPayment` |
| Receivable balances | AR open items + journals only |

## Generate

Filters: company, customer, due date range, min overdue days, aging bucket, min outstanding amount, optional explicit open-item ids.

Creates one proposal per customer with lines for matched DEBIT open items (skips collection-blocked customers/items).

## Follow-up statuses

`PENDING` · `FOLLOWED_UP` · `PROMISED_PAYMENT` · `PARTIALLY_COLLECTED` · `COLLECTED` · `CANCELLED`

Record follow-up date, expected payment date, promised amount, remarks, assigned user, related invoices.

`PARTIALLY_COLLECTED` / `COLLECTED` are derived from CLEARED payment allocations against proposal lines after the proposal was created — not from manual balance edits.

## API

- `GET /fico/accounts-receivable/collection-proposals`
- `GET /fico/accounts-receivable/collection-proposals/:id`
- `POST /fico/accounts-receivable/collection-proposals/generate`
- `POST /fico/accounts-receivable/collection-proposals/:id`

Migration: `20261201240000_ar_phase13_14_customer_accounts_collection_proposals`.

## UI

AR workbench → **Collection proposals** tab.
