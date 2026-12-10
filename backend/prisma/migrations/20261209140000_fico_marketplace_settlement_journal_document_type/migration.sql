-- Allow the FICO journal type used when recording marketplace payout receipts.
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
        'SD_MARKETPLACE_SETTLEMENT',
        'LEGACY'
    ));
