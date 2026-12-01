-- Phase 12 — supplier payment processing lifecycle, bank clearing, voucher fields.

-- Allow compound AP journals (payment + on-account advance share one journal).
ALTER TABLE "fico_ap_documents" DROP CONSTRAINT IF EXISTS "fico_ap_documents_journalEntryId_key";
CREATE INDEX IF NOT EXISTS "fico_ap_documents_journalEntryId_idx"
    ON "fico_ap_documents"("journalEntryId");

ALTER TABLE "fico_ap_payments"
    ALTER COLUMN "journalEntryId" DROP NOT NULL;

ALTER TABLE "fico_ap_payments"
    ADD COLUMN IF NOT EXISTS "branchId" TEXT,
    ADD COLUMN IF NOT EXISTS "bankClearingJournalEntryId" TEXT,
    ADD COLUMN IF NOT EXISTS "postingDate" DATE,
    ADD COLUMN IF NOT EXISTS "exchangeRate" DECIMAL(18,8) NOT NULL DEFAULT 1,
    ADD COLUMN IF NOT EXISTS "allocatedAmount" DECIMAL(18,4) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "onAccountAmount" DECIMAL(18,4) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "withholdingAmount" DECIMAL(18,4) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "discountAmount" DECIMAL(18,4) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "netDisbursementAmount" DECIMAL(18,4) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "settlementPattern" TEXT,
    ADD COLUMN IF NOT EXISTS "treasuryAccountId" TEXT,
    ADD COLUMN IF NOT EXISTS "clearingGlAccountId" TEXT,
    ADD COLUMN IF NOT EXISTS "bankTransactionReference" TEXT,
    ADD COLUMN IF NOT EXISTS "checkNumber" TEXT,
    ADD COLUMN IF NOT EXISTS "externalPaymentReference" TEXT,
    ADD COLUMN IF NOT EXISTS "executionStatus" TEXT NOT NULL DEFAULT 'EXECUTED',
    ADD COLUMN IF NOT EXISTS "postingStatus" TEXT NOT NULL DEFAULT 'POSTED',
    ADD COLUMN IF NOT EXISTS "bankReconStatus" TEXT NOT NULL DEFAULT 'NOT_APPLICABLE',
    ADD COLUMN IF NOT EXISTS "approvalReference" TEXT,
    ADD COLUMN IF NOT EXISTS "bankStatementLineId" TEXT,
    ADD COLUMN IF NOT EXISTS "onAccountOpenItemId" TEXT,
    ADD COLUMN IF NOT EXISTS "submittedAt" TIMESTAMP(3),
    ADD COLUMN IF NOT EXISTS "submittedBy" TEXT,
    ADD COLUMN IF NOT EXISTS "approvedAt" TIMESTAMP(3),
    ADD COLUMN IF NOT EXISTS "approvedBy" TEXT,
    ADD COLUMN IF NOT EXISTS "executedAt" TIMESTAMP(3),
    ADD COLUMN IF NOT EXISTS "executedBy" TEXT,
    ADD COLUMN IF NOT EXISTS "postedAt" TIMESTAMP(3),
    ADD COLUMN IF NOT EXISTS "postedBy" TEXT,
    ADD COLUMN IF NOT EXISTS "reconciledAt" TIMESTAMP(3),
    ADD COLUMN IF NOT EXISTS "reconciledBy" TEXT;

-- Backfill net / allocated for historical posted payments.
UPDATE "fico_ap_payments"
SET
    "allocatedAmount" = COALESCE("totalAmount", 0),
    "netDisbursementAmount" = COALESCE("totalAmount", 0),
    "postingDate" = COALESCE("postingDate", "paymentDate"),
    "postedAt" = COALESCE("postedAt", "createdAt"),
    "executedAt" = COALESCE("executedAt", "createdAt")
WHERE "journalEntryId" IS NOT NULL;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'fico_ap_payments_branchId_fkey'
    ) THEN
        ALTER TABLE "fico_ap_payments"
            ADD CONSTRAINT "fico_ap_payments_branchId_fkey"
            FOREIGN KEY ("branchId") REFERENCES "branches"("id")
            ON DELETE SET NULL ON UPDATE CASCADE;
    END IF;
END $$;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'fico_ap_payments_bankClearingJournalEntryId_fkey'
    ) THEN
        ALTER TABLE "fico_ap_payments"
            ADD CONSTRAINT "fico_ap_payments_bankClearingJournalEntryId_fkey"
            FOREIGN KEY ("bankClearingJournalEntryId") REFERENCES "fico_journal_entries"("id")
            ON DELETE RESTRICT ON UPDATE CASCADE;
    END IF;
END $$;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'fico_ap_payments_treasuryAccountId_fkey'
    ) THEN
        ALTER TABLE "fico_ap_payments"
            ADD CONSTRAINT "fico_ap_payments_treasuryAccountId_fkey"
            FOREIGN KEY ("treasuryAccountId") REFERENCES "fico_treasury_accounts"("id")
            ON DELETE SET NULL ON UPDATE CASCADE;
    END IF;
END $$;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'fico_ap_payments_bankStatementLineId_fkey'
    ) THEN
        ALTER TABLE "fico_ap_payments"
            ADD CONSTRAINT "fico_ap_payments_bankStatementLineId_fkey"
            FOREIGN KEY ("bankStatementLineId") REFERENCES "fico_treasury_bank_statement_lines"("id")
            ON DELETE SET NULL ON UPDATE CASCADE;
    END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS "fico_ap_payments_bankClearingJournalEntryId_key"
    ON "fico_ap_payments"("bankClearingJournalEntryId");
CREATE UNIQUE INDEX IF NOT EXISTS "fico_ap_payments_bankStatementLineId_key"
    ON "fico_ap_payments"("bankStatementLineId");
CREATE INDEX IF NOT EXISTS "fico_ap_payments_companyId_executionStatus_idx"
    ON "fico_ap_payments"("companyId", "executionStatus");
CREATE INDEX IF NOT EXISTS "fico_ap_payments_companyId_postingStatus_idx"
    ON "fico_ap_payments"("companyId", "postingStatus");
CREATE INDEX IF NOT EXISTS "fico_ap_payments_companyId_bankReconStatus_idx"
    ON "fico_ap_payments"("companyId", "bankReconStatus");
CREATE INDEX IF NOT EXISTS "fico_ap_payments_branchId_idx"
    ON "fico_ap_payments"("branchId");
