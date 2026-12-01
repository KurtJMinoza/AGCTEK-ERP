-- Phase 10 — durable AP payment proposals / payment runs (no journal until convert).

CREATE TABLE IF NOT EXISTS "fico_ap_payment_proposals" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "proposalNumber" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "supplierId" TEXT,
    "branchId" TEXT,
    "currencyCode" VARCHAR(3) NOT NULL,
    "paymentMethodCode" TEXT,
    "bankAccountId" TEXT,
    "supplierBankApprovalId" TEXT,
    "paymentDate" DATE NOT NULL,
    "dueDateFrom" DATE,
    "dueDateTo" DATE,
    "minAmount" DECIMAL(18,4),
    "maxAmount" DECIMAL(18,4),
    "includeCredits" BOOLEAN NOT NULL DEFAULT true,
    "includeAdvances" BOOLEAN NOT NULL DEFAULT true,
    "applyCashDiscount" BOOLEAN NOT NULL DEFAULT false,
    "asOfDate" DATE,
    "grossLiability" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "creditApplied" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "advanceApplied" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "discountAmount" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "withholdingAmount" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "netDisbursement" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "lineCount" INTEGER NOT NULL DEFAULT 0,
    "generatedAt" TIMESTAMP(3),
    "generatedBy" TEXT,
    "submittedAt" TIMESTAMP(3),
    "submittedBy" TEXT,
    "approvedAt" TIMESTAMP(3),
    "approvedBy" TEXT,
    "rejectedAt" TIMESTAMP(3),
    "rejectedBy" TEXT,
    "cancelledAt" TIMESTAMP(3),
    "cancelledBy" TEXT,
    "expiredAt" TIMESTAMP(3),
    "convertedAt" TIMESTAMP(3),
    "convertedBy" TEXT,
    "rejectionReason" VARCHAR(500),
    "cancelReason" VARCHAR(500),
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "fico_ap_payment_proposals_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "fico_ap_payment_proposal_lines" (
    "id" TEXT NOT NULL,
    "proposalId" TEXT NOT NULL,
    "supplierId" TEXT NOT NULL,
    "openItemId" TEXT NOT NULL,
    "lineRole" TEXT NOT NULL DEFAULT 'LIABILITY',
    "proposedAmount" DECIMAL(18,4) NOT NULL,
    "discountAmount" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "withholdingAmount" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "netPayAmount" DECIMAL(18,4) NOT NULL,
    "included" BOOLEAN NOT NULL DEFAULT true,
    "overrideReason" VARCHAR(500),
    "reservationStatus" TEXT NOT NULL DEFAULT 'RESERVED',
    "paymentId" TEXT,
    "clearingId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "fico_ap_payment_proposal_lines_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "fico_ap_payments"
    ADD COLUMN IF NOT EXISTS "paymentProposalId" TEXT;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'fico_ap_payment_proposals_companyId_proposalNumber_key'
    ) THEN
        ALTER TABLE "fico_ap_payment_proposals"
            ADD CONSTRAINT "fico_ap_payment_proposals_companyId_proposalNumber_key"
            UNIQUE ("companyId", "proposalNumber");
    END IF;
END $$;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'fico_ap_payment_proposal_lines_proposalId_openItemId_key'
    ) THEN
        ALTER TABLE "fico_ap_payment_proposal_lines"
            ADD CONSTRAINT "fico_ap_payment_proposal_lines_proposalId_openItemId_key"
            UNIQUE ("proposalId", "openItemId");
    END IF;
END $$;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'fico_ap_payment_proposals_companyId_fkey'
    ) THEN
        ALTER TABLE "fico_ap_payment_proposals"
            ADD CONSTRAINT "fico_ap_payment_proposals_companyId_fkey"
            FOREIGN KEY ("companyId") REFERENCES "companies"("id")
            ON DELETE RESTRICT ON UPDATE CASCADE;
    END IF;
END $$;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'fico_ap_payment_proposals_supplierId_fkey'
    ) THEN
        ALTER TABLE "fico_ap_payment_proposals"
            ADD CONSTRAINT "fico_ap_payment_proposals_supplierId_fkey"
            FOREIGN KEY ("supplierId") REFERENCES "mm_suppliers"("id")
            ON DELETE RESTRICT ON UPDATE CASCADE;
    END IF;
END $$;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'fico_ap_payment_proposals_branchId_fkey'
    ) THEN
        ALTER TABLE "fico_ap_payment_proposals"
            ADD CONSTRAINT "fico_ap_payment_proposals_branchId_fkey"
            FOREIGN KEY ("branchId") REFERENCES "branches"("id")
            ON DELETE SET NULL ON UPDATE CASCADE;
    END IF;
END $$;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'fico_ap_payment_proposal_lines_proposalId_fkey'
    ) THEN
        ALTER TABLE "fico_ap_payment_proposal_lines"
            ADD CONSTRAINT "fico_ap_payment_proposal_lines_proposalId_fkey"
            FOREIGN KEY ("proposalId") REFERENCES "fico_ap_payment_proposals"("id")
            ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'fico_ap_payment_proposal_lines_supplierId_fkey'
    ) THEN
        ALTER TABLE "fico_ap_payment_proposal_lines"
            ADD CONSTRAINT "fico_ap_payment_proposal_lines_supplierId_fkey"
            FOREIGN KEY ("supplierId") REFERENCES "mm_suppliers"("id")
            ON DELETE RESTRICT ON UPDATE CASCADE;
    END IF;
END $$;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'fico_ap_payment_proposal_lines_openItemId_fkey'
    ) THEN
        ALTER TABLE "fico_ap_payment_proposal_lines"
            ADD CONSTRAINT "fico_ap_payment_proposal_lines_openItemId_fkey"
            FOREIGN KEY ("openItemId") REFERENCES "fico_ap_open_items"("id")
            ON DELETE RESTRICT ON UPDATE CASCADE;
    END IF;
END $$;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'fico_ap_payments_paymentProposalId_fkey'
    ) THEN
        ALTER TABLE "fico_ap_payments"
            ADD CONSTRAINT "fico_ap_payments_paymentProposalId_fkey"
            FOREIGN KEY ("paymentProposalId") REFERENCES "fico_ap_payment_proposals"("id")
            ON DELETE SET NULL ON UPDATE CASCADE;
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS "fico_ap_payment_proposals_companyId_status_idx"
    ON "fico_ap_payment_proposals"("companyId", "status");
CREATE INDEX IF NOT EXISTS "fico_ap_payment_proposals_companyId_paymentDate_idx"
    ON "fico_ap_payment_proposals"("companyId", "paymentDate");
CREATE INDEX IF NOT EXISTS "fico_ap_payment_proposal_lines_openItemId_reservationStatus_idx"
    ON "fico_ap_payment_proposal_lines"("openItemId", "reservationStatus");
CREATE INDEX IF NOT EXISTS "fico_ap_payment_proposal_lines_proposalId_included_idx"
    ON "fico_ap_payment_proposal_lines"("proposalId", "included");
CREATE INDEX IF NOT EXISTS "fico_ap_payments_paymentProposalId_idx"
    ON "fico_ap_payments"("paymentProposalId");

-- Soft reservation: at most one RESERVED line per open item across active proposals.
CREATE UNIQUE INDEX IF NOT EXISTS "fico_ap_payment_proposal_lines_active_reservation_uidx"
    ON "fico_ap_payment_proposal_lines"("openItemId")
    WHERE "reservationStatus" = 'RESERVED';
