-- Authorized, append-only POS payment corrections.
CREATE TABLE "sd_pos_payment_corrections" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "salesOrderId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "correctionType" TEXT NOT NULL DEFAULT 'PAYMENT_RECLASSIFICATION',
    "status" TEXT NOT NULL DEFAULT 'PROCESSING',
    "correctionReason" VARCHAR(500) NOT NULL,
    "requiresApproval" BOOLEAN NOT NULL DEFAULT true,
    "approvalStatus" TEXT NOT NULL DEFAULT 'APPROVED',
    "requestedBy" TEXT,
    "approvedBy" TEXT,
    "approvedAt" TIMESTAMP(3),
    "appliedAt" TIMESTAMP(3),
    "failureReason" TEXT,
    "beforePaymentStatus" TEXT NOT NULL,
    "afterPaymentStatus" TEXT NOT NULL,
    "beforePaidAmount" DECIMAL(18,2) NOT NULL,
    "afterPaidAmount" DECIMAL(18,2) NOT NULL,
    "beforeOutstanding" DECIMAL(18,2) NOT NULL,
    "afterOutstanding" DECIMAL(18,2) NOT NULL,
    "originalPaymentIds" JSONB NOT NULL,
    "replacementPaymentIds" JSONB NOT NULL,
    "beforeSnapshot" JSONB NOT NULL,
    "afterSnapshot" JSONB NOT NULL,
    "adjustmentJournalId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sd_pos_payment_corrections_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "sd_pos_payment_corrections_idempotencyKey_key"
    ON "sd_pos_payment_corrections"("idempotencyKey");
CREATE INDEX "sd_pos_payment_corrections_companyId_salesOrderId_createdAt_idx"
    ON "sd_pos_payment_corrections"("companyId", "salesOrderId", "createdAt");
CREATE INDEX "sd_pos_payment_corrections_companyId_status_idx"
    ON "sd_pos_payment_corrections"("companyId", "status");

ALTER TABLE "sd_sales_order_payments"
    ADD COLUMN "correctionId" TEXT;

CREATE INDEX "sd_sales_order_payments_correctionId_idx"
    ON "sd_sales_order_payments"("correctionId");

ALTER TABLE "sd_pos_payment_corrections"
    ADD CONSTRAINT "sd_pos_payment_corrections_companyId_fkey"
    FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "sd_pos_payment_corrections"
    ADD CONSTRAINT "sd_pos_payment_corrections_salesOrderId_fkey"
    FOREIGN KEY ("salesOrderId") REFERENCES "sd_sales_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "sd_sales_order_payments"
    ADD CONSTRAINT "sd_sales_order_payments_correctionId_fkey"
    FOREIGN KEY ("correctionId") REFERENCES "sd_pos_payment_corrections"("id") ON DELETE SET NULL ON UPDATE CASCADE;
