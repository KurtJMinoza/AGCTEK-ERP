ALTER TABLE "sd_external_platform_shops"
ADD COLUMN "marketplaceCustomerId" TEXT;
ALTER TABLE "sd_external_platform_shops"
ADD CONSTRAINT "sd_external_platform_shops_marketplaceCustomerId_fkey"
FOREIGN KEY ("marketplaceCustomerId") REFERENCES "sd_customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "sd_external_platform_fee_rules"
ADD COLUMN "companyId" TEXT,
ADD COLUMN "offsetDeterminationKey" TEXT NOT NULL DEFAULT 'CUSTOMER_RECON',
ADD COLUMN "offsetAccountId" TEXT,
ADD COLUMN "taxCodeId" TEXT,
ADD COLUMN "taxCalculationMethod" TEXT NOT NULL DEFAULT 'TAX_EXCLUSIVE',
ADD COLUMN "recognitionPolicy" TEXT NOT NULL DEFAULT 'AT_SETTLEMENT',
ADD COLUMN "recognitionMode" TEXT NOT NULL DEFAULT 'CONFIRMED',
ADD COLUMN "settlementDeductible" BOOLEAN NOT NULL DEFAULT TRUE,
ADD COLUMN "configurationVersion" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "sd_external_platform_fee_rules"
ADD CONSTRAINT "sd_external_platform_fee_rules_companyId_fkey"
FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "sd_external_platform_fee_rules"
ADD CONSTRAINT "sd_external_platform_fee_rules_offsetAccountId_fkey"
FOREIGN KEY ("offsetAccountId") REFERENCES "fico_gl_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "sd_external_platform_fee_rules"
ADD CONSTRAINT "sd_external_platform_fee_rules_taxCodeId_fkey"
FOREIGN KEY ("taxCodeId") REFERENCES "fico_tax_codes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
DROP INDEX "sd_external_platform_fee_rules_salesSourceId_shopId_code_validFrom_key";
CREATE UNIQUE INDEX "sd_external_platform_fee_rules_salesSourceId_companyId_shopId_productId_code_validFrom_key"
ON "sd_external_platform_fee_rules"("salesSourceId", "companyId", "shopId", "productId", "code", "validFrom");
DROP INDEX "sd_external_platform_fee_rules_salesSourceId_shopId_isActive_validFrom_validTo_idx";
CREATE INDEX "sd_external_platform_fee_rules_salesSourceId_companyId_shopId_isActive_validFrom_validTo_idx"
ON "sd_external_platform_fee_rules"("salesSourceId", "companyId", "shopId", "isActive", "validFrom", "validTo");

ALTER TABLE "sd_external_platform_transaction_fees"
ADD COLUMN "configurationVersion" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN "companyId" TEXT,
ADD COLUMN "calculationBase" DECIMAL(18,4) NOT NULL DEFAULT 0,
ADD COLUMN "offsetDeterminationKey" TEXT NOT NULL DEFAULT 'CUSTOMER_RECON',
ADD COLUMN "offsetAccountId" TEXT,
ADD COLUMN "offsetAccountCode" TEXT,
ADD COLUMN "taxCodeId" TEXT,
ADD COLUMN "taxCalculationMethod" TEXT NOT NULL DEFAULT 'TAX_EXCLUSIVE',
ADD COLUMN "recognitionPolicy" TEXT NOT NULL DEFAULT 'AT_SETTLEMENT',
ADD COLUMN "recognitionMode" TEXT NOT NULL DEFAULT 'CONFIRMED',
ADD COLUMN "settlementDeductible" BOOLEAN NOT NULL DEFAULT TRUE,
ADD COLUMN "postingStatus" TEXT NOT NULL DEFAULT 'NOT_POSTED',
ADD COLUMN "accountingEventId" TEXT,
ADD COLUMN "journalEntryId" TEXT;
ALTER TABLE "sd_external_platform_transaction_fees"
ADD CONSTRAINT "sd_external_platform_transaction_fees_taxCodeId_fkey"
FOREIGN KEY ("taxCodeId") REFERENCES "fico_tax_codes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "fico_ar_marketplace_fee_deductions" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "arDocumentId" TEXT NOT NULL,
    "journalEntryId" TEXT NOT NULL,
    "amount" DECIMAL(18,4) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'APPLIED',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "fico_ar_marketplace_fee_deductions_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "fico_ar_marketplace_fee_deductions_journalEntryId_key"
ON "fico_ar_marketplace_fee_deductions"("journalEntryId");
CREATE INDEX "fico_ar_marketplace_fee_deductions_companyId_arDocumentId_idx"
ON "fico_ar_marketplace_fee_deductions"("companyId", "arDocumentId");
ALTER TABLE "fico_ar_marketplace_fee_deductions"
ADD CONSTRAINT "fico_ar_marketplace_fee_deductions_companyId_fkey"
FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "fico_ar_marketplace_fee_deductions"
ADD CONSTRAINT "fico_ar_marketplace_fee_deductions_arDocumentId_fkey"
FOREIGN KEY ("arDocumentId") REFERENCES "fico_ar_documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "fico_ar_marketplace_fee_deductions"
ADD CONSTRAINT "fico_ar_marketplace_fee_deductions_journalEntryId_fkey"
FOREIGN KEY ("journalEntryId") REFERENCES "fico_journal_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
