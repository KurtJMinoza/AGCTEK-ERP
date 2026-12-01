-- Phase 13/14: customer FI accounts already exist; add AR collection proposals.

CREATE TABLE IF NOT EXISTS "fico_ar_collection_proposals" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "proposalNumber" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "asOfDate" DATE NOT NULL,
    "expectedCollectionDate" DATE,
    "followUpDate" DATE,
    "currencyCode" VARCHAR(3) NOT NULL,
    "totalReceivable" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "overdueAmount" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "proposedAmount" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "promisedAmount" DECIMAL(18,4),
    "collectedAmount" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "agingBucket" VARCHAR(40),
    "minOverdueDays" INTEGER,
    "remarks" TEXT,
    "assignedUserId" TEXT,
    "cancelReason" VARCHAR(500),
    "createdBy" TEXT,
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fico_ar_collection_proposals_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "fico_ar_collection_proposals_companyId_proposalNumber_key"
    ON "fico_ar_collection_proposals"("companyId", "proposalNumber");

CREATE INDEX IF NOT EXISTS "fico_ar_collection_proposals_companyId_status_idx"
    ON "fico_ar_collection_proposals"("companyId", "status");

CREATE INDEX IF NOT EXISTS "fico_ar_collection_proposals_companyId_customerId_status_idx"
    ON "fico_ar_collection_proposals"("companyId", "customerId", "status");

CREATE INDEX IF NOT EXISTS "fico_ar_collection_proposals_companyId_expectedCollectionDate_idx"
    ON "fico_ar_collection_proposals"("companyId", "expectedCollectionDate");

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'fico_ar_collection_proposals_companyId_fkey'
    ) THEN
        ALTER TABLE "fico_ar_collection_proposals"
            ADD CONSTRAINT "fico_ar_collection_proposals_companyId_fkey"
            FOREIGN KEY ("companyId") REFERENCES "companies"("id")
            ON DELETE RESTRICT ON UPDATE CASCADE;
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'fico_ar_collection_proposals_customerId_fkey'
    ) THEN
        ALTER TABLE "fico_ar_collection_proposals"
            ADD CONSTRAINT "fico_ar_collection_proposals_customerId_fkey"
            FOREIGN KEY ("customerId") REFERENCES "sd_customers"("id")
            ON DELETE RESTRICT ON UPDATE CASCADE;
    END IF;
END $$;

CREATE TABLE IF NOT EXISTS "fico_ar_collection_proposal_lines" (
    "id" TEXT NOT NULL,
    "proposalId" TEXT NOT NULL,
    "openItemId" TEXT NOT NULL,
    "proposedAmount" DECIMAL(18,4) NOT NULL,
    "included" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fico_ar_collection_proposal_lines_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "fico_ar_collection_proposal_lines_proposalId_openItemId_key"
    ON "fico_ar_collection_proposal_lines"("proposalId", "openItemId");

CREATE INDEX IF NOT EXISTS "fico_ar_collection_proposal_lines_openItemId_idx"
    ON "fico_ar_collection_proposal_lines"("openItemId");

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'fico_ar_collection_proposal_lines_proposalId_fkey'
    ) THEN
        ALTER TABLE "fico_ar_collection_proposal_lines"
            ADD CONSTRAINT "fico_ar_collection_proposal_lines_proposalId_fkey"
            FOREIGN KEY ("proposalId") REFERENCES "fico_ar_collection_proposals"("id")
            ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'fico_ar_collection_proposal_lines_openItemId_fkey'
    ) THEN
        ALTER TABLE "fico_ar_collection_proposal_lines"
            ADD CONSTRAINT "fico_ar_collection_proposal_lines_openItemId_fkey"
            FOREIGN KEY ("openItemId") REFERENCES "fico_ar_open_items"("id")
            ON DELETE RESTRICT ON UPDATE CASCADE;
    END IF;
END $$;
