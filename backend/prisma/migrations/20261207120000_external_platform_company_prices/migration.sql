-- Support platform/company product prices without requiring a connected shop.
ALTER TABLE "sd_external_platform_shop_prices"
  ADD COLUMN "salesSourceId" TEXT,
  ADD COLUMN "companyId" TEXT;

UPDATE "sd_external_platform_shop_prices" AS price
SET "salesSourceId" = shop."salesSourceId",
    "companyId" = shop."companyId"
FROM "sd_external_platform_shops" AS shop
WHERE price."shopId" = shop."id";

ALTER TABLE "sd_external_platform_shop_prices"
  ALTER COLUMN "salesSourceId" SET NOT NULL,
  ALTER COLUMN "companyId" SET NOT NULL,
  ALTER COLUMN "shopId" DROP NOT NULL;

ALTER TABLE "sd_external_platform_shop_prices"
  ADD CONSTRAINT "sd_external_platform_shop_prices_salesSourceId_fkey"
    FOREIGN KEY ("salesSourceId") REFERENCES "sd_sales_sources"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "sd_external_platform_shop_prices_companyId_fkey"
    FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE INDEX "sd_ext_shop_price_company_scope_dates_idx"
  ON "sd_external_platform_shop_prices" ("salesSourceId", "companyId", "productId", "variantId", "isActive", "validFrom", "validTo");
CREATE INDEX "sd_ext_shop_price_full_scope_dates_idx"
  ON "sd_external_platform_shop_prices" ("salesSourceId", "companyId", "shopId", "productId", "variantId", "isActive", "validFrom", "validTo");
CREATE UNIQUE INDEX "sd_ext_company_price_product_start_key"
  ON "sd_external_platform_shop_prices" ("salesSourceId", "companyId", "productId", "validFrom")
  WHERE "shopId" IS NULL AND "variantId" IS NULL;
CREATE UNIQUE INDEX "sd_ext_company_price_variant_start_key"
  ON "sd_external_platform_shop_prices" ("salesSourceId", "companyId", "productId", "variantId", "validFrom")
  WHERE "shopId" IS NULL AND "variantId" IS NOT NULL;
