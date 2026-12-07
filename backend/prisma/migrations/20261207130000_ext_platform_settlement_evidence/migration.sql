ALTER TABLE "sd_ext_platform_transactions"
ADD COLUMN "settlementEvidenceReference" TEXT;

ALTER TABLE "sd_marketplace_settlements"
ADD COLUMN "evidenceReference" TEXT;
