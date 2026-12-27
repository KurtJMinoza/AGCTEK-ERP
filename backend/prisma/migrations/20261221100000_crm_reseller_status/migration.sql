-- Suspend, reactivate and terminate approved resellers. Additive only.
ALTER TABLE "crm_reseller_profiles" ADD COLUMN "statusReason" TEXT;
ALTER TABLE "crm_reseller_profiles" ADD COLUMN "statusChangedBy" TEXT;
ALTER TABLE "crm_reseller_profiles" ADD COLUMN "statusChangedAt" TIMESTAMP(3);

ALTER TABLE "crm_reseller_profiles" ADD CONSTRAINT "crm_reseller_profiles_status_check"
    CHECK ("status" IN ('ACTIVE', 'SUSPENDED', 'TERMINATED'));
