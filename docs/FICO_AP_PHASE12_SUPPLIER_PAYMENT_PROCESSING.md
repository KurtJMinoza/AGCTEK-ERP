# FICO AP Phase 12 — Supplier payment processing

Phase 12 extends the single AP payment engine (`FicoAccountsPayableService.postPayment`) with method-driven disbursement accounts, orthogonal execution / posting / bank-recon statuses, optional draft lifecycle, bank-clearing reconciliation via Treasury, authorized on-account excess, and a reprint-safe payment voucher PDF.

## Ownership

| Concern | Owner |
| --- | --- |
| Supplier payment create / post / reverse | `FicoAccountsPayableService` |
| Method → cash / clearing / bank account | `fico-ap-payment-method.policy` + `FicoTreasuryPaymentResolutionService` + determination |
| Clearing → main bank on statement match | `FicoTreasurySettlementService.matchApPaymentBankStatement` |
| Journals | `FicoJournalService` only |
| Voucher PDF (read-only) | `FicoApPaymentVoucherService` |

## Statuses (orthogonal)

| Dimension | Values |
| --- | --- |
| Execution | `DRAFT` → `PENDING_APPROVAL` → `APPROVED` → `EXECUTED` / `FAILED` / `CANCELLED` |
| Posting | `NOT_POSTED` → `PENDING` → `POSTED` / `FAILED` / `REVERSED` |
| Bank recon | `NOT_APPLICABLE` \| `PENDING_RECONCILIATION` \| `RECONCILED` |

**Approval does not execute or post.** Drafts use `PLANNED` allocations (do not reduce `openAmount`). Posting creates `CLEARED` allocations.

## Disbursement posting

- Cash / petty cash methods → credit cash (immediate); `bankReconStatus=NOT_APPLICABLE`
- Bank transfer / check / electronic → credit **outgoing bank clearing** when determination exists; `bankReconStatus=PENDING_RECONCILIATION`
- Statement match posts **Dr clearing / Cr main bank** once and marks `RECONCILED` — never a second AP allocation

## Overpayment

Allocations cannot exceed remaining open amount. Explicit `onAccountAmount` posts a supplier advance (DEBIT open item) on the same journal; never a negative invoice balance.

## Voucher

`GET /fico/accounts-payable/payments/:id/voucher?companyId=` — PDF, draft watermarked, reprint-safe (no post).
