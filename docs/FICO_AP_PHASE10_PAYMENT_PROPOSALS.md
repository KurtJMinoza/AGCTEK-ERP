# FICO AP Phase 10 — Payment proposals and payment runs

Phase 10 adds a durable **payment proposal / payment run** layer on top of existing AP open items. A proposal is **not** a payment and must not create a journal entry during generate, submit, approve, reject, cancel, or expire.

## Ownership

| Concern | Owner |
| --- | --- |
| Proposal lifecycle, eligibility, reservation, convert orchestration | `FicoApPaymentProposalService` |
| Cash / bank disbursement journal + open-item allocation | Existing `FicoAccountsPayableService.postPayment` |
| Credit memo / advance netting journal | Existing `FicoAccountsPayableService.postClearing` |
| Journals | `FicoJournalService` only (via pay / clear) |

## Lifecycle

`DRAFT` → `GENERATED` → `UNDER_REVIEW` → `APPROVED` → `CONVERTED`

Also: `REJECTED`, `CANCELLED`, `EXPIRED` (reservations released).

Approval does **not** mark invoices paid and does **not** post.

## Reservation

`FicoApPaymentProposalLine.reservationStatus`:

- `RESERVED` — soft hold; does **not** reduce `openAmount`
- `RELEASED` — cancel / reject / expire / exclude
- `CONSUMED` — after successful convert

Partial unique index: at most one `RESERVED` row per `openItemId`. Convert revalidates remaining open amount and payment blocks before posting.

## Convert path

```text
APPROVED proposal
  → revalidate reserved lines
  → per supplier: postClearing (credits/advances) then postPayment (liabilities)
  → mark lines CONSUMED; proposal CONVERTED
```

Idempotency keys: `AP_PAYMENT_PROPOSAL:{proposalId}:CLR|PAY:{supplierId}`.

Cash discount may be calculated for display. Convert **fails closed** when discount &gt; 0 until payment-time `PURCHASE_DISCOUNT` G/L determination is wired into `postPayment`.

## API

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/fico/accounts-payable/payment-proposals/preview` | Legacy eligibility preview |
| GET | `/fico/accounts-payable/payment-proposals` | List durable runs |
| GET | `/fico/accounts-payable/payment-proposals/:id` | Summary + supplier/invoice drill-down |
| POST | `/fico/accounts-payable/payment-proposals` | Create (+ optional generate) |
| POST | `…/:id/generate` | Select, calculate, reserve |
| PUT | `…/:id/lines` | Include/exclude / amount override |
| POST | `…/:id/submit` \| `approve` \| `reject` \| `cancel` \| `expire` | Lifecycle |
| POST | `…/:id/convert` | Financial execution façade |

## UI

Accounts Payable workbench → **Payment proposals** tab (`ApPaymentRunPanel`). Manual single-supplier pay from Open items remains available and does not require a proposal.
