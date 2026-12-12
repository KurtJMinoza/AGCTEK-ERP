-- Phase 02 — payment terms configuration + AP due-date snapshot
-- Applied locally 2026-12-01 for Phase 02 payment-terms / due-date snapshot.
-- Additive columns only; no partial indexes or destructive statements.

ALTER TABLE "mm_payment_terms"
    ADD COLUMN "kind" VARCHAR(20) NOT NULL DEFAULT 'CUSTOM',
    ADD COLUMN "baselineMethod" VARCHAR(32) NOT NULL DEFAULT 'INVOICE_DATE',
    ADD COLUMN "calendarRule" VARCHAR(20) NOT NULL DEFAULT 'NET_DAYS',
    ADD COLUMN "effectiveFrom" TIMESTAMP(3),
    ADD COLUMN "effectiveTo" TIMESTAMP(3),
    ADD COLUMN "installmentRules" JSONB;

ALTER TABLE "fico_ap_documents"
    ADD COLUMN "paymentTermsId" VARCHAR(64),
    ADD COLUMN "paymentTermsCode" VARCHAR(40),
    ADD COLUMN "paymentTermsSnapshot" JSONB,
    ADD COLUMN "baselineMethod" VARCHAR(32),
    ADD COLUMN "dueDateChangedReason" VARCHAR(500),
    ADD COLUMN "dueDateChangedBy" TEXT,
    ADD COLUMN "dueDateChangedAt" TIMESTAMP(3);

CREATE INDEX "fico_ap_documents_paymentTermsCode_idx"
    ON "fico_ap_documents"("paymentTermsCode");

-- Rollback (for reference only):
-- DROP INDEX "fico_ap_documents_paymentTermsCode_idx";
-- ALTER TABLE "fico_ap_documents" DROP COLUMN "dueDateChangedAt", DROP COLUMN "dueDateChangedBy", DROP COLUMN "dueDateChangedReason", DROP COLUMN "baselineMethod", DROP COLUMN "paymentTermsSnapshot", DROP COLUMN "paymentTermsCode", DROP COLUMN "paymentTermsId";
-- ALTER TABLE "mm_payment_terms" DROP COLUMN "installmentRules", DROP COLUMN "effectiveTo", DROP COLUMN "effectiveFrom", DROP COLUMN "calendarRule", DROP COLUMN "baselineMethod", DROP COLUMN "kind";
