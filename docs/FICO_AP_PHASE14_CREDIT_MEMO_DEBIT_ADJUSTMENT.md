# FICO AP Phase 14 — Supplier credit memos and debit adjustments

Phase 14 hardens the **existing** `postAdjustment` → `postStandaloneApDocument` path. Posted supplier invoices are never edited; adjustments create new AP documents and open items.

## Ownership

| Concern | Owner |
| --- | --- |
| Credit memo / debit adjustment posting | `FicoAccountsPayableService` |
| Reason catalog / offset routing | `fico-ap-adjustment.policy.ts` |
| Journals | `FicoJournalService` only |
| Inventory reduction on returns | MM supplier return + inventory posting (already done) |
| GR/IR quantity/subledger on returns | `FicoGrIrOpenItemService.applySupplierReturnLine` |
| Supporting docs | `FicoApDocumentAttachment` |

## 14.1 Credit memo (reduce payable)

`documentType = CREDIT_MEMO` · open-item direction `DEBIT`

| Reason | Offset route | Typical keys |
| --- | --- | --- |
| RETURNED_GOODS | GRIR | `GR_IR` (never inventory) |
| OVERBILLING / PRICE_CORRECTION / SERVICE_CANCELLATION | EXPENSE | `PURCHASE_EXPENSE` → fallbacks |
| SUPPLIER_DISCOUNT | DISCOUNT | `PURCHASE_DISCOUNT` → fallbacks |
| TAX_CORRECTION | TAX | tax G/L / `NONRECOVERABLE_TAX` |
| OTHER | OTHER | `AP_ADJUSTMENT` → fallbacks |

Example (ex-tax PHP 5,000): **Dr AP 5,000 / Cr Expense (or GR/IR) 5,000**.

`memoOrigin`:

- `SUPPLIER_CREDIT_MEMO` — supplier-issued credit
- `BUYER_DEBIT_MEMO` — buyer request to reduce liability (**same economics as CM**, not a payable increase)

## 14.2 Returned goods

1. MM posts supplier return → inventory credited / reduced already; GR/IR subledger adjusted.
2. AP credit memo posts **Dr AP / Cr GR/IR** only.
3. **Do not** credit inventory again on the credit memo.

Requires posted `supplierReturnId`.

## 14.3 Debit adjustment (increase payable)

`documentType = DEBIT_ADJUSTMENT` · `memoOrigin = SUPPLIER_ADDITIONAL_CHARGE` · reason `ADDITIONAL_CHARGE`

Example: **Dr Expense 5,000 / Cr AP 5,000**.

Buyer debit memos that *reduce* liability must use `CREDIT_MEMO` + `BUYER_DEBIT_MEMO` — never `DEBIT_ADJUSTMENT`.

## 14.4 Controls

Required for CM/DA:

- Supplier, reason code, amount, posting date
- Original invoice (`referencedDocumentId`) when catalog requires it
- Supplier return when `RETURNED_GOODS`
- Detail reason when catalog requires it
- Tax treatment via optional `taxCodeId` / `taxAmount`
- Accounting preview: `POST /fico/accounts-payable/documents/preview`
- Journal entry reference on post
- Attachments after post: `/documents/:id/attachments`
- Eligible amount on referenced invoice:  
  `original.liabilityAmount − Σ posted CM liability on same reference`  
  Exceeding requires `overrideEligible` + different approver + reason

## APIs

- `GET /adjustment-reasons?documentType=`
- `POST /documents/preview`
- `POST /documents` (post)
- `GET|POST /documents/:id/attachments`
