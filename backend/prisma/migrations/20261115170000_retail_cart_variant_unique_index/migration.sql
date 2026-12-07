-- Restored migration.
-- The original SQL for this migration was removed from the repository after it had
-- been applied to this database. Its only effect that was missing from the live
-- database is the retail cart unique index below, which is recreated idempotently.
CREATE UNIQUE INDEX IF NOT EXISTS "RetailCartItem_clientId_sku_key"
    ON "RetailCartItem"("clientId", "sku");
