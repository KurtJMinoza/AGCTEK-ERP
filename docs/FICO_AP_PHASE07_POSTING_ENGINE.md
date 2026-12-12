# Phase 07 — Automatic Journal Entry Posting Engine (AP)

**Status:** Implemented by enhancing the existing FICO posting pipeline (no parallel journal engine).

## Ownership

| Concern | Owner |
| --- | --- |
| Inventory / GR valuation journals | `FicoJournalService.createFromAccountingEvent` via `accounting.entry.requested` |
| GR/IR open-item sync | `FicoGrIrOpenItemListener` + `FicoGrIrOpenItemService` |
| Matched MM supplier invoice → AP + GL | `FicoAccountsPayableService.postMatchedSupplierInvoice` |
| Non-PO / expense / credit / debit / advance / payment / clearing | `FicoAccountsPayableService` direct AP APIs |
| Event claim, idempotency, retry, dead-letter | `FicoAccountingEventProcessorService` |
| Monitoring + controlled retry UI | `/modules/fico/accounting-events` (+ AP workbench “Posting monitor”) |

## Pipeline

```text
Source domain action
 → durable MmAccountingEvent (idempotency key)
 → accounting.entry.requested
 → FicoAccountingConsumerService
 → FicoAccountingEventProcessorService (claim / classify / retry)
 → AP handler OR journal.createFromAccountingEvent
 → FicoJournalService.postAutomaticJournal (balanced lines, period checks)
 → AP open item + audit + source postingStatus=POSTED (atomic afterPersist)
```

## Accounting routes for matched MM invoices

| Condition | Debit offset | Notes |
| --- | --- | --- |
| `THREE_WAY` + GR allocations | GR/IR clearing (+ PPV when required) | Clears GR/IR open items |
| `TWO_WAY` / SERVICE / EXPENSE / ASSET / FREIGHT without GR | `PURCHASE_EXPENSE` | Never invents GR/IR |
| `THREE_WAY` PO-based without GR allocations | Rejected | Fail closed |

### 07.8 Service accrual policy (current)

There is **no** separate SERVICE_ACCEPTANCE accrual document in FICO yet. Until an acceptance/accrual open item exists and is linked for clearing, service / two-way invoices post **expense-only** (`PURCHASE_EXPENSE` Dr / AP Cr). Do **not** invent GR/IR clearing for that path.

Tax / withholding lines use effective-dated FICO tax codes (never hardcoded rates).
Automatic journal lines carry `branchId` / `costCenterId` (from invoice branch + PO line) through `FicoFinancialPostingEngine`.

## Idempotency

Persistent keys include company + source module/document + event type (and client keys for direct AP posts). Unique DB constraints + event claim prevent duplicate journals from retries or double-clicks.

## Monitoring

Administrators use Accounting Events for PENDING / PROCESSING / FAILED / DEAD_LETTER / CONSUMED, with controlled retry that resets MM `postingStatus` FAILED → PENDING only for eligible events. Failed automatic AP posting sets MM invoice `postingStatus=FAILED` and does not mark the invoice as financially posted.
