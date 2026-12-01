-- Phase 12: AR adjustment metadata + document attachments + non-posting clearing support.

ALTER TABLE "fico_ar_clearings"
    ALTER COLUMN "journalEntryId" DROP NOT NULL;

ALTER TABLE "fico_ar_documents"
    ADD COLUMN IF NOT EXISTS "reasonCode" VARCHAR(40),
    ADD COLUMN IF NOT EXISTS "reasonDetail" TEXT,
    ADD COLUMN IF NOT EXISTS "referencedDocumentId" TEXT,
    ADD COLUMN IF NOT EXISTS "approvedBy" TEXT,
    ADD COLUMN IF NOT EXISTS "bankAccountId" TEXT,
    ADD COLUMN IF NOT EXISTS "treasuryAccountId" TEXT;

CREATE INDEX IF NOT EXISTS "fico_ar_documents_referencedDocumentId_idx"
    ON "fico_ar_documents"("referencedDocumentId");

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'fico_ar_documents_referencedDocumentId_fkey'
    ) THEN
        ALTER TABLE "fico_ar_documents"
            ADD CONSTRAINT "fico_ar_documents_referencedDocumentId_fkey"
            FOREIGN KEY ("referencedDocumentId") REFERENCES "fico_ar_documents"("id")
            ON DELETE RESTRICT ON UPDATE CASCADE;
    END IF;
END $$;

CREATE TABLE IF NOT EXISTS "fico_ar_document_attachments" (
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

    CONSTRAINT "fico_ar_document_attachments_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "fico_ar_document_attachments_documentId_deletedAt_idx"
    ON "fico_ar_document_attachments"("documentId", "deletedAt");

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'fico_ar_document_attachments_documentId_fkey'
    ) THEN
        ALTER TABLE "fico_ar_document_attachments"
            ADD CONSTRAINT "fico_ar_document_attachments_documentId_fkey"
            FOREIGN KEY ("documentId") REFERENCES "fico_ar_documents"("id")
            ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;
