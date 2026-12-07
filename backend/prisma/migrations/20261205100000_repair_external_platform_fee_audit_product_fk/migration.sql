-- Repair the fee audit table to match the Prisma model.
-- Fee rules may be scoped to a product, so the audit row must retain that
-- product reference without preventing product deletion.
ALTER TABLE "sd_external_platform_fee_audit_logs"
ADD COLUMN IF NOT EXISTS "sdProductId" TEXT;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'sd_external_platform_fee_audit_logs_sdProductId_fkey'
    ) THEN
        ALTER TABLE "sd_external_platform_fee_audit_logs"
        ADD CONSTRAINT "sd_external_platform_fee_audit_logs_sdProductId_fkey"
        FOREIGN KEY ("sdProductId") REFERENCES "sd_products"("id")
        ON DELETE SET NULL ON UPDATE CASCADE;
    END IF;
END $$;
