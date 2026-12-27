-- Reseller package sold as an SD order, paid tier upgrades, membership terms.

ALTER TABLE "crm_reseller_tiers"
    ADD COLUMN "packageProductId" TEXT,
    ADD COLUMN "upgradeProductId" TEXT;

ALTER TABLE "crm_reseller_tiers" ADD CONSTRAINT "crm_reseller_tiers_packageProductId_fkey"
    FOREIGN KEY ("packageProductId") REFERENCES "sd_products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "crm_reseller_tiers" ADD CONSTRAINT "crm_reseller_tiers_upgradeProductId_fkey"
    FOREIGN KEY ("upgradeProductId") REFERENCES "sd_products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "crm_reseller_registrations" ADD COLUMN "packageSalesOrderId" TEXT;
CREATE UNIQUE INDEX "crm_reseller_registrations_packageSalesOrderId_key"
    ON "crm_reseller_registrations"("packageSalesOrderId");
ALTER TABLE "crm_reseller_registrations" ADD CONSTRAINT "crm_reseller_registrations_packageSalesOrderId_fkey"
    FOREIGN KEY ("packageSalesOrderId") REFERENCES "sd_sales_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "crm_reseller_program_settings"
    ADD COLUMN "membershipMode" TEXT NOT NULL DEFAULT 'VOLUME_RENEWAL',
    ADD COLUMN "membershipTermMonths" INTEGER NOT NULL DEFAULT 12,
    ADD COLUMN "renewalMinPurchase" DECIMAL(18,2) NOT NULL DEFAULT 0,
    ADD COLUMN "renewalGraceDays" INTEGER NOT NULL DEFAULT 30;
ALTER TABLE "crm_reseller_program_settings" ADD CONSTRAINT "crm_reseller_program_settings_membership_check"
    CHECK ("membershipMode" IN ('VOLUME_RENEWAL', 'FIXED_TERM', 'LIFETIME')
        AND "membershipTermMonths" BETWEEN 1 AND 120
        AND "renewalMinPurchase" >= 0
        AND "renewalGraceDays" BETWEEN 0 AND 365);

ALTER TABLE "crm_reseller_profiles"
    ADD COLUMN "termStartedAt" TIMESTAMP(3),
    ADD COLUMN "termEndsAt" TIMESTAMP(3);
UPDATE "crm_reseller_profiles"
    SET "termStartedAt" = "activatedAt",
        "termEndsAt" = "activatedAt" + INTERVAL '12 months';
CREATE INDEX "crm_reseller_profiles_status_termEndsAt_idx" ON "crm_reseller_profiles"("status", "termEndsAt");
ALTER TABLE "crm_reseller_profiles" DROP CONSTRAINT "crm_reseller_profiles_status_check";
ALTER TABLE "crm_reseller_profiles" ADD CONSTRAINT "crm_reseller_profiles_status_check"
    CHECK ("status" IN ('ACTIVE', 'SUSPENDED', 'EXPIRED', 'TERMINATED'));

CREATE TABLE "crm_reseller_upgrades" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "profileId" TEXT NOT NULL,
    "fromTierId" TEXT NOT NULL,
    "toTierId" TEXT NOT NULL,
    "paidPackageAmount" DECIMAL(18,2) NOT NULL,
    "toPackageAmount" DECIMAL(18,2) NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "shippingFee" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "paymentMethod" TEXT NOT NULL,
    "paymentReference" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "verifiedBy" TEXT,
    "verifiedAt" TIMESTAMP(3),
    "approvedBy" TEXT,
    "approvedAt" TIMESTAMP(3),
    "rejectedReason" TEXT,
    "salesOrderId" TEXT,
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "crm_reseller_upgrades_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "crm_reseller_upgrades_status_check"
        CHECK ("status" IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED')),
    CONSTRAINT "crm_reseller_upgrades_amount_check"
        CHECK ("amount" > 0 AND "shippingFee" >= 0 AND "fromTierId" <> "toTierId")
);

CREATE UNIQUE INDEX "crm_reseller_upgrades_salesOrderId_key" ON "crm_reseller_upgrades"("salesOrderId");
CREATE INDEX "crm_reseller_upgrades_profileId_createdAt_idx" ON "crm_reseller_upgrades"("profileId", "createdAt");
CREATE INDEX "crm_reseller_upgrades_companyId_status_idx" ON "crm_reseller_upgrades"("companyId", "status");
-- One open upgrade per reseller.
CREATE UNIQUE INDEX "crm_reseller_upgrades_one_pending_per_profile"
    ON "crm_reseller_upgrades"("profileId") WHERE "status" = 'PENDING';

ALTER TABLE "crm_reseller_upgrades" ADD CONSTRAINT "crm_reseller_upgrades_companyId_fkey"
    FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "crm_reseller_upgrades" ADD CONSTRAINT "crm_reseller_upgrades_profileId_fkey"
    FOREIGN KEY ("profileId") REFERENCES "crm_reseller_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "crm_reseller_upgrades" ADD CONSTRAINT "crm_reseller_upgrades_fromTierId_fkey"
    FOREIGN KEY ("fromTierId") REFERENCES "crm_reseller_tiers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "crm_reseller_upgrades" ADD CONSTRAINT "crm_reseller_upgrades_toTierId_fkey"
    FOREIGN KEY ("toTierId") REFERENCES "crm_reseller_tiers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "crm_reseller_upgrades" ADD CONSTRAINT "crm_reseller_upgrades_salesOrderId_fkey"
    FOREIGN KEY ("salesOrderId") REFERENCES "sd_sales_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
