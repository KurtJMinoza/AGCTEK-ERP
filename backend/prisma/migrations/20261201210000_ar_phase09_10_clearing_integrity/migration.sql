-- Phase 09/10: AR journal document types + controlled open-item direction correction.

ALTER TABLE "fico_journal_entries"
    DROP CONSTRAINT IF EXISTS "fico_journal_entries_document_type_check";
ALTER TABLE "fico_journal_entries"
    ADD CONSTRAINT "fico_journal_entries_document_type_check"
    CHECK ("documentType" IN (
        'JOURNAL', 'MANUAL',
        'MM_GR', 'MM_GI', 'MM_ADJUSTMENT', 'MM_REVERSAL',
        'SUPPLIER_INVOICE', 'AP_PAYMENT', 'AP_CLEARING', 'AP_CREDIT_MEMO',
        'AP_DEBIT_ADJUSTMENT', 'AP_ADVANCE', 'AP_OPENING_BALANCE', 'AP_REVERSAL',
        'SD_REVENUE', 'SD_COLLECTION', 'SD_REVERSAL',
        'CUSTOMER_INVOICE', 'CUSTOMER_RECEIPT', 'CUSTOMER_CREDIT',
        'AR_COLLECTION', 'AR_CLEARING', 'AR_CREDIT_MEMO', 'AR_DEBIT_MEMO',
        'AR_ADVANCE', 'AR_WRITE_OFF', 'AR_REVERSAL',
        'LEGACY'
    ));

-- Controlled correction: UNAPPLIED_RECEIPT / ADVANCE must be CREDIT customer positions.
-- Do not rewrite journals; only fix open-item direction metadata for still-open items.
UPDATE "fico_ar_open_items" oi
SET
    "direction" = 'CREDIT',
    "updatedAt" = CURRENT_TIMESTAMP
FROM "fico_ar_documents" d
WHERE oi."documentId" = d.id
  AND oi."direction" = 'DEBIT'
  AND oi."status" IN ('OPEN', 'PARTIALLY_CLEARED')
  AND (
      oi."itemType" IN ('UNAPPLIED_RECEIPT', 'ADVANCE', 'CREDIT_MEMO', 'WRITE_OFF')
      OR d."documentType" IN ('UNAPPLIED_RECEIPT', 'ADVANCE', 'CREDIT_MEMO', 'WRITE_OFF')
  );
