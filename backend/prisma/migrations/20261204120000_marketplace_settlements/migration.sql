CREATE TABLE "sd_marketplace_settlements" (
    "id" TEXT NOT NULL,
    "settlementNumber" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "salesSourceId" TEXT NOT NULL,
    "treasuryAccountId" TEXT NOT NULL,
    "settlementDate" DATE NOT NULL,
    "postingDate" DATE NOT NULL,
    "referenceNumber" TEXT,
    "externalStatementId" TEXT,
    "grossReceivableAmount" DECIMAL(18,4) NOT NULL,
    "deductionTotal" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "netPayout" DECIMAL(18,4) NOT NULL,
    "matchedGrossAmount" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "unmatchedAmount" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "currencyCode" VARCHAR(3) NOT NULL DEFAULT 'PHP',
    "source" TEXT NOT NULL DEFAULT 'MANUAL',
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "matchingMode" TEXT NOT NULL DEFAULT 'FULL',
    "importFingerprint" TEXT NOT NULL,
    "journalEntryId" TEXT,
    "reversalJournalEntryId" TEXT,
    "arPaymentId" TEXT,
    "disputeReason" TEXT,
    "exceptionCode" TEXT,
    "exceptionMessage" TEXT,
    "reversalReason" TEXT,
    "postedAt" TIMESTAMP(3),
    "reversedAt" TIMESTAMP(3),
    "reversedBy" TEXT,
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "sd_marketplace_settlements_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "sd_marketplace_settlement_allocations" (
    "id" TEXT NOT NULL,
    "settlementId" TEXT NOT NULL,
    "transactionId" TEXT NOT NULL,
    "openItemId" TEXT NOT NULL,
    "amount" DECIMAL(18,4) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ALLOCATED',
    "reversedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "sd_marketplace_settlement_allocations_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "sd_marketplace_settlement_deductions" (
    "id" TEXT NOT NULL,
    "settlementId" TEXT NOT NULL,
    "classification" TEXT NOT NULL,
    "amount" DECIMAL(18,4) NOT NULL,
    "glAccountId" TEXT NOT NULL,
    "glAccountCode" TEXT,
    "description" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "sd_marketplace_settlement_deductions_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "fico_marketplace_deduction_accounts" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "salesSourceId" TEXT,
    "classification" TEXT NOT NULL,
    "glAccountId" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdBy" TEXT,
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "fico_marketplace_deduction_accounts_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "sd_marketplace_settlements_settlementNumber_key" ON "sd_marketplace_settlements"("settlementNumber");
CREATE UNIQUE INDEX "sd_marketplace_settlements_importFingerprint_key" ON "sd_marketplace_settlements"("importFingerprint");
CREATE UNIQUE INDEX "sd_marketplace_settlements_journalEntryId_key" ON "sd_marketplace_settlements"("journalEntryId");
CREATE UNIQUE INDEX "sd_marketplace_settlements_reversalJournalEntryId_key" ON "sd_marketplace_settlements"("reversalJournalEntryId");
CREATE UNIQUE INDEX "sd_marketplace_settlements_arPaymentId_key" ON "sd_marketplace_settlements"("arPaymentId");
CREATE UNIQUE INDEX "sd_marketplace_settlements_companyId_salesSourceId_referenceNumber_key" ON "sd_marketplace_settlements"("companyId", "salesSourceId", "referenceNumber");
CREATE INDEX "sd_marketplace_settlements_companyId_status_settlementDate_idx" ON "sd_marketplace_settlements"("companyId", "status", "settlementDate");
CREATE INDEX "sd_marketplace_settlements_salesSourceId_settlementDate_idx" ON "sd_marketplace_settlements"("salesSourceId", "settlementDate");
CREATE INDEX "sd_marketplace_settlements_treasuryAccountId_settlementDate_idx" ON "sd_marketplace_settlements"("treasuryAccountId", "settlementDate");

CREATE UNIQUE INDEX "sd_marketplace_settlement_allocations_settlementId_transactionId_key" ON "sd_marketplace_settlement_allocations"("settlementId", "transactionId");
CREATE INDEX "sd_marketplace_settlement_allocations_transactionId_status_idx" ON "sd_marketplace_settlement_allocations"("transactionId", "status");
CREATE INDEX "sd_marketplace_settlement_allocations_openItemId_status_idx" ON "sd_marketplace_settlement_allocations"("openItemId", "status");
CREATE INDEX "sd_marketplace_settlement_deductions_settlementId_idx" ON "sd_marketplace_settlement_deductions"("settlementId");
CREATE INDEX "sd_marketplace_settlement_deductions_classification_idx" ON "sd_marketplace_settlement_deductions"("classification");
CREATE UNIQUE INDEX "fico_marketplace_deduction_accounts_companyId_salesSourceId_classification_key" ON "fico_marketplace_deduction_accounts"("companyId", "salesSourceId", "classification");
CREATE INDEX "fico_marketplace_deduction_accounts_companyId_classification_isActive_idx" ON "fico_marketplace_deduction_accounts"("companyId", "classification", "isActive");

ALTER TABLE "sd_marketplace_settlements" ADD CONSTRAINT "sd_marketplace_settlements_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "sd_marketplace_settlements" ADD CONSTRAINT "sd_marketplace_settlements_salesSourceId_fkey" FOREIGN KEY ("salesSourceId") REFERENCES "sd_sales_sources"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "sd_marketplace_settlements" ADD CONSTRAINT "sd_marketplace_settlements_treasuryAccountId_fkey" FOREIGN KEY ("treasuryAccountId") REFERENCES "fico_treasury_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "sd_marketplace_settlement_allocations" ADD CONSTRAINT "sd_marketplace_settlement_allocations_settlementId_fkey" FOREIGN KEY ("settlementId") REFERENCES "sd_marketplace_settlements"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "sd_marketplace_settlement_allocations" ADD CONSTRAINT "sd_marketplace_settlement_allocations_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "sd_ext_platform_transactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "sd_marketplace_settlement_allocations" ADD CONSTRAINT "sd_marketplace_settlement_allocations_openItemId_fkey" FOREIGN KEY ("openItemId") REFERENCES "fico_ar_open_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "sd_marketplace_settlement_deductions" ADD CONSTRAINT "sd_marketplace_settlement_deductions_settlementId_fkey" FOREIGN KEY ("settlementId") REFERENCES "sd_marketplace_settlements"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "sd_marketplace_settlement_deductions" ADD CONSTRAINT "sd_marketplace_settlement_deductions_glAccountId_fkey" FOREIGN KEY ("glAccountId") REFERENCES "fico_gl_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "fico_marketplace_deduction_accounts" ADD CONSTRAINT "fico_marketplace_deduction_accounts_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "fico_marketplace_deduction_accounts" ADD CONSTRAINT "fico_marketplace_deduction_accounts_salesSourceId_fkey" FOREIGN KEY ("salesSourceId") REFERENCES "sd_sales_sources"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "fico_marketplace_deduction_accounts" ADD CONSTRAINT "fico_marketplace_deduction_accounts_glAccountId_fkey" FOREIGN KEY ("glAccountId") REFERENCES "fico_gl_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
