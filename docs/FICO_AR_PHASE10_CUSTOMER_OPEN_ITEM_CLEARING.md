# FICO AR Phase 10 — Customer open-item clearing

## Ownership

| Concern | Owner |
| --- | --- |
| Customer identity | SD (`SdCustomer`) |
| Customer FI master / credit | FICO |
| Open-item clearing write path | `FicoAccountsReceivableService.postClearing` |
| Clearing lines | `FicoArClearing` / `FicoArClearingLine` |
| Journals | `FicoJournalService` only (`AR_CLEARING` / `AR_REVERSAL`) |

## Supported netting

- Invoice ↔ credit memo
- Invoice ↔ unapplied receipt
- Invoice ↔ advance (liability → AR transfer when recon accounts differ)
- Invoice ↔ eligible credit adjustments (write-off credit open items)
- Multiple debit/credit pairs on one clearing
- Full and partial clearing

## Accounting

Clearing posts:

- **Dr** credit open-item reconciliation account (CM / advance / unapplied)
- **Cr** debit open-item reconciliation account (invoice receivable)

Same-recon pairs are **subledger-only** (no G/L journal; `journalEntryId` null). Reversing them restores open items without minting a reversing journal. Different recon (advance liability vs AR) posts the transfer automatically.

## Status

Open-item status is derived from remaining balance after CLEARED payment allocations and CLEARED clearing lines:

- `OPEN`
- `PARTIALLY_CLEARED`
- `CLEARED`

Clearing document status `REVERSED` is separate from open-item status.

## API

- `POST /fico/accounts-receivable/clearings`
- `POST /fico/accounts-receivable/clearings/:id/reverse`
- `GET /fico/accounts-receivable/clearings`
- `GET /fico/accounts-receivable/open-items/:id/clearing-history`

## UI

`ArAccountsReceivableWorkbench` — Clear action on open items, Clearings tab with customer picker, invoice/credit selection, remaining-balance preview, history dialog, and reverse with `fico.accounts-receivable` update permission (mirrors AP clearing UX, AR labels).
