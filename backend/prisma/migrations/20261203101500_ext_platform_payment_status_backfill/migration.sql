-- Align the newly separated payment status with settlements recorded before
-- the fulfillment workflow fields were introduced.
UPDATE "sd_ext_platform_transactions"
SET "paymentStatus" = 'PAID'
WHERE "settlementStatus" = 'SETTLED'
  AND "paymentStatus" = 'UNPAID';
