-- Reseller rebate ledger. Accrual is snapshotted; reversals are separate rows.

ALTER TABLE "crm_reseller_program_settings"
    ADD COLUMN "rebateBase" TEXT NOT NULL DEFAULT 'NET_PRODUCT',
    ADD COLUMN "packageEarnsRebate" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "rebateHoldDays" INTEGER NOT NULL DEFAULT 7,
    ADD COLUMN "rebateMaxMonths" INTEGER,
    ADD COLUMN "rebateMaxOrders" INTEGER;

CREATE TABLE "crm_reseller_rebates" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "salesOrderId" TEXT NOT NULL,
    "salesInvoiceId" TEXT,
    "referralId" TEXT NOT NULL,
    "recruiterProfileId" TEXT NOT NULL,
    "buyerCustomerId" TEXT NOT NULL,
    "rebatePct" DECIMAL(5,2) NOT NULL,
    "baseKind" TEXT NOT NULL,
    "baseAmount" DECIMAL(18,2) NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "reversedAmount" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "orderNumber" TEXT,
    "currency" TEXT NOT NULL DEFAULT 'PHP',
    "purchasedAt" TIMESTAMP(3) NOT NULL,
    "earnedAt" TIMESTAMP(3) NOT NULL,
    "payableAt" TIMESTAMP(3) NOT NULL,
    "approvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "crm_reseller_rebates_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "crm_reseller_rebates_salesOrderId_key" ON "crm_reseller_rebates"("salesOrderId");
CREATE INDEX "crm_reseller_rebates_companyId_status_idx" ON "crm_reseller_rebates"("companyId", "status");
CREATE INDEX "crm_reseller_rebates_recruiterProfileId_earnedAt_idx" ON "crm_reseller_rebates"("recruiterProfileId", "earnedAt");
CREATE INDEX "crm_reseller_rebates_status_payableAt_idx" ON "crm_reseller_rebates"("status", "payableAt");
CREATE INDEX "crm_reseller_rebates_referralId_idx" ON "crm_reseller_rebates"("referralId");

ALTER TABLE "crm_reseller_rebates" ADD CONSTRAINT "crm_reseller_rebates_companyId_fkey"
    FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "crm_reseller_rebates" ADD CONSTRAINT "crm_reseller_rebates_salesOrderId_fkey"
    FOREIGN KEY ("salesOrderId") REFERENCES "sd_sales_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "crm_reseller_rebates" ADD CONSTRAINT "crm_reseller_rebates_referralId_fkey"
    FOREIGN KEY ("referralId") REFERENCES "crm_customer_referrals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "crm_reseller_rebates" ADD CONSTRAINT "crm_reseller_rebates_recruiterProfileId_fkey"
    FOREIGN KEY ("recruiterProfileId") REFERENCES "crm_reseller_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "crm_reseller_rebates" ADD CONSTRAINT "crm_reseller_rebates_buyerCustomerId_fkey"
    FOREIGN KEY ("buyerCustomerId") REFERENCES "sd_customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "crm_reseller_rebate_reversals" (
    "id" TEXT NOT NULL,
    "rebateId" TEXT NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "reason" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "crm_reseller_rebate_reversals_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "crm_reseller_rebate_reversals_idempotencyKey_key" ON "crm_reseller_rebate_reversals"("idempotencyKey");
CREATE INDEX "crm_reseller_rebate_reversals_rebateId_idx" ON "crm_reseller_rebate_reversals"("rebateId");

ALTER TABLE "crm_reseller_rebate_reversals" ADD CONSTRAINT "crm_reseller_rebate_reversals_rebateId_fkey"
    FOREIGN KEY ("rebateId") REFERENCES "crm_reseller_rebates"("id") ON DELETE CASCADE ON UPDATE CASCADE;
