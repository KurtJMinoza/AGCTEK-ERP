-- Phase 09 — supplier open-item branch dimension snapshot.

ALTER TABLE "fico_ap_open_items"
    ADD COLUMN IF NOT EXISTS "branchId" TEXT;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'fico_ap_open_items_branchId_fkey'
    ) THEN
        ALTER TABLE "fico_ap_open_items"
            ADD CONSTRAINT "fico_ap_open_items_branchId_fkey"
            FOREIGN KEY ("branchId") REFERENCES "branches"("id")
            ON DELETE SET NULL ON UPDATE CASCADE;
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS "fico_ap_open_items_companyId_branchId_status_idx"
    ON "fico_ap_open_items"("companyId", "branchId", "status");
