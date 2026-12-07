-- External platform fulfillment hardening.
-- Keep the original workflow migration immutable; these indexes and the
-- warehouse integrity constraint are deployed as a follow-up migration.

UPDATE "sd_ext_platform_transactions"
SET "status" = 'COMPLETED'
WHERE "status" = 'APPROVED'
  AND "fulfillmentStatus" = 'COMPLETED';

CREATE INDEX IF NOT EXISTS "sd_ext_platform_transactions_companyId_warehouseId_idx"
    ON "sd_ext_platform_transactions"("companyId", "warehouseId");

CREATE INDEX IF NOT EXISTS "sd_ext_platform_transaction_lines_warehouseId_idx"
    ON "sd_ext_platform_transaction_lines"("warehouseId");

CREATE INDEX IF NOT EXISTS "sd_ext_platform_transaction_lines_storageBinId_idx"
    ON "sd_ext_platform_transaction_lines"("storageBinId");

CREATE INDEX IF NOT EXISTS "sd_ext_platform_transaction_lines_reservationLineId_idx"
    ON "sd_ext_platform_transaction_lines"("reservationLineId");

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'sd_ext_platform_transactions_warehouseId_fkey'
    ) THEN
        ALTER TABLE "sd_ext_platform_transactions"
            ADD CONSTRAINT "sd_ext_platform_transactions_warehouseId_fkey"
            FOREIGN KEY ("warehouseId") REFERENCES "warehouses"("id")
            ON DELETE RESTRICT ON UPDATE CASCADE;
    END IF;
END $$;
