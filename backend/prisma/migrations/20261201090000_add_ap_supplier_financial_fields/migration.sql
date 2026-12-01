-- Phase 01 — Supplier financial master data enrichment
-- Applied locally 2026-12-01 for Phase 01/02 AP rollout.
-- Plain additive columns only; no partial indexes, sequences or destructive statements.

ALTER TABLE "fico_supplier_company_accounts"
    ADD COLUMN "invoiceToleranceGroup" VARCHAR(40),
    ADD COLUMN "vatApplicable" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "financialClassification" VARCHAR(80);

ALTER TABLE "fico_supplier_bank_approvals"
    ADD COLUMN "verificationStatus" VARCHAR(20) NOT NULL DEFAULT 'UNVERIFIED',
    ADD COLUMN "verifiedBy" TEXT,
    ADD COLUMN "verifiedAt" TIMESTAMP(3),
    ADD COLUMN "effectiveFrom" TIMESTAMP(3);

CREATE INDEX "fico_supplier_bank_approvals_verificationStatus_idx"
    ON "fico_supplier_bank_approvals"("verificationStatus");

ALTER TABLE "fico_company_accounting_settings"
    ADD COLUMN "bankVerificationRequired" BOOLEAN NOT NULL DEFAULT false;

-- Rollback (for reference only):
-- ALTER TABLE "fico_company_accounting_settings" DROP COLUMN "bankVerificationRequired";
-- DROP INDEX "fico_supplier_bank_approvals_verificationStatus_idx";
-- ALTER TABLE "fico_supplier_bank_approvals" DROP COLUMN "effectiveFrom", DROP COLUMN "verifiedAt", DROP COLUMN "verifiedBy", DROP COLUMN "verificationStatus";
-- ALTER TABLE "fico_supplier_company_accounts" DROP COLUMN "financialClassification", DROP COLUMN "vatApplicable", DROP COLUMN "invoiceToleranceGroup";
