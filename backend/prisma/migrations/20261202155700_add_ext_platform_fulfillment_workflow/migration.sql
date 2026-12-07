-- External Platform Sales: Full Fulfillment Workflow, Separate Statuses, Revenue Recognition Policy, and Status Audit Trail

-- 1. Sales Source: configurable revenue recognition policy (ON_SHIPMENT | ON_DELIVERY | ON_COMPLETION)
ALTER TABLE "sd_sales_sources"
    ADD COLUMN IF NOT EXISTS "revenueRecognitionPolicy" TEXT NOT NULL DEFAULT 'ON_DELIVERY';

-- 2. External Platform Transaction Header: separate statuses & fulfillment lifecycle fields
ALTER TABLE "sd_ext_platform_transactions"
    ADD COLUMN IF NOT EXISTS "fulfillmentStatus" TEXT NOT NULL DEFAULT 'UNFULFILLED',
    ADD COLUMN IF NOT EXISTS "paymentStatus" TEXT NOT NULL DEFAULT 'UNPAID',
    ADD COLUMN IF NOT EXISTS "accountingStatus" TEXT NOT NULL DEFAULT 'NOT_POSTED',
    ADD COLUMN IF NOT EXISTS "warehouseId" TEXT,
    ADD COLUMN IF NOT EXISTS "confirmedBy" TEXT,
    ADD COLUMN IF NOT EXISTS "confirmedAt" TIMESTAMP(3),
    ADD COLUMN IF NOT EXISTS "pickingStartedAt" TIMESTAMP(3),
    ADD COLUMN IF NOT EXISTS "pickedBy" TEXT,
    ADD COLUMN IF NOT EXISTS "pickedAt" TIMESTAMP(3),
    ADD COLUMN IF NOT EXISTS "packingStartedAt" TIMESTAMP(3),
    ADD COLUMN IF NOT EXISTS "packedBy" TEXT,
    ADD COLUMN IF NOT EXISTS "packedAt" TIMESTAMP(3),
    ADD COLUMN IF NOT EXISTS "packingVerifiedBy" TEXT,
    ADD COLUMN IF NOT EXISTS "packingVerifiedAt" TIMESTAMP(3),
    ADD COLUMN IF NOT EXISTS "packageReference" TEXT,
    ADD COLUMN IF NOT EXISTS "packingNotes" TEXT,
    ADD COLUMN IF NOT EXISTS "shippedBy" TEXT,
    ADD COLUMN IF NOT EXISTS "shippedAt" TIMESTAMP(3),
    ADD COLUMN IF NOT EXISTS "trackingNumber" TEXT,
    ADD COLUMN IF NOT EXISTS "courierName" TEXT,
    ADD COLUMN IF NOT EXISTS "deliveredBy" TEXT,
    ADD COLUMN IF NOT EXISTS "deliveredAt" TIMESTAMP(3),
    ADD COLUMN IF NOT EXISTS "proofOfDeliveryRef" TEXT,
    ADD COLUMN IF NOT EXISTS "completedBy" TEXT,
    ADD COLUMN IF NOT EXISTS "completedAt" TIMESTAMP(3);

CREATE INDEX IF NOT EXISTS "sd_ext_platform_transactions_companyId_fulfillmentStatus_idx"
    ON "sd_ext_platform_transactions"("companyId", "fulfillmentStatus");

-- Backfill existing legacy APPROVED / CANCELLED rows
UPDATE "sd_ext_platform_transactions"
SET "fulfillmentStatus" = 'COMPLETED',
    "accountingStatus" = 'FULLY_POSTED'
WHERE "status" = 'APPROVED' AND "fulfillmentStatus" = 'UNFULFILLED';

UPDATE "sd_ext_platform_transactions"
SET "fulfillmentStatus" = 'CANCELLED'
WHERE "status" = 'CANCELLED' AND "fulfillmentStatus" = 'UNFULFILLED';

-- 3. External Platform Transaction Lines: per-line fulfillment quantities & location tracking
ALTER TABLE "sd_ext_platform_transaction_lines"
    ADD COLUMN IF NOT EXISTS "reservedQuantity" DECIMAL(18,4) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "pickedQuantity" DECIMAL(18,4) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "packedQuantity" DECIMAL(18,4) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "shippedQuantity" DECIMAL(18,4) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "warehouseId" TEXT,
    ADD COLUMN IF NOT EXISTS "storageBinId" TEXT,
    ADD COLUMN IF NOT EXISTS "reservationLineId" TEXT;

-- 4. Status Audit Trail
CREATE TABLE IF NOT EXISTS "sd_ext_platform_status_history" (
    "id"                    TEXT NOT NULL,
    "transactionId"         TEXT NOT NULL,
    "fromStatus"            TEXT,
    "toStatus"              TEXT NOT NULL,
    "fromFulfillmentStatus" TEXT,
    "toFulfillmentStatus"   TEXT,
    "action"                TEXT NOT NULL,
    "actorId"               TEXT,
    "actorName"             TEXT,
    "notes"                 TEXT,
    "metadata"              JSONB,
    "createdAt"             TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "sd_ext_platform_status_history_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "sd_ext_platform_status_history_transactionId_createdAt_idx"
    ON "sd_ext_platform_status_history"("transactionId", "createdAt");

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'sd_ext_platform_status_history_transactionId_fkey'
    ) THEN
        ALTER TABLE "sd_ext_platform_status_history"
            ADD CONSTRAINT "sd_ext_platform_status_history_transactionId_fkey"
            FOREIGN KEY ("transactionId") REFERENCES "sd_ext_platform_transactions"("id")
            ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;
