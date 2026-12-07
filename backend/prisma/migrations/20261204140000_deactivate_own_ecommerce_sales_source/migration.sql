-- Own E-Commerce is no longer an available external sales channel.
-- Keep the source row for historical transaction integrity, but prevent new use.
UPDATE "sd_sales_sources"
SET "isActive" = false,
    "updatedAt" = CURRENT_TIMESTAMP
WHERE "code" = 'OWN_ECOMMERCE';
