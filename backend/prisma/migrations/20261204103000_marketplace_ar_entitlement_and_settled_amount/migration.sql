-- Marketplace AR hardening: preserve buyer-payment/marketplace-settlement
-- separation and make conditional consideration configurable.

ALTER TABLE "sd_sales_sources"
    ADD COLUMN IF NOT EXISTS "paymentEntitlementPolicy" TEXT NOT NULL DEFAULT 'UNCONDITIONAL_AT_REVENUE';

ALTER TABLE "fico_ar_open_items"
    ADD COLUMN IF NOT EXISTS "settledAmount" DECIMAL(18,4) NOT NULL DEFAULT 0;

UPDATE "fico_ar_open_items"
SET "settledAmount" = GREATEST("originalAmount" - "openAmount", 0)
WHERE "settledAmount" = 0
  AND "originalAmount" > "openAmount";

CREATE INDEX IF NOT EXISTS "sd_sales_sources_paymentEntitlementPolicy_idx"
    ON "sd_sales_sources"("paymentEntitlementPolicy");
