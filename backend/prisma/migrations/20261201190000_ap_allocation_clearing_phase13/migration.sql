-- Phase 13 — payment allocation enrichment, residual-item clearing, history.

ALTER TABLE "fico_ap_open_items"
    ADD COLUMN IF NOT EXISTS "parentOpenItemId" TEXT;

ALTER TABLE "fico_ap_payment_allocations"
    ADD COLUMN IF NOT EXISTS "companyId" TEXT,
    ADD COLUMN IF NOT EXISTS "supplierId" TEXT,
    ADD COLUMN IF NOT EXISTS "currencyCode" VARCHAR(3),
    ADD COLUMN IF NOT EXISTS "companyCurrencyAmount" DECIMAL(18,4),
    ADD COLUMN IF NOT EXISTS "allocationDate" DATE,
    ADD COLUMN IF NOT EXISTS "allocationMode" TEXT NOT NULL DEFAULT 'PARTIAL',
    ADD COLUMN IF NOT EXISTS "residualOpenItemId" TEXT,
    ADD COLUMN IF NOT EXISTS "createdBy" TEXT,
    ADD COLUMN IF NOT EXISTS "reversedBy" TEXT,
    ADD COLUMN IF NOT EXISTS "reversalJournalEntryId" TEXT;

ALTER TABLE "fico_ap_clearing_allocations"
    ADD COLUMN IF NOT EXISTS "companyId" TEXT,
    ADD COLUMN IF NOT EXISTS "supplierId" TEXT,
    ADD COLUMN IF NOT EXISTS "currencyCode" VARCHAR(3),
    ADD COLUMN IF NOT EXISTS "companyCurrencyAmount" DECIMAL(18,4),
    ADD COLUMN IF NOT EXISTS "allocationDate" DATE,
    ADD COLUMN IF NOT EXISTS "allocationMode" TEXT NOT NULL DEFAULT 'PARTIAL',
    ADD COLUMN IF NOT EXISTS "residualOpenItemId" TEXT,
    ADD COLUMN IF NOT EXISTS "createdBy" TEXT,
    ADD COLUMN IF NOT EXISTS "reversedBy" TEXT,
    ADD COLUMN IF NOT EXISTS "reversalJournalEntryId" TEXT;

CREATE TABLE IF NOT EXISTS "fico_ap_residual_transfers" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "supplierId" TEXT NOT NULL,
    "fromOpenItemId" TEXT NOT NULL,
    "toOpenItemId" TEXT NOT NULL,
    "amount" DECIMAL(18,4) NOT NULL,
    "currencyCode" VARCHAR(3) NOT NULL,
    "transferDate" DATE NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'CLEARED',
    "sourcePaymentId" TEXT,
    "sourceClearingId" TEXT,
    "createdBy" TEXT,
    "reversedAt" TIMESTAMP(3),
    "reversedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "fico_ap_residual_transfers_pkey" PRIMARY KEY ("id")
);

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'fico_ap_open_items_parentOpenItemId_fkey'
    ) THEN
        ALTER TABLE "fico_ap_open_items"
            ADD CONSTRAINT "fico_ap_open_items_parentOpenItemId_fkey"
            FOREIGN KEY ("parentOpenItemId") REFERENCES "fico_ap_open_items"("id")
            ON DELETE RESTRICT ON UPDATE CASCADE;
    END IF;
END $$;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'fico_ap_residual_transfers_companyId_fkey'
    ) THEN
        ALTER TABLE "fico_ap_residual_transfers"
            ADD CONSTRAINT "fico_ap_residual_transfers_companyId_fkey"
            FOREIGN KEY ("companyId") REFERENCES "companies"("id")
            ON DELETE RESTRICT ON UPDATE CASCADE;
    END IF;
END $$;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'fico_ap_residual_transfers_supplierId_fkey'
    ) THEN
        ALTER TABLE "fico_ap_residual_transfers"
            ADD CONSTRAINT "fico_ap_residual_transfers_supplierId_fkey"
            FOREIGN KEY ("supplierId") REFERENCES "mm_suppliers"("id")
            ON DELETE RESTRICT ON UPDATE CASCADE;
    END IF;
END $$;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'fico_ap_residual_transfers_fromOpenItemId_fkey'
    ) THEN
        ALTER TABLE "fico_ap_residual_transfers"
            ADD CONSTRAINT "fico_ap_residual_transfers_fromOpenItemId_fkey"
            FOREIGN KEY ("fromOpenItemId") REFERENCES "fico_ap_open_items"("id")
            ON DELETE RESTRICT ON UPDATE CASCADE;
    END IF;
END $$;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'fico_ap_residual_transfers_toOpenItemId_fkey'
    ) THEN
        ALTER TABLE "fico_ap_residual_transfers"
            ADD CONSTRAINT "fico_ap_residual_transfers_toOpenItemId_fkey"
            FOREIGN KEY ("toOpenItemId") REFERENCES "fico_ap_open_items"("id")
            ON DELETE RESTRICT ON UPDATE CASCADE;
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS "fico_ap_open_items_parentOpenItemId_idx"
    ON "fico_ap_open_items"("parentOpenItemId");
CREATE INDEX IF NOT EXISTS "fico_ap_payment_allocations_companyId_supplierId_allocationDate_idx"
    ON "fico_ap_payment_allocations"("companyId", "supplierId", "allocationDate");
CREATE INDEX IF NOT EXISTS "fico_ap_residual_transfers_fromOpenItemId_status_idx"
    ON "fico_ap_residual_transfers"("fromOpenItemId", "status");
CREATE INDEX IF NOT EXISTS "fico_ap_residual_transfers_toOpenItemId_status_idx"
    ON "fico_ap_residual_transfers"("toOpenItemId", "status");
CREATE INDEX IF NOT EXISTS "fico_ap_residual_transfers_companyId_supplierId_transferDate_idx"
    ON "fico_ap_residual_transfers"("companyId", "supplierId", "transferDate");

-- Backfill allocation snapshots from parents where possible (PostgreSQL UPDATE … FROM).
-- Target table columns may be referenced in SET/WHERE, but not in FROM JOIN ON.
UPDATE "fico_ap_payment_allocations" AS a
SET
    "companyId" = p."companyId",
    "supplierId" = p."supplierId",
    "currencyCode" = p."currencyCode",
    "companyCurrencyAmount" = a."amount",
    "allocationDate" = p."paymentDate",
    "allocationMode" = CASE
        WHEN a."amount" = oi."originalAmount" THEN 'FULL'
        ELSE 'PARTIAL'
    END
FROM "fico_ap_payments" AS p,
     "fico_ap_open_items" AS oi
WHERE a."paymentId" = p."id"
  AND oi."id" = a."openItemId"
  AND a."companyId" IS NULL;

UPDATE "fico_ap_clearing_allocations" AS a
SET
    "companyId" = c."companyId",
    "supplierId" = c."supplierId",
    "currencyCode" = c."currencyCode",
    "companyCurrencyAmount" = a."amount",
    "allocationDate" = c."clearingDate",
    "allocationMode" = 'PARTIAL'
FROM "fico_ap_clearings" AS c
WHERE a."clearingId" = c."id"
  AND a."companyId" IS NULL;
