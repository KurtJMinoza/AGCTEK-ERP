-- Remove the retired platform-wide price list and platform default pricing.
-- Shop-specific pricing remains the supported configurable layer.

DROP TABLE IF EXISTS "sd_external_platform_price_audit_logs";
DROP TABLE IF EXISTS "sd_external_platform_prices";

ALTER TABLE "sd_sales_sources"
DROP COLUMN IF EXISTS "defaultPricingMethod",
DROP COLUMN IF EXISTS "defaultPricingValue";
