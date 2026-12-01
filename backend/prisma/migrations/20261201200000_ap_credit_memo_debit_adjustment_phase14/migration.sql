-- Phase 14 — supplier credit memo / debit adjustment controls.

ALTER TABLE "fico_ap_documents"
    ADD COLUMN IF NOT EXISTS "referencedDocumentId" TEXT,
    ADD COLUMN IF NOT EXISTS "supplierReturnId" TEXT,
    ADD COLUMN IF NOT EXISTS "reasonCode" VARCHAR(40),
    ADD COLUMN IF NOT EXISTS "memoOrigin" VARCHAR(40),
    ADD COLUMN IF NOT EXISTS "offsetRoute" VARCHAR(20),
    ADD COLUMN IF NOT EXISTS "offsetAccountId" TEXT,
    ADD COLUMN IF NOT EXISTS "offsetAccountCode" TEXT,
    ADD COLUMN IF NOT EXISTS "overrideEligibleApprovedBy" TEXT,
    ADD COLUMN IF NOT EXISTS "overrideEligibleApprovedAt" TIMESTAMP(3),
    ADD COLUMN IF NOT EXISTS "overrideEligibleReason" VARCHAR(500);

CREATE TABLE IF NOT EXISTS "fico_ap_document_attachments" (
    "id" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "documentType" VARCHAR(40) NOT NULL DEFAULT 'OTHER',
    "fileName" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "storageKey" TEXT NOT NULL,
    "mimeType" TEXT,
    "fileSize" INTEGER,
    "uploadedBy" TEXT,
    "uploadedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deletedAt" TIMESTAMP(3),
    CONSTRAINT "fico_ap_document_attachments_pkey" PRIMARY KEY ("id")
);

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'fico_ap_documents_referencedDocumentId_fkey'
    ) THEN
        ALTER TABLE "fico_ap_documents"
            ADD CONSTRAINT "fico_ap_documents_referencedDocumentId_fkey"
            FOREIGN KEY ("referencedDocumentId") REFERENCES "fico_ap_documents"("id")
            ON DELETE RESTRICT ON UPDATE CASCADE;
    END IF;
END $$;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'fico_ap_documents_supplierReturnId_fkey'
    ) THEN
        ALTER TABLE "fico_ap_documents"
            ADD CONSTRAINT "fico_ap_documents_supplierReturnId_fkey"
            FOREIGN KEY ("supplierReturnId") REFERENCES "mm_supplier_returns"("id")
            ON DELETE RESTRICT ON UPDATE CASCADE;
    END IF;
END $$;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'fico_ap_document_attachments_documentId_fkey'
    ) THEN
        ALTER TABLE "fico_ap_document_attachments"
            ADD CONSTRAINT "fico_ap_document_attachments_documentId_fkey"
            FOREIGN KEY ("documentId") REFERENCES "fico_ap_documents"("id")
            ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS "fico_ap_documents_referencedDocumentId_idx"
    ON "fico_ap_documents"("referencedDocumentId");
CREATE INDEX IF NOT EXISTS "fico_ap_documents_supplierReturnId_idx"
    ON "fico_ap_documents"("supplierReturnId");
CREATE INDEX IF NOT EXISTS "fico_ap_documents_reasonCode_idx"
    ON "fico_ap_documents"("reasonCode");
CREATE INDEX IF NOT EXISTS "fico_ap_document_attachments_documentId_deletedAt_idx"
    ON "fico_ap_document_attachments"("documentId", "deletedAt");
