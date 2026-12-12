-- Marketplace settlement is a distinct lifecycle from sales accounting posting.
-- Normalize the legacy partial-settlement token; application readers still accept it
-- during rolling deployments and derive settlement from posted FICO journals/open items.
UPDATE "sd_ext_platform_transactions"
SET "settlementStatus" = 'PARTIALLY_SETTLED'
WHERE "settlementStatus" = 'PARTIAL';

-- Accounting status is deliberately not bulk-translated here. Legacy values such as
-- AWAITING_SETTLEMENT and FULLY_POSTED are reconciled by the SD/FICO read projection
-- against required events and their linked posted journals, avoiding unverified backfills.

