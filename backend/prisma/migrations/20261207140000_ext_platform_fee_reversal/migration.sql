ALTER TABLE "fico_ar_marketplace_fee_deductions"
ADD COLUMN "reversalJournalEntryId" TEXT,
ADD COLUMN "reversalReason" TEXT,
ADD COLUMN "reversedAt" TIMESTAMP(3),
ADD COLUMN "reversedBy" TEXT;

CREATE UNIQUE INDEX "fico_ar_marketplace_fee_deductions_reversalJournalEntryId_key"
ON "fico_ar_marketplace_fee_deductions"("reversalJournalEntryId");

ALTER TABLE "fico_ar_marketplace_fee_deductions"
ADD CONSTRAINT "fico_ar_marketplace_fee_deductions_reversalJournalEntryId_fkey"
FOREIGN KEY ("reversalJournalEntryId") REFERENCES "fico_journal_entries"("id")
ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "sd_external_platform_transaction_fees"
ADD COLUMN "reversalJournalEntryId" TEXT;

CREATE INDEX "sd_external_platform_transaction_fees_reversalJournalEntryId_idx"
ON "sd_external_platform_transaction_fees"("reversalJournalEntryId");

ALTER TABLE "sd_external_platform_transaction_fees"
ADD CONSTRAINT "sd_external_platform_transaction_fees_reversalJournalEntryId_fkey"
FOREIGN KEY ("reversalJournalEntryId") REFERENCES "fico_journal_entries"("id")
ON DELETE RESTRICT ON UPDATE CASCADE;
