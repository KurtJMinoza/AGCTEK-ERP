# FICO AR Phase 09 — Accounting integrity and POS synchronization

## Goals

- One authoritative POS collection allocation path
- Consistent AR open-item directions
- Hard integrity guards before Phase 10 clearing expands settlement surface area

## 09.1 POS collection double-clearing

**Authoritative writer:** `FicoAccountsReceivableService.postPosCollection`

`FicoAccountingEventProcessor` must **not** call `applyPosCollectionToOpenItem` for `PosCollectionCompleted`. That helper is repair/backfill only and no-ops when a `FicoArPayment` already exists for the journal.

Controls:

- Payment idempotency key (`PosCollection:{collectionNumber}`)
- `FOR UPDATE` on target open items before allocation
- Re-validate available DEBIT open balance inside the journal `afterPersist` transaction
- Full clear stamps `clearingJournalEntryId` on the AR document
- Over-collection creates `UNAPPLIED_RECEIPT` as a **CREDIT** open item

Expected example: receivable ₱10,000 + POS collection ₱4,000 → outstanding ₱6,000; retries do not apply the ₱4,000 again.

## 09.2 Document directions

| Document type | Open-item direction |
| --- | --- |
| Customer invoice / POS charge / debit memo / marketplace receivable | DEBIT |
| Credit memo / unapplied receipt / advance / write-off credit | CREDIT |
| Customer payment | CREDIT settlement via payment allocations |

Manual `ADVANCE` posts to the `CUSTOMER_ADVANCE` liability (special G/L) so advances remain identifiable apart from ordinary AR.

Migration `20261201210000_ar_phase09_10_clearing_integrity` corrects still-open historical `UNAPPLIED_RECEIPT` / `ADVANCE` / `CREDIT_MEMO` / `WRITE_OFF` rows incorrectly stored as DEBIT. Posted journals are not rewritten.

## 09.3 Integrity rules

- No negative remaining open amounts
- No allocation beyond available balance
- No duplicate source postings (idempotency keys)
- No cross-company or cross-customer allocations
- Journals only via `FicoJournalService`
- Failed operations roll back with the automatic journal transaction
