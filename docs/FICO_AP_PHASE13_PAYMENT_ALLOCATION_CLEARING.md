# FICO AP Phase 13 — Payment allocation and open-item clearing

Phase 13 enriches the **existing** payment-allocation and clearing engines. It does **not** introduce a third settlement engine and does **not** create a payment open item per disbursement.

## Ownership

| Concern | Owner |
| --- | --- |
| Payment → liability allocations | `FicoApPaymentAllocation` via `postPayment` |
| Credit/advance ↔ liability clearing | `FicoApClearingAllocation` via `postClearing` |
| Residual remainder transfer | `FicoApResidualTransfer` + residual `FicoApOpenItem` |
| Journals | `FicoJournalService` only |

## 13.1 Allocation model

Logical allocation snapshots on payment and clearing allocation rows:

- Allocation ID, company, supplier
- Payment open-item reference (`paymentId` + `openItemId`) or clearing debit/credit open-item pair
- Allocation amount, currency, company-currency amount, allocation date
- Clearing / payment document reference (parent)
- Allocation status (`PLANNED` \| `CLEARED` \| `REVERSED`)
- Allocation mode (`FULL` \| `PARTIAL` \| `RESIDUAL_ITEM`)
- Created by, residual open-item reference, reversal journal reference

## 13.2 Clearing methods

Supported:

| Method | Behavior |
| --- | --- |
| Full clearing | Amount equals remaining open → mode `FULL` |
| Partial allocation | Remainder stays on **same** open item |
| Residual-item clearing | Original closed; remainder moved to new `RESIDUAL` open item |
| Multiple invoice clearing | Multiple allocation rows on one payment / clearing |
| Credit memo / advance / on-account | Debit items net via clearing; on-account creates advance OI on payment |
| Clearing reset / reversal | Restores open amounts via reversed allocations + residual unwind |

**Partial vs residual:** partial leaves the original open; residual **must not** leave the full original open while also creating a duplicate residual liability. Residual amount is counted once via `FicoApResidualTransfer` in the open-amount formula.

## 13.3 Accounting behavior

- Allocating a **posted payment** to invoices does **not** create another Dr AP / Cr Bank journal — the payment journal already exists.
- Clearing between posted debit and credit open items posts the **clearing** document (recon-account transfer). It does **not** re-post bank.
- Extra monetary lines only when required (FX difference, settlement discount, authorized rounding) — existing payment discount / withholding paths.

## 13.4 Validation

Validated before allocate / clear:

- Same company and supplier (cross-company clearing prohibited)
- Same currency
- Remaining allocatable amount
- Open-item / payment posting status; payment-blocked items rejected
- Concurrent mutation via `FOR UPDATE` on open items
- Residual mode requires amount strictly less than remaining open

## 13.5 History and reversal

- `GET /fico/accounts-payable/open-items/:id/clearing-history` returns payments, clearings, residual transfers (including reversed).
- Clearing reset: `POST .../clearings/:id/reset` (audit `AP_CLEARING_RESET`).
- Clearing / payment reverse restores open balances from allocation status; **does not rewrite** historical journals (creates reversal JE only).
- Residual children with subsequent settlements block source reverse.

## Outstanding balance

```text
openAmount =
  originalAmount
  − Σ CLEARED payment allocations
  − Σ CLEARED clearing allocations
  − Σ CLEARED residual transfers out
```
