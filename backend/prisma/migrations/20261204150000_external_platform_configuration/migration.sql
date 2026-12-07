-- Centralized SD configuration for platform/shop pricing and configurable deductions.
-- Configuration is snapshotted onto each transaction; it never changes POS or the catalog SRP.

ALTER TABLE "sd_sales_sources"
ADD COLUMN "defaultPricingMethod" TEXT NOT NULL DEFAULT 'STANDARD_SRP',
ADD COLUMN "defaultPricingValue" DECIMAL(18,4) NOT NULL DEFAULT 0;

ALTER TABLE "sd_external_platform_prices"
ADD COLUMN "pricingMethod" TEXT NOT NULL DEFAULT 'FIXED';

ALTER TABLE "sd_ext_platform_transactions"
ADD COLUMN "shopId" TEXT,
ADD COLUMN "platformFeesSource" TEXT NOT NULL DEFAULT 'CONFIGURED';

CREATE INDEX "sd_ext_platform_transactions_shopId_transactionDate_idx"
ON "sd_ext_platform_transactions"("shopId", "transactionDate");

CREATE TABLE "sd_external_platform_shops" (
    "id" TEXT NOT NULL,
    "salesSourceId" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "defaultPricingMethod" TEXT NOT NULL DEFAULT 'STANDARD_SRP',
    "defaultPricingValue" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "saleTaxPolicy" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdBy" TEXT,
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "sd_external_platform_shops_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "sd_external_platform_shops_salesSourceId_code_key"
ON "sd_external_platform_shops"("salesSourceId", "code");
CREATE INDEX "sd_external_platform_shops_companyId_isActive_idx"
ON "sd_external_platform_shops"("companyId", "isActive");
CREATE INDEX "sd_external_platform_shops_salesSourceId_isActive_idx"
ON "sd_external_platform_shops"("salesSourceId", "isActive");

CREATE TABLE "sd_external_platform_shop_prices" (
    "id" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "price" DECIMAL(18,2) NOT NULL,
    "pricingMethod" TEXT NOT NULL DEFAULT 'FIXED',
    "validFrom" DATE NOT NULL,
    "validTo" DATE,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdBy" TEXT,
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "sd_external_platform_shop_prices_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "sd_external_platform_shop_prices_shopId_productId_validFrom_key"
ON "sd_external_platform_shop_prices"("shopId", "productId", "validFrom");
CREATE INDEX "sd_external_platform_shop_prices_shopId_productId_isActive_validFrom_validTo_idx"
ON "sd_external_platform_shop_prices"("shopId", "productId", "isActive", "validFrom", "validTo");
CREATE INDEX "sd_external_platform_shop_prices_productId_isActive_idx"
ON "sd_external_platform_shop_prices"("productId", "isActive");

CREATE TABLE "sd_external_platform_fee_rules" (
    "id" TEXT NOT NULL,
    "salesSourceId" TEXT NOT NULL,
    "shopId" TEXT,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "classification" TEXT NOT NULL,
    "calculationMethod" TEXT NOT NULL DEFAULT 'PERCENTAGE',
    "calculationBasis" TEXT NOT NULL DEFAULT 'GROSS_SELLING_PRICE',
    "applicationScope" TEXT NOT NULL DEFAULT 'PER_ORDER',
    "rate" DECIMAL(18,6) NOT NULL DEFAULT 0,
    "fixedAmount" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "minimumAmount" DECIMAL(18,4),
    "maximumAmount" DECIMAL(18,4),
    "productId" TEXT,
    "productCategory" TEXT,
    "taxTreatment" TEXT NOT NULL DEFAULT 'NONE',
    "taxRate" DECIMAL(18,6) NOT NULL DEFAULT 0,
    "glAccountId" TEXT,
    "glAccountCode" TEXT,
    "validFrom" DATE NOT NULL,
    "validTo" DATE,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdBy" TEXT,
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "sd_external_platform_fee_rules_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "sd_external_platform_fee_rules_salesSourceId_shopId_code_validFrom_key"
ON "sd_external_platform_fee_rules"("salesSourceId", "shopId", "code", "validFrom");
CREATE INDEX "sd_external_platform_fee_rules_salesSourceId_shopId_isActive_validFrom_validTo_idx"
ON "sd_external_platform_fee_rules"("salesSourceId", "shopId", "isActive", "validFrom", "validTo");
CREATE INDEX "sd_external_platform_fee_rules_productId_productCategory_isActive_idx"
ON "sd_external_platform_fee_rules"("productId", "productCategory", "isActive");

CREATE TABLE "sd_external_platform_fee_audit_logs" (
    "id" TEXT NOT NULL,
    "feeRuleId" TEXT,
    "salesSourceId" TEXT,
    "shopId" TEXT,
    "action" TEXT NOT NULL,
    "previousValues" JSONB,
    "newValues" JSONB,
    "performedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "sd_external_platform_fee_audit_logs_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "sd_external_platform_fee_audit_logs_salesSourceId_createdAt_idx"
ON "sd_external_platform_fee_audit_logs"("salesSourceId", "createdAt");
CREATE INDEX "sd_external_platform_fee_audit_logs_shopId_createdAt_idx"
ON "sd_external_platform_fee_audit_logs"("shopId", "createdAt");
CREATE INDEX "sd_external_platform_fee_audit_logs_feeRuleId_createdAt_idx"
ON "sd_external_platform_fee_audit_logs"("feeRuleId", "createdAt");

CREATE TABLE "sd_external_platform_shop_audit_logs" (
    "id" TEXT NOT NULL,
    "shopId" TEXT,
    "salesSourceId" TEXT,
    "action" TEXT NOT NULL,
    "previousValues" JSONB,
    "newValues" JSONB,
    "performedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "sd_external_platform_shop_audit_logs_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "sd_external_platform_shop_audit_logs_salesSourceId_createdAt_idx"
ON "sd_external_platform_shop_audit_logs"("salesSourceId", "createdAt");
CREATE INDEX "sd_external_platform_shop_audit_logs_shopId_createdAt_idx"
ON "sd_external_platform_shop_audit_logs"("shopId", "createdAt");

CREATE TABLE "sd_external_platform_shop_price_audit_logs" (
    "id" TEXT NOT NULL,
    "priceId" TEXT,
    "shopId" TEXT,
    "productId" TEXT,
    "action" TEXT NOT NULL,
    "previousValues" JSONB,
    "newValues" JSONB,
    "performedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "sd_external_platform_shop_price_audit_logs_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "sd_external_platform_shop_price_audit_logs_shopId_createdAt_idx"
ON "sd_external_platform_shop_price_audit_logs"("shopId", "createdAt");
CREATE INDEX "sd_external_platform_shop_price_audit_logs_productId_createdAt_idx"
ON "sd_external_platform_shop_price_audit_logs"("productId", "createdAt");
CREATE INDEX "sd_external_platform_shop_price_audit_logs_priceId_createdAt_idx"
ON "sd_external_platform_shop_price_audit_logs"("priceId", "createdAt");

CREATE TABLE "sd_external_platform_transaction_fees" (
    "id" TEXT NOT NULL,
    "transactionId" TEXT NOT NULL,
    "sourceRuleId" TEXT,
    "lineNumber" INTEGER,
    "productId" TEXT,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "classification" TEXT NOT NULL,
    "calculationMethod" TEXT NOT NULL,
    "calculationBasis" TEXT NOT NULL,
    "applicationScope" TEXT NOT NULL,
    "rate" DECIMAL(18,6) NOT NULL DEFAULT 0,
    "fixedAmount" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "estimatedAmount" DECIMAL(18,4) NOT NULL,
    "actualAmount" DECIMAL(18,4),
    "taxAmount" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "taxTreatment" TEXT NOT NULL DEFAULT 'NONE',
    "taxRate" DECIMAL(18,6) NOT NULL DEFAULT 0,
    "glAccountId" TEXT,
    "glAccountCode" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "sd_external_platform_transaction_fees_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "sd_external_platform_transaction_fees_transactionId_idx"
ON "sd_external_platform_transaction_fees"("transactionId");
CREATE INDEX "sd_external_platform_transaction_fees_classification_idx"
ON "sd_external_platform_transaction_fees"("classification");

ALTER TABLE "sd_external_platform_shops"
ADD CONSTRAINT "sd_external_platform_shops_salesSourceId_fkey"
FOREIGN KEY ("salesSourceId") REFERENCES "sd_sales_sources"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "sd_external_platform_shops"
ADD CONSTRAINT "sd_external_platform_shops_companyId_fkey"
FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "sd_external_platform_shop_prices"
ADD CONSTRAINT "sd_external_platform_shop_prices_shopId_fkey"
FOREIGN KEY ("shopId") REFERENCES "sd_external_platform_shops"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "sd_external_platform_shop_prices"
ADD CONSTRAINT "sd_external_platform_shop_prices_productId_fkey"
FOREIGN KEY ("productId") REFERENCES "sd_products"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "sd_external_platform_fee_rules"
ADD CONSTRAINT "sd_external_platform_fee_rules_salesSourceId_fkey"
FOREIGN KEY ("salesSourceId") REFERENCES "sd_sales_sources"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "sd_external_platform_fee_rules"
ADD CONSTRAINT "sd_external_platform_fee_rules_shopId_fkey"
FOREIGN KEY ("shopId") REFERENCES "sd_external_platform_shops"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "sd_external_platform_fee_rules"
ADD CONSTRAINT "sd_external_platform_fee_rules_productId_fkey"
FOREIGN KEY ("productId") REFERENCES "sd_products"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "sd_external_platform_fee_rules"
ADD CONSTRAINT "sd_external_platform_fee_rules_glAccountId_fkey"
FOREIGN KEY ("glAccountId") REFERENCES "fico_gl_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "sd_external_platform_fee_audit_logs"
ADD CONSTRAINT "sd_external_platform_fee_audit_logs_feeRuleId_fkey"
FOREIGN KEY ("feeRuleId") REFERENCES "sd_external_platform_fee_rules"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "sd_external_platform_fee_audit_logs"
ADD CONSTRAINT "sd_external_platform_fee_audit_logs_salesSourceId_fkey"
FOREIGN KEY ("salesSourceId") REFERENCES "sd_sales_sources"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "sd_external_platform_fee_audit_logs"
ADD CONSTRAINT "sd_external_platform_fee_audit_logs_shopId_fkey"
FOREIGN KEY ("shopId") REFERENCES "sd_external_platform_shops"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "sd_external_platform_shop_audit_logs"
ADD CONSTRAINT "sd_external_platform_shop_audit_logs_shopId_fkey"
FOREIGN KEY ("shopId") REFERENCES "sd_external_platform_shops"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "sd_external_platform_shop_audit_logs"
ADD CONSTRAINT "sd_external_platform_shop_audit_logs_salesSourceId_fkey"
FOREIGN KEY ("salesSourceId") REFERENCES "sd_sales_sources"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "sd_external_platform_shop_price_audit_logs"
ADD CONSTRAINT "sd_external_platform_shop_price_audit_logs_priceId_fkey"
FOREIGN KEY ("priceId") REFERENCES "sd_external_platform_shop_prices"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "sd_external_platform_shop_price_audit_logs"
ADD CONSTRAINT "sd_external_platform_shop_price_audit_logs_shopId_fkey"
FOREIGN KEY ("shopId") REFERENCES "sd_external_platform_shops"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "sd_external_platform_shop_price_audit_logs"
ADD CONSTRAINT "sd_external_platform_shop_price_audit_logs_productId_fkey"
FOREIGN KEY ("productId") REFERENCES "sd_products"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "sd_external_platform_transaction_fees"
ADD CONSTRAINT "sd_external_platform_transaction_fees_transactionId_fkey"
FOREIGN KEY ("transactionId") REFERENCES "sd_ext_platform_transactions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "sd_external_platform_transaction_fees"
ADD CONSTRAINT "sd_external_platform_transaction_fees_sourceRuleId_fkey"
FOREIGN KEY ("sourceRuleId") REFERENCES "sd_external_platform_fee_rules"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "sd_external_platform_transaction_fees"
ADD CONSTRAINT "sd_external_platform_transaction_fees_glAccountId_fkey"
FOREIGN KEY ("glAccountId") REFERENCES "fico_gl_accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "sd_ext_platform_transactions"
ADD CONSTRAINT "sd_ext_platform_transactions_shopId_fkey"
FOREIGN KEY ("shopId") REFERENCES "sd_external_platform_shops"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
