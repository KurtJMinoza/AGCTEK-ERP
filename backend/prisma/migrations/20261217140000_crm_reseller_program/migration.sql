-- Reseller program (registration, approval, referral capture). Pricing and rebates are later phases.

CREATE TABLE "crm_reseller_program_settings" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "createdBy" TEXT,
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "crm_reseller_program_settings_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "crm_reseller_program_settings_companyId_key" ON "crm_reseller_program_settings"("companyId");
ALTER TABLE "crm_reseller_program_settings" ADD CONSTRAINT "crm_reseller_program_settings_companyId_fkey"
    FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "crm_reseller_tiers" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "packageAmount" DECIMAL(18,2) NOT NULL,
    "discountPct" DECIMAL(5,2) NOT NULL,
    "rebatePct" DECIMAL(5,2) NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "effectiveFrom" DATE NOT NULL,
    "createdBy" TEXT,
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "crm_reseller_tiers_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "crm_reseller_tiers_companyId_code_effectiveFrom_key"
    ON "crm_reseller_tiers"("companyId", "code", "effectiveFrom");
CREATE INDEX "crm_reseller_tiers_companyId_isActive_idx" ON "crm_reseller_tiers"("companyId", "isActive");
ALTER TABLE "crm_reseller_tiers" ADD CONSTRAINT "crm_reseller_tiers_companyId_fkey"
    FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "crm_reseller_code_counters" (
    "companyId" TEXT NOT NULL,
    "lastValue" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "crm_reseller_code_counters_pkey" PRIMARY KEY ("companyId")
);
ALTER TABLE "crm_reseller_code_counters" ADD CONSTRAINT "crm_reseller_code_counters_companyId_fkey"
    FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "crm_reseller_profiles" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "resellerCode" TEXT NOT NULL,
    "tierId" TEXT NOT NULL,
    "registrationId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "activatedAt" TIMESTAMP(3) NOT NULL,
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "crm_reseller_profiles_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "crm_reseller_profiles_registrationId_key" ON "crm_reseller_profiles"("registrationId");
CREATE UNIQUE INDEX "crm_reseller_profiles_companyId_customerId_key" ON "crm_reseller_profiles"("companyId", "customerId");
CREATE UNIQUE INDEX "crm_reseller_profiles_companyId_resellerCode_key" ON "crm_reseller_profiles"("companyId", "resellerCode");
CREATE INDEX "crm_reseller_profiles_companyId_status_idx" ON "crm_reseller_profiles"("companyId", "status");

CREATE TABLE "crm_reseller_registrations" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "leadId" TEXT,
    "customerId" TEXT,
    "fullName" TEXT NOT NULL,
    "nickname" TEXT NOT NULL,
    "businessName" TEXT NOT NULL,
    "mobile" TEXT NOT NULL,
    "email" TEXT,
    "fbAccount" TEXT NOT NULL,
    "messagingHandle" TEXT NOT NULL,
    "cityProvince" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "tierId" TEXT NOT NULL,
    "packageAmount" DECIMAL(18,2) NOT NULL,
    "discountPct" DECIMAL(5,2) NOT NULL,
    "rebatePct" DECIMAL(5,2) NOT NULL,
    "recruiterProfileId" TEXT,
    "referralSource" TEXT NOT NULL,
    "referralSourceOther" TEXT,
    "paymentMethod" TEXT NOT NULL,
    "paymentReference" TEXT,
    "paymentAmount" DECIMAL(18,2) NOT NULL,
    "verifiedBy" TEXT,
    "verifiedAt" TIMESTAMP(3),
    "preferredCourier" TEXT NOT NULL,
    "deliveryAddress" TEXT NOT NULL,
    "shippingFee" DECIMAL(18,2) NOT NULL,
    "confirmedDetails" BOOLEAN NOT NULL,
    "acceptedTerms" BOOLEAN NOT NULL,
    "signedAt" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "approvedBy" TEXT,
    "approvedAt" TIMESTAMP(3),
    "rejectedReason" TEXT,
    "createdBy" TEXT,
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "crm_reseller_registrations_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "crm_reseller_registrations_companyId_status_idx" ON "crm_reseller_registrations"("companyId", "status");
CREATE INDEX "crm_reseller_registrations_companyId_email_idx" ON "crm_reseller_registrations"("companyId", "email");
CREATE INDEX "crm_reseller_registrations_companyId_mobile_idx" ON "crm_reseller_registrations"("companyId", "mobile");
CREATE INDEX "crm_reseller_registrations_companyId_fbAccount_idx" ON "crm_reseller_registrations"("companyId", "fbAccount");
CREATE INDEX "crm_reseller_registrations_leadId_idx" ON "crm_reseller_registrations"("leadId");
CREATE INDEX "crm_reseller_registrations_customerId_idx" ON "crm_reseller_registrations"("customerId");

ALTER TABLE "crm_reseller_profiles" ADD CONSTRAINT "crm_reseller_profiles_companyId_fkey"
    FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "crm_reseller_profiles" ADD CONSTRAINT "crm_reseller_profiles_customerId_fkey"
    FOREIGN KEY ("customerId") REFERENCES "sd_customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "crm_reseller_profiles" ADD CONSTRAINT "crm_reseller_profiles_tierId_fkey"
    FOREIGN KEY ("tierId") REFERENCES "crm_reseller_tiers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "crm_reseller_profiles" ADD CONSTRAINT "crm_reseller_profiles_registrationId_fkey"
    FOREIGN KEY ("registrationId") REFERENCES "crm_reseller_registrations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "crm_reseller_registrations" ADD CONSTRAINT "crm_reseller_registrations_companyId_fkey"
    FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "crm_reseller_registrations" ADD CONSTRAINT "crm_reseller_registrations_leadId_fkey"
    FOREIGN KEY ("leadId") REFERENCES "crm_leads"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "crm_reseller_registrations" ADD CONSTRAINT "crm_reseller_registrations_customerId_fkey"
    FOREIGN KEY ("customerId") REFERENCES "sd_customers"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "crm_reseller_registrations" ADD CONSTRAINT "crm_reseller_registrations_tierId_fkey"
    FOREIGN KEY ("tierId") REFERENCES "crm_reseller_tiers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "crm_reseller_registrations" ADD CONSTRAINT "crm_reseller_registrations_recruiterProfileId_fkey"
    FOREIGN KEY ("recruiterProfileId") REFERENCES "crm_reseller_profiles"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "crm_customer_referrals" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "recruiterProfileId" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "capturedBy" TEXT NOT NULL,
    "capturedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "crm_customer_referrals_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "crm_customer_referrals_companyId_customerId_key" ON "crm_customer_referrals"("companyId", "customerId");
CREATE INDEX "crm_customer_referrals_recruiterProfileId_idx" ON "crm_customer_referrals"("recruiterProfileId");
ALTER TABLE "crm_customer_referrals" ADD CONSTRAINT "crm_customer_referrals_companyId_fkey"
    FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "crm_customer_referrals" ADD CONSTRAINT "crm_customer_referrals_customerId_fkey"
    FOREIGN KEY ("customerId") REFERENCES "sd_customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "crm_customer_referrals" ADD CONSTRAINT "crm_customer_referrals_recruiterProfileId_fkey"
    FOREIGN KEY ("recruiterProfileId") REFERENCES "crm_reseller_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "crm_leads" ADD COLUMN "referredByProfileId" TEXT;
CREATE INDEX "crm_leads_referredByProfileId_idx" ON "crm_leads"("referredByProfileId");
ALTER TABLE "crm_leads" ADD CONSTRAINT "crm_leads_referredByProfileId_fkey"
    FOREIGN KEY ("referredByProfileId") REFERENCES "crm_reseller_profiles"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Extend the existing CRM audit feed and attachment parents. Do not replace them.
ALTER TABLE "crm_messages" ADD COLUMN "resellerRegistrationId" TEXT;
ALTER TABLE "crm_messages" ADD COLUMN "resellerSettingsId" TEXT;
ALTER TABLE "crm_messages" ADD COLUMN "resellerTierId" TEXT;
ALTER TABLE "crm_messages" ADD COLUMN "customerReferralId" TEXT;
ALTER TABLE "crm_messages" DROP CONSTRAINT "crm_messages_parent_check";
ALTER TABLE "crm_messages" ADD CONSTRAINT "crm_messages_parent_check"
    CHECK (num_nonnulls(
        "opportunityId", "leadId", "ticketId",
        "resellerRegistrationId", "resellerSettingsId", "resellerTierId", "customerReferralId"
    ) >= 1);
ALTER TABLE "crm_messages" ADD CONSTRAINT "crm_messages_resellerRegistrationId_fkey"
    FOREIGN KEY ("resellerRegistrationId") REFERENCES "crm_reseller_registrations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "crm_messages" ADD CONSTRAINT "crm_messages_resellerSettingsId_fkey"
    FOREIGN KEY ("resellerSettingsId") REFERENCES "crm_reseller_program_settings"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "crm_messages" ADD CONSTRAINT "crm_messages_resellerTierId_fkey"
    FOREIGN KEY ("resellerTierId") REFERENCES "crm_reseller_tiers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "crm_messages" ADD CONSTRAINT "crm_messages_customerReferralId_fkey"
    FOREIGN KEY ("customerReferralId") REFERENCES "crm_customer_referrals"("id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE INDEX "crm_messages_resellerRegistrationId_createdAt_idx" ON "crm_messages"("resellerRegistrationId", "createdAt");
CREATE INDEX "crm_messages_resellerSettingsId_createdAt_idx" ON "crm_messages"("resellerSettingsId", "createdAt");
CREATE INDEX "crm_messages_resellerTierId_createdAt_idx" ON "crm_messages"("resellerTierId", "createdAt");
CREATE INDEX "crm_messages_customerReferralId_createdAt_idx" ON "crm_messages"("customerReferralId", "createdAt");

ALTER TABLE "crm_attachments" ADD COLUMN "resellerRegistrationId" TEXT;
ALTER TABLE "crm_attachments" DROP CONSTRAINT "crm_attachments_parent_check";
ALTER TABLE "crm_attachments" ADD CONSTRAINT "crm_attachments_parent_check"
    CHECK (num_nonnulls("ticketId", "opportunityId", "resellerRegistrationId") = 1);
ALTER TABLE "crm_attachments" ADD CONSTRAINT "crm_attachments_resellerRegistrationId_fkey"
    FOREIGN KEY ("resellerRegistrationId") REFERENCES "crm_reseller_registrations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE INDEX "crm_attachments_resellerRegistrationId_createdAt_idx" ON "crm_attachments"("resellerRegistrationId", "createdAt");

-- Starter catalog for companies that already exist. Later companies get tiers from the settings screen.
INSERT INTO "crm_reseller_tiers" (
    "id", "companyId", "code", "name", "packageAmount", "discountPct", "rebatePct", "isActive", "effectiveFrom", "createdAt", "updatedAt"
)
SELECT md5(c."id" || ':' || t.code), c."id", t.code, t.name, t.amount, t.discount, t.rebate, true, CURRENT_DATE, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "companies" c
CROSS JOIN (VALUES
    ('STARTER', 'Starter', 1488.00, 5.00, 2.00),
    ('REGULAR', 'Regular', 4488.00, 8.00, 3.00),
    ('PREMIUM', 'Premium', 9988.00, 10.00, 3.00)
) AS t(code, name, amount, discount, rebate)
WHERE NOT EXISTS (
    SELECT 1 FROM "crm_reseller_tiers" existing
    WHERE existing."companyId" = c."id" AND existing."code" = t.code
);

INSERT INTO "crm_reseller_code_counters" ("companyId", "lastValue")
SELECT "id", 0 FROM "companies"
ON CONFLICT ("companyId") DO NOTHING;
