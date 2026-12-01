-- Phase 05 — supplier invoice lifecycle, duplicate safety, attachments
-- Additive columns / table only.

ALTER TABLE "mm_supplier_invoices"
    ADD COLUMN IF NOT EXISTS "supplierInvoiceReference" TEXT,
    ADD COLUMN IF NOT EXISTS "supplierInvoiceReferenceNormalized" TEXT,
    ADD COLUMN IF NOT EXISTS "branchId" TEXT,
    ADD COLUMN IF NOT EXISTS "invoiceType" VARCHAR(40) NOT NULL DEFAULT 'PO_BASED',
    ADD COLUMN IF NOT EXISTS "matchingMode" VARCHAR(20) NOT NULL DEFAULT 'THREE_WAY',
    ADD COLUMN IF NOT EXISTS "exchangeRate" DECIMAL(18,8),
    ADD COLUMN IF NOT EXISTS "documentDate" TIMESTAMP(3),
    ADD COLUMN IF NOT EXISTS "paymentTermsId" TEXT,
    ADD COLUMN IF NOT EXISTS "subtotalAmount" DECIMAL(18,4) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "discountAmount" DECIMAL(18,4) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "taxableAmount" DECIMAL(18,4) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "withholdingTaxAmount" DECIMAL(18,4) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "description" TEXT,
    ADD COLUMN IF NOT EXISTS "externalReference" VARCHAR(160),
    ADD COLUMN IF NOT EXISTS "lifecycleStatus" VARCHAR(32) NOT NULL DEFAULT 'DRAFT',
    ADD COLUMN IF NOT EXISTS "matchingStatus" VARCHAR(32) NOT NULL DEFAULT 'PENDING',
    ADD COLUMN IF NOT EXISTS "postingStatus" VARCHAR(32) NOT NULL DEFAULT 'NOT_POSTED',
    ADD COLUMN IF NOT EXISTS "settlementStatus" VARCHAR(32) NOT NULL DEFAULT 'NOT_APPLICABLE',
    ADD COLUMN IF NOT EXISTS "paymentControlStatus" VARCHAR(32) NOT NULL DEFAULT 'UNBLOCKED',
    ADD COLUMN IF NOT EXISTS "duplicateSequence" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "duplicateOverrideReason" VARCHAR(500),
    ADD COLUMN IF NOT EXISTS "duplicateOverrideBy" TEXT,
    ADD COLUMN IF NOT EXISTS "duplicateOverrideAt" TIMESTAMP(3),
    ADD COLUMN IF NOT EXISTS "postedBy" TEXT,
    ADD COLUMN IF NOT EXISTS "postedAt" TIMESTAMP(3),
    ADD COLUMN IF NOT EXISTS "submittedAt" TIMESTAMP(3),
    ADD COLUMN IF NOT EXISTS "rejectedAt" TIMESTAMP(3),
    ADD COLUMN IF NOT EXISTS "rejectedReason" VARCHAR(500);

-- Backfill lifecycle / payment control from legacy blended status.
UPDATE "mm_supplier_invoices"
SET
    "lifecycleStatus" = CASE
        WHEN "status" IN ('DRAFT') THEN 'DRAFT'
        WHEN "status" IN ('SUBMITTED') THEN 'SUBMITTED'
        WHEN "status" IN ('MATCHED', 'PARTIALLY_MATCHED', 'VARIANCE', 'BLOCKED') THEN 'UNDER_REVIEW'
        WHEN "status" IN ('CANCELLED') THEN 'CANCELLED'
        ELSE "lifecycleStatus"
    END,
    "matchingStatus" = CASE
        WHEN "status" IN ('MATCHED') THEN 'MATCHED'
        WHEN "status" IN ('PARTIALLY_MATCHED') THEN 'PARTIALLY_MATCHED'
        WHEN "status" IN ('VARIANCE', 'BLOCKED') THEN 'VARIANCE_DETECTED'
        WHEN "status" IN ('DRAFT') THEN 'PENDING'
        ELSE COALESCE("matchStatus", 'PENDING')
    END,
    "paymentControlStatus" = CASE
        WHEN "paymentBlocked" = true THEN 'PAYMENT_BLOCKED'
        ELSE 'UNBLOCKED'
    END,
    "subtotalAmount" = COALESCE("totalAmount", 0) - COALESCE("taxAmount", 0),
    "taxableAmount" = COALESCE("totalAmount", 0) - COALESCE("taxAmount", 0),
    "documentDate" = COALESCE("documentDate", "invoiceDate");

ALTER TABLE "mm_supplier_invoice_lines"
    ADD COLUMN IF NOT EXISTS "description" TEXT,
    ADD COLUMN IF NOT EXISTS "discountAmount" DECIMAL(18,4) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "netAmount" DECIMAL(18,4) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "taxCodeId" TEXT,
    ADD COLUMN IF NOT EXISTS "grossAmount" DECIMAL(18,4) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "expenseClassification" VARCHAR(40),
    ADD COLUMN IF NOT EXISTS "costCenterCode" VARCHAR(64),
    ADD COLUMN IF NOT EXISTS "profitCenterCode" VARCHAR(64),
    ADD COLUMN IF NOT EXISTS "projectCode" VARCHAR(64);

UPDATE "mm_supplier_invoice_lines"
SET
    "netAmount" = GREATEST(COALESCE("lineTotal", 0) - COALESCE("taxAmount", 0), 0),
    "grossAmount" = COALESCE("lineTotal", 0)
WHERE "netAmount" = 0 AND "grossAmount" = 0;

CREATE TABLE IF NOT EXISTS "mm_supplier_invoice_attachments" (
    "id" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "documentType" VARCHAR(40) NOT NULL DEFAULT 'OTHER',
    "fileName" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "storageKey" TEXT NOT NULL,
    "mimeType" TEXT,
    "fileSize" INTEGER,
    "uploadedBy" TEXT,
    "uploadedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deletedAt" TIMESTAMP(3),
    CONSTRAINT "mm_supplier_invoice_attachments_pkey" PRIMARY KEY ("id")
);

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'mm_supplier_invoice_attachments_invoiceId_fkey'
    ) THEN
        ALTER TABLE "mm_supplier_invoice_attachments"
            ADD CONSTRAINT "mm_supplier_invoice_attachments_invoiceId_fkey"
            FOREIGN KEY ("invoiceId") REFERENCES "mm_supplier_invoices"("id")
            ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS "mm_supplier_invoices_lifecycleStatus_idx"
    ON "mm_supplier_invoices"("lifecycleStatus");
CREATE INDEX IF NOT EXISTS "mm_supplier_invoices_matchingStatus_idx"
    ON "mm_supplier_invoices"("matchingStatus");
CREATE INDEX IF NOT EXISTS "mm_supplier_invoices_postingStatus_idx"
    ON "mm_supplier_invoices"("postingStatus");
CREATE INDEX IF NOT EXISTS "mm_supplier_invoices_supplierInvoiceReferenceNormalized_idx"
    ON "mm_supplier_invoices"("supplierInvoiceReferenceNormalized");
CREATE INDEX IF NOT EXISTS "mm_supplier_invoices_company_supplier_ref_seq_idx"
    ON "mm_supplier_invoices"("companyId", "supplierId", "supplierInvoiceReferenceNormalized", "duplicateSequence");
CREATE INDEX IF NOT EXISTS "mm_supplier_invoice_attachments_invoiceId_deletedAt_idx"
    ON "mm_supplier_invoice_attachments"("invoiceId", "deletedAt");

-- Race-safe uniqueness for the primary supplier invoice reference.
CREATE UNIQUE INDEX IF NOT EXISTS "mm_supplier_invoices_supplier_ref_uidx"
    ON "mm_supplier_invoices"("companyId", "supplierId", "supplierInvoiceReferenceNormalized")
    WHERE "duplicateSequence" = 0
      AND "lifecycleStatus" NOT IN ('CANCELLED', 'REVERSED')
      AND "supplierInvoiceReferenceNormalized" IS NOT NULL;
