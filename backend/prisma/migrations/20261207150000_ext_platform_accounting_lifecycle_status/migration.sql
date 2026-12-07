-- Marketplace imports do not prove whether the buyer paid. Preserve explicit
-- non-default states while correcting values that were inferred from an absent payout.
ALTER TABLE "sd_ext_platform_transactions"
    ALTER COLUMN "paymentStatus" SET DEFAULT 'UNKNOWN';

UPDATE "sd_ext_platform_transactions"
SET "paymentStatus" = 'UNKNOWN'
WHERE "paymentStatus" = 'UNPAID';
