-- Phase 11: AR collections workbench fields + payment attachments.

ALTER TABLE "fico_ar_payments"
    ADD COLUMN IF NOT EXISTS "postingDate" DATE,
    ADD COLUMN IF NOT EXISTS "remarks" TEXT,
    ADD COLUMN IF NOT EXISTS "treasuryAccountId" TEXT;

UPDATE "fico_ar_payments"
SET "postingDate" = "paymentDate"
WHERE "postingDate" IS NULL;

ALTER TABLE "fico_ar_payments"
    ALTER COLUMN "postingDate" SET NOT NULL;

CREATE TABLE IF NOT EXISTS "fico_ar_payment_attachments" (
    "id" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "documentType" VARCHAR(40) NOT NULL DEFAULT 'OTHER',
    "fileName" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "storageKey" TEXT NOT NULL,
    "mimeType" TEXT,
    "fileSize" INTEGER,
    "uploadedBy" TEXT,
    "uploadedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "fico_ar_payment_attachments_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "fico_ar_payment_attachments_paymentId_deletedAt_idx"
    ON "fico_ar_payment_attachments"("paymentId", "deletedAt");

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'fico_ar_payment_attachments_paymentId_fkey'
    ) THEN
        ALTER TABLE "fico_ar_payment_attachments"
            ADD CONSTRAINT "fico_ar_payment_attachments_paymentId_fkey"
            FOREIGN KEY ("paymentId") REFERENCES "fico_ar_payments"("id")
            ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;
