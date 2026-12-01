# Phase 00 — Existing Accounts Payable System Audit

**Date:** 2026-12-01
**Scope:** As-is AP implementation in `backend/src/fico`, `backend/src/mm`, `backend/prisma/schema.prisma`, and `src/modules/fico` + `src/app/(protected-pages)/modules/fico`.
**Method:** Static code/schema/docs inspection only. **No tests, builds or migrations were run for this audit; no source code was modified.**
**Classification:** Advanced Partial — confirmed. The feature set is broad; the gaps are concentrated in master-data enrichment, UI reachability, snapshots, and financial-safety hardening.

> Authority note: `docs/FICO_PHASE1_ARCHITECTURE.md:377` states "No AP/AR sub-ledger documents". That statement is stale. The current code has complete AP documents, open items, payments, clearings, GR/IR allocations, audit log and reversal support. This document describes the code, not the old phase note.

---

## 1. Executive summary

**Working and financially correct today:**

1. PO → GR → supplier invoice → three-way match → AP subledger posting → payment → GL is implemented end to end.
2. All financial effects go through **one** journal engine (`FicoJournalService.postAutomaticJournal` / `createFromAccountingEvent` / `reverseEntry`). No module writes `fico_journal_entries` or `fico_journal_entry_lines` directly except the canonical engine.
3. Account determination is rule-based, company-scoped, effective-dated, and fails closed on missing/ambiguous rules.
4. AP control accounts are protected by `FicoApReconciliationGuardService` — automatic posting to an AP reconciliation account is rejected unless `subledgerPosting === 'AP'`.
5. Invoice posting and payment/clearing use idempotency keys, unique source references, and `SELECT … FOR UPDATE` row locks on open items.
6. Reversals are implemented for AP documents, payments and clearings, with journal reversal + subledger restoration in one transaction.
7. Aging, dashboard, payment proposals, supplier statement, AP↔GL reconciliation and GR/IR↔GL reconciliation are implemented and reachable from the UI.

**Main problems:** supplier financial profile and bank UI are missing; payment terms are stored but not snapshotted; payment proposals are not executable; no print/export; no payment batches; tolerance/alternative-payee/treasury linkage configured but unused; several documentation and test gaps.

---

## 2. Frontend architecture inventory (00.1)

| Area | Current implementation | Status |
|---|---|---|
| Pages | `src/modules/fico/pages/AccountsPayablePage.tsx` (shell — company picker, workbench mount), `AccountsPayableDocumentPage.tsx` (read-only document detail) | Fully implemented and validated |
| Routes | `src/app/(protected-pages)/modules/fico/accounts-payable/page.tsx`, `.../documents/[id]/page.tsx` — thin re-exports | Fully implemented and validated |
| Layouts | No AP-specific layout; uses global protected-page shell | Implemented but requires enhancement (no AP-scoped sub-navigation) |
| Sidebar navigation | `src/configs/erp-modules.ts:281-304` — `ap-workbench` and `grir-clearing`, permission `fico.accounts-payable` | Fully implemented and validated |
| Tabs | `ApAccountsPayableWorkbench.tsx:46-99` — 11 tabs in 2 groups (Workbench: overview, register, open-items, payments, clearings, documents; Analysis: proposals, aging, reconciliation, statements, adjustments) | Fully implemented and validated |
| Dialogs / modals | `ApPaymentDialog.tsx` (date, method, bank, approved supplier bank, allocations), `ApClearingDialog.tsx` (debit/credit pair, amount), `ApAdjustmentDialog.tsx` (credit/debit/advance + direct invoice) | Implemented but requires enhancement (supplier entered as raw id text, no picker) |
| Data tables | `FicoLedgerTable` in workbench + `ApFinancialInsights.tsx`; columns for register, open items, documents, payments, clearings, aging, reconciliation, proposals, statements | Fully implemented and validated |
| Forms | Payment, clearing, adjustment/direct invoice, supplier-statement lookup, company select, as-of/from/to filters | Partially implemented |
| Dashboard components | 4 workbench summary cards + 9 insight metric cards + aging breakdown; GR/IR workbench (`GrIrClearingPage.tsx`) with 4 cards | Fully implemented and validated |
| Query hooks | No React Query/SWR. Plain async service calls in `useEffect` + local state (`ApAccountsPayableWorkbench.tsx`, `ApFinancialInsights.tsx`). One bespoke `src/modules/fico/hooks/useJournalWorkbench.ts` exists for journals only | Implemented but requires enhancement |
| Mutation hooks | None. Dialogs call `accountsPayableService` directly | Implemented but requires enhancement |
| API clients | `src/modules/fico/services/accountsPayableService.ts` — 14 methods mapping to the backend routes; `grirService.ts` | Fully implemented and validated |
| State management | Local React state; company choice persisted in `localStorage['fico.selectedCompanyId']` via `FicoCompanySelect.tsx` | Implemented but requires enhancement |
| Permission guards | Backend `@RequirePermission` on every AP route. Frontend gates only the "New adjustment / invoice" button via `can('fico.accounts-payable','create')` (`ApAccountsPayableWorkbench.tsx:122-123`) | Partially implemented |
| Validation schemas | Backend `dto/fico-accounts-payable.dto.ts` with `class-validator`; frontend manual checks in dialogs (date required, total > 0) | Partially implemented |
| Printing | None | Not implemented |
| Export | None for AP. CSV helpers exist elsewhere in FICO (`utils/glAccountCsv.ts`, `utils/ficoReportCsv.ts`) but are not wired to AP tables | Implemented but disconnected |
| Supplier Accounts page | No page. Backend supplier-account and supplier-statement endpoints exist but have no UI | Not implemented |
| Supplier invoice refs in UI | MM three-way-match screen owns PO/GR references; AP document detail links to MM invoice (`/modules/mm/procurement/three-way-match`) and journal entry. AP dialogs show no supplier name, only an id | Partially implemented |
| Tax / JE references | Journal links present in register/payments/clearings/detail; tax codes are selectable only in the direct-invoice dialog via raw ids | Partially implemented |

**Duplicate/disconnected artifacts (AP-adjacent):** `src/modules/fico/components/accountsReceivable/AccountsReceivableWorkbench.tsx` is an unused older AR workbench; two AR API clients hit the same endpoints. Not AP, but relevant to the shared FICO workbench cleanup.

---

## 3. Backend architecture inventory (00.2)

| Area | Current implementation | Status |
|---|---|---|
| Controllers | `fico-accounts-payable.controller.ts` — `@Controller('fico/accounts-payable')`, 27 routes, all with `@CurrentUser()` + `@RequirePermission`; `fico-grir.controller.ts` — 2 routes | Fully implemented and validated |
| Services | `fico-accounts-payable.service.ts` (~4,000 lines) owns all AP subledger behavior; `fico-grir-open-item.service.ts`, `fico-grir-workbench.service.ts`, `fico-ap-reconciliation-guard.service.ts` | Fully implemented and validated |
| Repositories | No repository layer — services use `PrismaService` directly. Transaction boundaries are explicit `prisma.$transaction` callbacks | Implemented but requires enhancement (testability only) |
| Models | 13 AP-specific Prisma models + GR/IR + company settings + audit (see §4) | Fully implemented and validated |
| API endpoints | 27 AP routes + 2 GR/IR routes; 15 have UI callers, 12 are backend-only (reversals, payment-block toggle, supplier/bank maintenance, migration, GR/IR reconciliation) | Implemented but disconnected |
| Financial posting services | `FicoJournalService` + `FicoFinancialPostingEngine` + `FicoPostingValidationService` + `FicoAccountResolutionService` + `FicoDocumentNumberingService` + `FicoApReconciliationGuardService` | Fully implemented and validated |
| Accounting event handlers | `FicoAccountingConsumerService` (`@OnEvent('accounting.entry.requested')`) → `FicoAccountingEventProcessorService` (claim, classify, retry with backoff, dead-letter, recovery). `FicoGrIrOpenItemListener` listens to `GoodsReceiptPosted`, `GoodsReceiptReversed`, `SupplierReturnPosted` | Fully implemented and validated |
| Background jobs | Only `fico-accounting-event-recovery.service.ts:42` `setInterval` stale-event sweeper. No payment-batch/proposal job, no dunning | Partially implemented |
| Transaction management | Subledger writes run in `afterPersist(tx)` **inside the journal transaction** (`fico-journal.service.ts:598`). Payment and clearing take `SELECT … FOR UPDATE` on open items before mutating | Fully implemented and validated |
| Approval services | MM three-way-match approval (`three-way-match.service.ts:131`); historical migration two-person approval (`fico-accounts-payable.service.ts:1303`, conditional on both actor ids); journal approval logic in `fico-journal.service.ts` (spec `fico-journal-approval.service.spec.ts`) | Implemented but requires enhancement (no AP invoice approval workflow UI; migration approval conditional) |
| Tax calculation services | `FicoTaxCalculationService` + `FicoTaxCode` effective rates; AP resolves purchase tax and withholding per invoice line. No statutory VAT engine — amounts are supplied by source documents (`FICO_PHASE1_ARCHITECTURE.md:373`) | Partially implemented |
| Audit logging | Append-only `FicoAccountingAuditLog`; AP writes `AP_INVOICE_POST`, `AP_PAYMENT_POST`, `AP_CLEARING_POST`, all reversals, payment-block changes, supplier/bank maintenance, migration | Fully implemented and validated |
| Auth / authorization | Global guard + `@RequirePermission('fico.accounts-payable', read|create|update)` + `FicoCompanyAccessService.assertAccess(user, companyId)` on all query/mutation methods + `@CurrentUser()` actor id | Fully implemented and validated |
| Document numbering | `FicoDocumentNumberingService`, `FicoDocumentSequence`, `FiDocumentType` number ranges; automatic journals allocated in `postAutomaticJournal:580`; AP payment number `PAY-<docNumber|id>`, clearing `CLR-…` | Fully implemented and validated |
| Reversal mechanisms | `reversePayment`, `reverseClearing`, `reverseDocument` → `journal.reverseEntry(..., apSubledgerReversal: true)` → `afterReverse` restores open items, marks allocations `REVERSED`, audit | Fully implemented and validated |

### 3.1 Single journal engine — verified

All automatic posting callers go through `FicoJournalService`:

- AP: `fico-accounts-payable.service.ts:351, 818, 1118, 1468, 2698`
- AR: `fico-accounts-receivable.service.ts:309, 531, 617, 631, 2050, 2178, 2331, 2423, 2532, 2685, 2828, 2952`
- Opening balance `:231`, treasury `:155`, year-end `:369`, SD marketplace settlement `backend/src/sd/sd-ext-platform-settlement.service.ts:174`, event processor `:180`

Direct writes to `ficoJournalEntry` / `ficoJournalEntryLine` occur only in:
- `fico-financial-posting.engine.ts:86, 133` (create DRAFT, flip to POSTED)
- `fico-journal.service.ts:983, 1163, 1259, 1302, 1367, 1420, 1480, 1533, 1621, 2301, 2337, 2348` (approval/status/reversal inside the same service)
- `fico-journal-integrity.service.ts:150` `updateMany` (maintenance/integrity repair only)

**No module independently creates journal entries. No AP bypass of the posting engine was found.**

---

## 4. Database relationship audit (00.3)

| Entity / concept | Model | Key constraints | Status |
|---|---|---|---|
| Suppliers | `MmSupplier:2374` | `supplierCode @unique`, `companyId` FK, indexes status/company/category/deletedAt; relations to PO, GR, invoices, AP docs, open items, payments, clearings | Fully implemented and validated |
| Business partner general info | `MmSupplier:2375-2417` | legalName, supplierType, taxId, contacts, addresses, currency, category, status, audit fields | Fully implemented and validated |
| Supplier financial profile | `FicoSupplierCompanyAccount:4189` | `@@unique([supplierId, companyId])`, recon account FK, payment terms FK, tax codes, tolerances, blocks, alternative payee, status, created/updated by | Implemented but requires enhancement (no VAT flag, no tolerance *group*, no UI) |
| Supplier bank | `MmSupplierBankAccount:2459` + `FicoSupplierBankApproval:4233` | supplier FK, `@@unique([supplierCompanyAccountId, supplierBankAccountId])`, status ACTIVE/INACTIVE/REVOKED, approvedBy/At | Partially implemented (no verification flag, effective date, masking, or approval UI) |
| Purchase requisition | `MmPurchaseRequisition:2640` | company/requester/status; no FI journal relation | Fully implemented and validated (no posting by design) |
| Purchase order + items | `MmPurchaseOrder:2931`, `MmPurchaseOrderLine:3009` | paymentTerms FK, `costCenterId`, supplier/company FKs, revision/audit tables | Fully implemented and validated |
| Goods receipt + items | `MmGoodsReceipt:1899`, `MmGoodsReceiptLine:1952` | supplier/PO FKs, unique GR/IR link on `FicoGrIrOpenItem.goodsReceiptLineId` | Fully implemented and validated |
| Supplier invoice + items | `MmSupplierInvoice:7962`, `MmSupplierInvoiceLine:8011`, `MmSupplierInvoiceLineReceipt:8043` | `FicoApDocument.sourceSupplierInvoiceId @unique`, line→receipt→GR-line chain | Fully implemented and validated |
| Invoice matching | `MmMatchException:8056` + three-way-match service | paymentBlocked exceptions, approval fields | Fully implemented and validated |
| Journal entries + lines | `FicoJournalEntry:4160`, `FicoJournalEntryLine` | immutability trigger on posted lines, unique idempotency/source/event keys, reversal self-relations | Fully implemented and validated |
| Chart of Accounts | `FicoGlAccount` + COA config | account type, `isReconciliationAccount`, `reconciliationType`, company assignment, postable flag | Fully implemented and validated |
| Supplier open items | `FicoApOpenItem:4314` | `documentId @unique`, direction CREDIT/DEBIT, status, indexes (company,supplier,status), (company,dueDate) | Fully implemented and validated |
| Payments / allocations | `FicoApPayment:4347`, `FicoApPaymentAllocation:4384` | `paymentNumber @unique`, `idempotencyKey @unique`, `@@unique([paymentId, openItemId])`, journal FK | Fully implemented and validated |
| Clearing / allocations | `FicoApClearing:4402`, `FicoApClearingAllocation:4435` | `clearingNumber`, idempotency, unique debit/credit pair | Fully implemented and validated |
| Payment batches | — | No model, no service, no route | Not implemented |
| Tax configurations | `FicoTaxCode` + `FicoTaxCalculationService` | effective rates, withholding support | Implemented but requires enhancement |
| Bank accounts | `MmSupplierBankAccount`, FICO treasury accounts | supplier FK, active flag, approvals | Implemented but requires enhancement |
| Posting periods | `FicoFinancialPeriod:4057`, `FicoPostingPeriodVariant:5023`, `FicoPostingPeriodControl:5221`, `FicoPostingPeriodAuditLog:5241` | period lock via `FOR SHARE` during posting | Fully implemented and validated |
| Financial dimensions | `costCenterId`/`profitCenterId` on PR/PO lines and `FicoGlAccount:5277`; no cost/profit-centre allocation on AP journal lines | Partially implemented |
| Companies / branches | `Company:223`, `Branch:404` | FKs across supplier, PO, GR, invoice, AP subledger | Fully implemented and validated |
| Audit records | `FicoAccountingAuditLog:5303`, `MmSupplierAudit`, `MmPurchaseOrderAudit`, `MmGoodsReceiptAudit` | append-only log with actor/company/entity/values/reason | Fully implemented and validated |

---

## 5. Accounting lifecycle trace (00.4)

| Step | FI posting required? | Implemented? | Service / journal | GL accounts | Determination | Balanced? | Duplicate prevention | Source refs persisted | Reversal | Supplier balance correct? |
|---|---|---|---|---|---|---|---|---|---|---|
| Purchase requisition | **No** (commitment only) | N/A — no posting path | — | — | — | — | N/A | `MmPurchaseRequisitionLine` references preserved | N/A | No liability created — correct |
| Purchase order (approved) | **No** (commitment only; advance is separate) | N/A — no posting path | — | — | — | — | N/A | PO carries supplier, company, payment terms, items, cost centre | N/A | No liability created — correct |
| Goods receipt (posted) | **Yes** | Yes | `FicoJournalService.createFromAccountingEvent` (MM GR event) | Dr Inventory / Dr Expense (consumable), Cr GR/IR clearing | `GR_IR` / `GI_COGS` / `GI_EXPENSE` rules + valuation class, movement type, company, effective date | Yes, enforced at journal level | Unique `mmAccountingEventId`, idempotency key, event claim | `MmAccountingEvent` → journal → `FicoGrIrOpenItem.goodsReceiptJournalEntryId` | Yes, via `GoodsReceiptReversed` → inverse journal + GR/IR status | Correct — AP not credited at GR |
| Supplier invoice (matched) | **Yes** | Yes | `FicoAccountsPayableService.postMatchedSupplierInvoice` → `FicoJournalService.postAutomaticJournal` | Dr GR/IR, Dr/Cr PPV, Dr input tax, Cr AP recon, Cr withholding payable | `SUPPLIER_INVOICE`, `PURCHASE_VARIANCE`, recon account from `FicoSupplierCompanyAccount` → determination rule → company default | Yes | Unique `sourceSupplierInvoiceId` + journal idempotency key + duplicate invoice-number guard (read-then-write) | `sourceSupplierInvoiceId`, `mmAccountingEventId`, `FicoApGrIrAllocation`, recon/tax snapshots | Yes — `reverseDocument` | Correct — `openAmount = liabilityAmount`, CREDIT direction |
| Direct / non-PO invoice | **Yes** | Yes | `postDirectSupplierInvoice` | Dr expense (`AP_ADJUSTMENT`), Dr tax, Cr AP recon, Cr withholding | `AP_ADJUSTMENT` + tax codes | Yes | Idempotency key + duplicate number check | document + open item + journal | Yes | Correct |
| AP payment | **Yes** | Yes | `postPayment` → `AP_PAYMENT` journal | Dr AP recon (original snapshot), Cr bank G/L | `BANK_ACCOUNT` / `SUPPLIER_PAYMENT` / `CREDIT` rules, payment method/bank dimensions | Yes | `idempotencyKey @unique` + row locks + duplicate fallback | `FicoApPayment`, allocations, bank approval, journal | Yes — `reversePayment` | Correct — open items reduced under lock |
| AP clearing (credit memo / advance vs invoice) | **Yes** | Yes | `postClearing` → `AP_CLEARING` journal | Dr credit-item recon, Cr debit-item recon (snapshots) | Original recon snapshots on each open item | Yes | idempotency + row locks + unique pair | `FicoApClearing` + allocations + journal | Yes — `reverseClearing` | Correct |
| General Ledger | **Yes** (derived) | Yes | `FicoFinancialPostingEngine.persistJournalInTransaction` | Balanced POSTED journal lines | COA + validation service + open period | Yes | DB immutability trigger on posted lines | journal number, document type, source module/document, event id | Reversal journals | AP↔GL reconciliation reports variance ≤ 0.01 as reconciled |

### 5.1 Full / partial GR, reversal and returns

- **Full and partial GR:** GR/IR open item is created **per valuated receipt line** with `outstandingAmount = receiptValuation` (`fico-grir-open-item.service.ts:22-82`). Multiple receipts against one PO line are allowed; `FicoGrIrOpenItem.goodsReceiptLineId @unique` prevents duplicates. Invoice allocation reduces outstanding, never posts the full PO value (`applyInvoiceAllocations:132-196`).
- **GR reversal:** `GoodsReceiptReversed` event → `markReceiptReversed`, journal reversal handled by MM/FICO bridge; GR/IR status becomes REVERSED.
- **Supplier return:** `SupplierReturnPosted` → `applySupplierReturnLine` reduces GR/IR outstanding; stock movement still goes through `InventoryPostingService` only.
- **Consumable/non-stock:** `GI_EXPENSE` rule maps to expense instead of inventory (seeded 510400 Operating Expense); no dedicated AP-side "service acceptance" document exists.
- **PPV:** calculated in AP invoice posting (`|variance| > 0.0001` → `PURCHASE_VARIANCE` rule); Phase 1 doc notes PPV wasn't auto-posted then, but current AP code does post it.

---

## 6. Implementation gap matrix (00.5)

Classification values: **F** = Fully implemented and validated · **E** = Implemented but requires enhancement · **P** = Partially implemented · **D** = Implemented but disconnected · **N** = Not implemented · **X** = Duplicate implementation · **U** = Financially unsafe implementation.

| Feature | Existing implementation | Identified gap | Required action | Priority | Classification |
|---|---|---|---|---|---|
| AP workbench, tabs, tables, dialogs | 11 tabs, 3 working mutation dialogs | Supplier fields are raw ids, no pickers or name display | Add supplier picker/name display via MM supplier service | P2 | E |
| Supplier identity (general info) | `MmSupplier` complete; AP links by id | No supplier-account page showing identity + balances | Build Supplier Accounts page (Phase 01.5) reusing MM data | P1 | P |
| Supplier financial profile | `FicoSupplierCompanyAccount` with 18+ fields, unique (supplier,company) | Missing VAT applicability flag, tolerance *group*, profile-status workflow; no UI | Extend model + API + Supplier Accounts "Financial Profile" tab | P1 | E |
| Reconciliation account validation | Recon account must be LIABILITY, `isReconciliationAccount`, `reconciliationType='AP'`, postable, company-assigned | Rule fallback to company default can mask missing profile config | Keep fallback but surface warning; document rule precedence | P2 | E |
| Supplier bank details | `MmSupplierBankAccount` + `FicoSupplierBankApproval` | No verification-status field, effective date, masking for unauthorized users, or maintenance UI | Extend schema + service + bank tab; mask account numbers by permission | P1 | P |
| Bank approval enforcement | `postPayment` requires ACTIVE approval when explicitly supplied, else picks default | Verification is not mandatory; no configurable "bank verification mandatory" switch | Add company-level config + enforce in payment | P1 | E |
| Supplier account API | GET/PUT supplier accounts, bank approvals, statements | No UI calls these endpoints | Wire into Supplier Accounts page | P1 | D |
| Payment terms master | `MmPaymentTerms` with code, dueDays, discountDays, discountPercent, isActive | No baseline-date method, installments, effective date, COD/immediate variants, dedicated FICO config UI | Extend model + FICO config page | P1 | P |
| Due-date calculation | Due from invoice or baseline + terms days at posting | No snapshot of the applied payment terms on `FicoApDocument`; no GR-date/posting-date baseline options; no calendar rules | Add `paymentTermsSnapshot`/baseline method fields; no retroactive change | P0 | U |
| Authorized due-date change on posted invoice | Not supported; posted docs immutable | Requirement wants controlled, justified, auditable change without altering original posting | Add controlled correction document/audit path (not direct update) | P1 | N |
| Tolerance enforcement | `invoiceToleranceAmount/Percent` stored on supplier profile | Never read during matching or AP posting | Enforce in three-way match / AP guard | P0 | U |
| PO → GR → invoice refs | Full chain persisted | No AP UI view of PO/GR line allocations | Add "Match details" drill-down from AP document | P2 | P |
| Partial / multiple GR | Per-line GR/IR items, invoice allocations | None financial | — | — | F |
| GR reversal / supplier return | Handled via listeners + posting engine | Reversal of already-invoiced/cleared GR requires corrective workflow, not blind reverse | Add explicit guard/error message for invoiced GR reversal | P1 | E |
| Non-PO / expense invoice | Implemented with AP_ADJUSTMENT rule | No cost centre / profit centre dimension on AP journal lines | Add dimension resolution if company requires it | P2 | P |
| AP posting / GL | Single engine, guard, idempotency, snapshots, audit | None | Preserve | — | F |
| Payment / clearing / reversal | Implemented with row locks + audit | No UI for reversals; no payment batch/export | Add reversal actions + batch/export later | P1 | D |
| Payment proposals | Read-only grouped query | No persisted proposal/run, approval, execution, export | Add proposal run model + approval + execution (Phase 04+) | P2 | P |
| Alternative payee | Maintained on supplier company account | Never consulted in `postPayment` | Enforce when configured | P1 | U |
| Treasury / bank statement matching | Separate treasury subsystem | No AP payment matching or bank reconciliation | Integrate treasury settlement → AP clearing | P2 | N |
| Historical migration | PREVIEW → APPROVED → balances | Run never reaches EXECUTED; two-person rule conditional | Fix state machine + approval guard | P1 | U |
| As-of aging | `asOfDate` affects due-date math only | No historical aging snapshots | Add snapshot job/model if required | P2 | P |
| AP↔GL & GR/IR↔GL reconciliation | Implemented | GR/IR auto reconciliation report marked "not implemented" in reconciliation service; missing GR/IR items warn-and-skip | Implement report; surface variance explicitly | P1 | E |
| Printing / export | None in AP | Required by process spec | Add print view (document/statement) + CSV export | P2 | N |
| Frontend data-fetch pattern | Services + local state | No query/mutation hooks, caching, or invalidation | Introduce a small shared hook pattern (not a new library) | P2 | E |
| Permission guard in UI | Backend enforced; one frontend create gate | Most UI actions not permission-gated (cosmetic only; backend safe) | Add `can()` checks for consistency | P2 | E |
| Tests | AP spec covers atomic invoice + duplicate number | No unit tests for payment, clearing, reversal, aging, reconciliation, terms | Add targeted specs per phase | P1 | P |
| Docs | Phase 1 doc stale; Phase 6 doc current | "No AP/AR subledger" statement contradicts code | Update stale doc after implementation | P2 | X |
| AR clearing schema (context) | `FicoArClearing` + lines | Zero usages in backend | Remove or wire — outside AP scope, flagged for cleanup | P2 | X |

---

## 7. Financially unsafe findings (do not preserve)

1. **No payment-terms snapshot on posted AP documents** — future changes to supplier payment terms can make historical due dates ambiguous. Add snapshot fields, never rewrite posted documents.
2. **Tolerance fields stored but never enforced** — configured invoice tolerance has no effect on match/posting.
3. **Alternative payee configured but ignored at payment** — disbursement can go to the unapproved bank.
4. **Historical migration never completes** (`EXECUTING` is terminal in code) and two-person approval is skipped when actor ids are absent.
5. **Duplicate invoice-number guard is read-then-write** with no DB unique constraint on (company, supplier, referenceNumber); only the journal unique key protects the final write.
6. **Missing GR/IR items are warned and skipped** during invoice allocation, which can leave a real subledger/GL variance.
7. **No print/export** means no auditable external AP statement artifact.
8. **No cost/profit-centre dimensions on AP journal lines** where the company requires them.

Everything else in §1 and §5 is financially correct and must be preserved.

---

## 8. Reviewed implementation plan (Phases 01–03)

> Phase 00 is **not** completion. The following is the proposed order. Each phase ends with its own validation; no schema change ships without a reviewed migration.

### Phase 01 — Supplier financial master data
- Reuse `MmSupplier` for identity; **do not** create a new supplier master.
- Extend `FicoSupplierCompanyAccount` (add VAT applicability, tolerance group, verification-related fields via `MmSupplierBankAccount`/`FicoSupplierBankApproval`).
- Add reconciliation-account validation reuse (already correct) and masked bank display by permission.
- New Supplier Accounts page under AP with the 10 requested tabs, all balances derived from posted documents/open items/payments.
- Validation: `npm --prefix backend run build`, `npm --prefix backend test -- fico-accounts-payable.service.spec.ts`, `npx tsc --noEmit`, targeted UI typecheck/lint, migration reviewed before apply.

### Phase 02 — Payment terms & due dates
- Extend `MmPaymentTerms` (baseline method, installments, effective date, COD/immediate presets), keep existing code/name unique.
- Add a payment-terms** snapshot** to `FicoApDocument` at posting; do not mutate posted documents. Due-date calc uses invoice date / GR date / posting date / explicit baseline per terms config.
- Add justified, auditable due-date correction as a *separate* document/audit record, never a direct update to the posted row.
- Validation: unit tests for each terms variant and for "changing terms does not alter old invoices".

### Phase 03 — MM ↔ AP integration completion
- PR and PO: no FI posting — verify and add architecture tests so this stays true.
- GR: preserve the current GR/IR engine; add the invoiced/cleared-GR reversal guard and the "missing GR/IR item" variance error path.
- Add AP-document drill-down showing PO / GR lines / match exceptions / tax / journal.
- Add cost-centre dimension resolution on expense/non-PO invoices where required.
- Validation: `npm --prefix backend run test:architecture`, MM/AP integration specs, `npm run build`, and a real-PostgreSQL check if schema changes.

### Explicitly deferred (need your direction)
- Payment batch/export, executable payment runs, reversal UI, treasury↔AP clearing, historical snapshots, and AR-side symmetry are not in Phases 01–03 as written. Your spec stops at 03.6 — send the remaining phases if they exist.

---

## 9. Validation status

- **Performed:** static inspection of frontend pages/services, backend controllers/services/processor/listeners, Prisma schema, and FICO/master-flow docs; grep for all journal writers and direct accounting-table writes.
- **Not performed:** unit/integration tests, typecheck, build, migration application, runtime verification. No claims of passing tests are made.
- **Source code modified:** none. Only this audit document was created.
