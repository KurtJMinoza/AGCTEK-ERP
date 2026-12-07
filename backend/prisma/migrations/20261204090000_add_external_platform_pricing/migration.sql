-- Optional SD price lists for external sales sources. POS and standard SD
-- pricing intentionally do not read these tables.
CREATE TABLE "sd_external_platform_prices" (
    "id" TEXT NOT NULL,
    "salesSourceId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "price" DECIMAL(18,2) NOT NULL,
    "validFrom" DATE NOT NULL,
    "validTo" DATE,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdBy" TEXT,
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "sd_external_platform_prices_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "sd_external_platform_prices_salesSourceId_productId_validFrom_key"
ON "sd_external_platform_prices"("salesSourceId", "productId", "validFrom");
CREATE INDEX "sd_external_platform_prices_salesSourceId_productId_isActive_validFrom_validTo_idx"
ON "sd_external_platform_prices"("salesSourceId", "productId", "isActive", "validFrom", "validTo");
CREATE INDEX "sd_external_platform_prices_productId_isActive_idx"
ON "sd_external_platform_prices"("productId", "isActive");

ALTER TABLE "sd_external_platform_prices"
ADD CONSTRAINT "sd_external_platform_prices_salesSourceId_fkey"
FOREIGN KEY ("salesSourceId") REFERENCES "sd_sales_sources"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "sd_external_platform_prices"
ADD CONSTRAINT "sd_external_platform_prices_productId_fkey"
FOREIGN KEY ("productId") REFERENCES "sd_products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "sd_external_platform_price_audit_logs" (
    "id" TEXT NOT NULL,
    "priceId" TEXT,
    "salesSourceId" TEXT,
    "productId" TEXT,
    "action" TEXT NOT NULL,
    "previousValues" JSONB,
    "newValues" JSONB,
    "performedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "sd_external_platform_price_audit_logs_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "sd_external_platform_price_audit_logs_salesSourceId_createdAt_idx"
ON "sd_external_platform_price_audit_logs"("salesSourceId", "createdAt");
CREATE INDEX "sd_external_platform_price_audit_logs_productId_createdAt_idx"
ON "sd_external_platform_price_audit_logs"("productId", "createdAt");
CREATE INDEX "sd_external_platform_price_audit_logs_priceId_createdAt_idx"
ON "sd_external_platform_price_audit_logs"("priceId", "createdAt");

ALTER TABLE "sd_external_platform_price_audit_logs"
ADD CONSTRAINT "sd_external_platform_price_audit_logs_priceId_fkey"
FOREIGN KEY ("priceId") REFERENCES "sd_external_platform_prices"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "sd_external_platform_price_audit_logs"
ADD CONSTRAINT "sd_external_platform_price_audit_logs_salesSourceId_fkey"
FOREIGN KEY ("salesSourceId") REFERENCES "sd_sales_sources"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "sd_external_platform_price_audit_logs"
ADD CONSTRAINT "sd_external_platform_price_audit_logs_productId_fkey"
FOREIGN KEY ("productId") REFERENCES "sd_products"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "sd_ext_platform_transaction_lines"
ADD COLUMN "originalSrp" DECIMAL(18,4),
ADD COLUMN "configuredPlatformPrice" DECIMAL(18,4),
ADD COLUMN "pricingSource" TEXT NOT NULL DEFAULT 'DEFAULT_SRP',
ADD COLUMN "manualOverrideReason" TEXT;

-- Preserve historical transaction prices while enriching old lines with the
-- catalog SRP that was available at migration time. The existing unitPrice is
-- never recalculated.
UPDATE "sd_ext_platform_transaction_lines" AS line
SET "originalSrp" = product."price"
FROM "sd_products" AS product
WHERE line."productId" = product."id" AND line."originalSrp" IS NULL;

CREATE INDEX "sd_ext_platform_transaction_lines_pricingSource_idx"
ON "sd_ext_platform_transaction_lines"("pricingSource");
