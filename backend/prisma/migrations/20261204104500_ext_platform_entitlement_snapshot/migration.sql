-- Snapshot the payout entitlement policy on the SD transaction so later
-- sales-source configuration changes cannot alter an existing sale's posting.

ALTER TABLE "sd_ext_platform_transactions"
    ADD COLUMN IF NOT EXISTS "paymentEntitlementPolicy" TEXT NOT NULL DEFAULT 'UNCONDITIONAL_AT_REVENUE';

UPDATE "sd_ext_platform_transactions" AS tx
SET "paymentEntitlementPolicy" = source."paymentEntitlementPolicy"
FROM "sd_sales_sources" AS source
WHERE source."id" = tx."salesSourceId"
  AND tx."paymentEntitlementPolicy" = 'UNCONDITIONAL_AT_REVENUE'
  AND source."paymentEntitlementPolicy" <> 'UNCONDITIONAL_AT_REVENUE';

CREATE INDEX IF NOT EXISTS "sd_ext_platform_transactions_paymentEntitlementPolicy_idx"
    ON "sd_ext_platform_transactions"("paymentEntitlementPolicy");
