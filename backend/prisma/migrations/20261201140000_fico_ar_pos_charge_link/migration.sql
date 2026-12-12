-- Link FICO AR open items to POS charge / unpaid POS sales (reuse pos-revenue journal; no second GL).
-- Also make sourceSalesInvoiceId nullable so POS rows need no SD invoice.
-- Idempotent: these columns/indexes may already have been created out-of-band.

ALTER TABLE "fico_ar_documents"
    ALTER COLUMN "sourceSalesInvoiceId" DROP NOT NULL;

ALTER TABLE "fico_ar_documents"
    ADD COLUMN IF NOT EXISTS "sourceSalesOrderId" TEXT,
    ADD COLUMN IF NOT EXISTS "sourcePosReceivableId" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "fico_ar_documents_sourceSalesOrderId_key"
    ON "fico_ar_documents"("sourceSalesOrderId");

CREATE UNIQUE INDEX IF NOT EXISTS "fico_ar_documents_sourcePosReceivableId_key"
    ON "fico_ar_documents"("sourcePosReceivableId");

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'fico_ar_documents_sourceSalesOrderId_fkey'
    ) THEN
        ALTER TABLE "fico_ar_documents"
            ADD CONSTRAINT "fico_ar_documents_sourceSalesOrderId_fkey"
            FOREIGN KEY ("sourceSalesOrderId") REFERENCES "sd_sales_orders"("id")
            ON DELETE RESTRICT ON UPDATE CASCADE;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'fico_ar_documents_sourcePosReceivableId_fkey'
    ) THEN
        ALTER TABLE "fico_ar_documents"
            ADD CONSTRAINT "fico_ar_documents_sourcePosReceivableId_fkey"
            FOREIGN KEY ("sourcePosReceivableId") REFERENCES "sd_pos_receivables"("id")
            ON DELETE RESTRICT ON UPDATE CASCADE;
    END IF;
END $$;
