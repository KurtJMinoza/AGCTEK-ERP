ALTER TABLE "sd_external_platform_fee_rules"
  ADD COLUMN "productIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
