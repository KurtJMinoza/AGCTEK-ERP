# FICO AP Phase 09 — Supplier open-item management

Phase 09 hardens the existing Accounts Payable open-item subledger. It does **not** introduce a second AP engine or merge GR/IR into supplier payables.

## Ownership

| Concern | Owner |
| --- | --- |
| Supplier liability / credit open items | FICO `FicoAccountsPayableService` + `FicoApOpenItem` |
| Payment / clearing allocations (history) | `FicoApPaymentAllocation`, `FicoApClearingAllocation` |
| Journals | `FicoJournalService` only |
| GR/IR clearing account | Separate — `FicoGrIrOpenItem` (Phase 08) |

## Direction (09.2)

Explicit `direction` on the open item:

| Document | Direction | Meaning |
| --- | --- | --- |
| Supplier invoice / debit adjustment / opening liability | `CREDIT` | Buyer owes supplier |
| Credit memo / advance | `DEBIT` | Supplier credit / prepaid |

Outgoing payments do **not** create a separate payment open item. They allocate against `CREDIT` items and reduce `openAmount`. Credit/advance netting uses clearing allocations.

## Lifecycle (09.3)

`OPEN` → `PARTIALLY_CLEARED` → `CLEARED` (fully cleared), or `REVERSED`.

Payment block (`paymentBlocked`) and overdue days are independent of clearing status.

## Outstanding balance (09.4)

Authoritative remaining amount:

```text
openAmount =
  originalAmount
  − Σ CLEARED payment allocations
  − Σ CLEARED clearing allocations (as debit or credit side)
  − Σ CLEARED residual transfers out (Phase 13)
```

Reversed allocations are excluded. After every pay / clear / reverse mutation, `openAmount` and status are recomputed from allocations (`syncOpenItemBalanceFromAllocations`). The stored `openAmount` is a transactional cache, never an independently editable field. Residual-item clearing closes the parent remainder onto a new residual open item (see Phase 13).

## Interface (09.5)

- API: `GET /fico/accounts-payable/open-items` with company, branch, supplier, currency, status (`ALL` or CSV), overdue, payment block, due/posting date ranges.
- Response enrichment: cleared/allocated amounts, signed outstanding, overdue days, SI reference, journal link, allocation timeline.
- UI: Accounts Payable workbench → **Open items** tab.

## Branch dimension

Optional `FicoApOpenItem.branchId` snapshot from the MM supplier invoice branch when posting a matched invoice.
