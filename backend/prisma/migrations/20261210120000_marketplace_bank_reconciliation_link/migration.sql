ALTER TABLE "sd_marketplace_settlements"
  ADD COLUMN "bankStatementLineId" TEXT,
  ADD COLUMN "bankReconciliationStatus" TEXT NOT NULL DEFAULT 'PENDING',
  ADD COLUMN "bankReconciledAt" TIMESTAMP(3),
  ADD COLUMN "bankReconciledBy" TEXT;

CREATE UNIQUE INDEX "sd_marketplace_settlements_bankStatementLineId_key"
  ON "sd_marketplace_settlements"("bankStatementLineId");

ALTER TABLE "sd_marketplace_settlements"
  ADD CONSTRAINT "sd_marketplace_settlements_bankStatementLineId_fkey"
  FOREIGN KEY ("bankStatementLineId")
  REFERENCES "fico_treasury_bank_statement_lines"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "sd_marketplace_settlements"
  ADD CONSTRAINT "sd_marketplace_settlements_bankReconciliationStatus_check"
  CHECK ("bankReconciliationStatus" IN ('PENDING', 'RECONCILED'));
