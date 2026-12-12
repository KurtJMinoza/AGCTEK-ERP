ALTER TABLE "Shipment" ADD COLUMN IF NOT EXISTS "branchId" TEXT;
ALTER TABLE "Shipment" ADD COLUMN IF NOT EXISTS "externalOrderRef" TEXT;
ALTER TABLE "Shipment" ADD COLUMN IF NOT EXISTS "externalPlatformName" TEXT;
ALTER TABLE "Shipment" ADD COLUMN IF NOT EXISTS "sourceModule" TEXT;
ALTER TABLE "Shipment" ADD COLUMN IF NOT EXISTS "sourceDocumentType" TEXT;
ALTER TABLE "Shipment" ADD COLUMN IF NOT EXISTS "sourceDocumentId" TEXT;

CREATE INDEX IF NOT EXISTS "Shipment_sourceModule_sourceDocumentType_sourceDocumentId_idx"
    ON "Shipment"("sourceModule", "sourceDocumentType", "sourceDocumentId");

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'Shipment_branchId_fkey'
    ) THEN
        ALTER TABLE "Shipment"
            ADD CONSTRAINT "Shipment_branchId_fkey"
            FOREIGN KEY ("branchId") REFERENCES "branches"("id")
            ON DELETE SET NULL ON UPDATE CASCADE;
    END IF;
END $$;
