# FICO AR Phase 12 — Customer adjustments and reversals

## Ownership

| Concern | Owner |
| --- | --- |
| Customer identity | SD (`SdCustomer`) |
| Customer FI master / credit | FICO |
| Adjustment posting | Existing `FicoAccountsReceivableService.postAdjustment` |
| Reason catalog | `fico-ar-adjustment.policy.ts` |
| Account resolution | Centralized account determination (no hardcoded G/L or tax rates) |
| Attachments | `FicoArDocumentAttachment` / `FicoArDocumentAttachmentService` |
| Reversals | `reverseDocument` / `reversePayment` / `reverseClearing` via `FicoJournalService` |
| SD sales-return events | SD / existing accounting-event path (not duplicated here) |
| Physical inventory returns | MM (not AR adjustment) |

Do **not** introduce a parallel adjustment or reversal engine.

## Adjustment types

| Type | Open-item direction | Journal pattern (via determination keys) |
| --- | --- | --- |
| `CREDIT_MEMO` | CREDIT | Dr Sales returns / allowances (+ output tax adj) / Cr AR |
| `DEBIT_MEMO` | DEBIT | Dr AR / Cr revenue or adjustment (+ output tax) |
| `ADVANCE` | CREDIT (advance recon) | Dr Cash/Bank / Cr Customer advances |
| `WRITE_OFF` | CREDIT | Dr Allowance / bad debt expense / Cr AR — **requires `approvedBy`** |

Apply advances against invoices through Phase 10 clearing (Dr Customer advances / Cr AR when recon accounts differ). Same-recon clearings are subledger-only.

Each adjustment stores company, customer, type, optional original document reference, posting date, amount, reason code/detail, determination-driven accounts, optional tax, optional attachment, approval when required, and journal reference.

## Reversal engine

Controlled reversals for:

- Customer collections (`reversePayment`)
- FICO-owned AR documents (`reverseDocument`) — credit/debit memos, advances, write-offs, and other FICO-source docs
- Clearings (`reverseClearing`)
- SD/POS-generated documents are **blocked** in FICO; reverse through the owning source module

Every reversal:

- Requires a reason
- Validates the accounting period (journal path or posting validation for subledger-only)
- Rejects when active clearing / allocation dependencies remain
- Restores open-item balances from CLEARED settlements
- Generates a reversing journal only when a financial posting exists
- Preserves the original document (status → `REVERSED`, no hard delete)
- Is idempotent for already-reversed documents
- Recalculates customer credit exposure
- Writes accounting audit history

## Non-posting clearings

Same-reconciliation-account netting posts **no** G/L transfer (`FicoArClearing.journalEntryId` null). Reversing those clearings restores open items **without** creating an unnecessary reversing journal.

## API

- `GET /fico/accounts-receivable/adjustment-reasons?documentType=`
- `GET /fico/accounts-receivable/documents`
- `POST /fico/accounts-receivable/documents` (adjustments)
- `POST /fico/accounts-receivable/documents/:id/reverse`
- `GET|POST /fico/accounts-receivable/documents/:id/attachments`
- `GET /fico/accounts-receivable/documents/:documentId/attachments/:attachmentId/download`
- Existing: `POST payments/:id/reverse`, `POST clearings/:id/reverse`

Migration: `backend/prisma/migrations/20261201230000_ar_phase12_adjustments_reversals/`.

## UI

`ArAccountsReceivableWorkbench` — **Adjustments** tab + **New adjustment** dialog (reason catalog, tax, reference, approval, attachment) and reverse actions on FICO-owned adjustment documents; clearing reverse shows “Subledger only” when no journal exists.
