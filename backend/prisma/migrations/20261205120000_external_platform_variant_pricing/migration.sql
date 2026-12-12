-- Variant-specific prices refine a shop/product rule. Product-level rules
-- remain valid fallbacks when no matching variant rule exists.
ALTER TABLE "sd_external_platform_shop_prices"
ADD COLUMN "variantId" TEXT;

ALTER TABLE "sd_ext_platform_transaction_lines"
ADD COLUMN "pricingRuleId" TEXT;

DROP INDEX IF EXISTS "sd_external_platform_shop_prices_shopId_productId_validFrom_key";

CREATE UNIQUE INDEX "sd_ext_shop_price_product_start_key"
ON "sd_external_platform_shop_prices" ("shopId", "productId", "validFrom")
WHERE "variantId" IS NULL;

CREATE UNIQUE INDEX "sd_ext_shop_price_variant_start_key"
ON "sd_external_platform_shop_prices" ("shopId", "productId", "variantId", "validFrom")
WHERE "variantId" IS NOT NULL;

CREATE INDEX "sd_external_platform_shop_prices_shop_product_variant_active_dates_idx"
ON "sd_external_platform_shop_prices" ("shopId", "productId", "variantId", "isActive", "validFrom", "validTo");

ALTER TABLE "sd_external_platform_shop_prices"
ADD CONSTRAINT "sd_external_platform_shop_prices_variantId_fkey"
FOREIGN KEY ("variantId") REFERENCES "sd_product_variants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- External order references are unique within the connected shop. Legacy rows
-- without a shop remain unique by source and company.
DROP INDEX IF EXISTS "sd_ext_platform_transactions_salesSourceId_companyId_externalOrderRef_key";

CREATE UNIQUE INDEX "sd_ext_platform_transactions_shop_company_ref_key"
ON "sd_ext_platform_transactions" ("shopId", "companyId", "externalOrderRef")
WHERE "shopId" IS NOT NULL AND "externalOrderRef" IS NOT NULL;

CREATE UNIQUE INDEX "sd_ext_platform_transactions_source_company_ref_key"
ON "sd_ext_platform_transactions" ("salesSourceId", "companyId", "externalOrderRef")
WHERE "shopId" IS NULL AND "externalOrderRef" IS NOT NULL;
