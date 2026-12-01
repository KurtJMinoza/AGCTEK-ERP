-- POS transaction business date (session override + sale snapshot + correction audit).

ALTER TABLE "sd_pos_sessions"
    ADD COLUMN IF NOT EXISTS "businessDate" TIMESTAMP(3),
    ADD COLUMN IF NOT EXISTS "businessDateReason" VARCHAR(500),
    ADD COLUMN IF NOT EXISTS "businessDateSetBy" TEXT,
    ADD COLUMN IF NOT EXISTS "businessDateSetAt" TIMESTAMP(3);

ALTER TABLE "sd_sales_orders"
    ADD COLUMN IF NOT EXISTS "transactionDate" TIMESTAMP(3),
    ADD COLUMN IF NOT EXISTS "originalTransactionDate" TIMESTAMP(3),
    ADD COLUMN IF NOT EXISTS "transactionDateCorrectedAt" TIMESTAMP(3),
    ADD COLUMN IF NOT EXISTS "transactionDateCorrectedBy" TEXT,
    ADD COLUMN IF NOT EXISTS "transactionDateCorrectionReason" VARCHAR(500);

CREATE INDEX IF NOT EXISTS "sd_sales_orders_transactionDate_idx"
    ON "sd_sales_orders"("transactionDate");

CREATE INDEX IF NOT EXISTS "sd_pos_sessions_businessDate_idx"
    ON "sd_pos_sessions"("businessDate");
