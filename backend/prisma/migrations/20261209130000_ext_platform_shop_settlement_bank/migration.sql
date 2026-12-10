ALTER TABLE "sd_external_platform_shops"
ADD COLUMN "defaultSettlementTreasuryAccountId" TEXT;

ALTER TABLE "sd_external_platform_shops"
ADD CONSTRAINT "sd_external_platform_shops_defaultSettlementTreasuryAccountId_fkey"
FOREIGN KEY ("defaultSettlementTreasuryAccountId") REFERENCES "fico_treasury_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE INDEX "sd_external_platform_shops_defaultSettlementTreasuryAccountId_idx"
ON "sd_external_platform_shops"("defaultSettlementTreasuryAccountId");
