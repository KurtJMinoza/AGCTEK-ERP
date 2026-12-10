ALTER TABLE "fico_ar_clearings"
    ADD COLUMN "reasonCode" VARCHAR(40) NOT NULL DEFAULT 'AUTHORIZED_ADJUSTMENT',
    ADD COLUMN "reasonDetail" TEXT;

ALTER TABLE "fico_ar_clearings"
    ADD CONSTRAINT "fico_ar_clearings_reason_code_check"
    CHECK ("reasonCode" IN (
        'CUSTOMER_PAYMENT', 'MARKETPLACE_SETTLEMENT', 'SALES_REVERSAL',
        'CREDIT_MEMO', 'WRITE_OFF', 'AUTHORIZED_ADJUSTMENT'
    ));

ALTER TABLE "fico_ar_payments"
    ADD COLUMN "cashAmount" DECIMAL(18, 4) NOT NULL DEFAULT 0;

UPDATE "fico_ar_payments" AS payment
SET "cashAmount" = CASE
    WHEN payment."paymentMethodCode" = 'MARKETPLACE_SETTLEMENT' THEN COALESCE(
        (
            SELECT settlement."netPayout"
            FROM "fico_journal_entries" AS journal
            JOIN "sd_marketplace_settlements" AS settlement
              ON settlement.id = journal."sourceDocumentId"
            WHERE journal.id = payment."journalEntryId"
        ),
        payment."totalAmount"
    )
    ELSE payment."totalAmount"
END;
