-- Link external platform fulfillment to the MM warehouse records that own
-- physical work. Existing rows are backfilled by reconciliation, not here.
ALTER TABLE "sd_ext_platform_transactions"
  ADD COLUMN "reservationHeaderId" TEXT,
  ADD COLUMN "pickingTaskIds" TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN "packageId" TEXT,
  ADD COLUMN "shipmentId" TEXT;

ALTER TABLE "sd_ext_platform_transaction_lines"
  ADD COLUMN "pickingTaskId" TEXT;

CREATE INDEX "sd_ext_platform_transactions_reservationHeaderId_idx"
  ON "sd_ext_platform_transactions" ("reservationHeaderId");
CREATE INDEX "sd_ext_platform_transaction_lines_pickingTaskId_idx"
  ON "sd_ext_platform_transaction_lines" ("pickingTaskId");
