-- Seed SPX Express (Shopee Express) as an active SCM courier carrier.
INSERT INTO "Carrier" ("id", "code", "name", "isActive", "supportsCod", "integrationType", "trackingUrlTemplate", "notes", "updatedAt")
VALUES (
    'carrier_spx',
    'SPX',
    'SPX Express',
    true,
    false,
    'MANUAL',
    'https://spx.ph/track?{tracking}',
    'Shopee Express (SPX) parcel courier',
    CURRENT_TIMESTAMP
)
ON CONFLICT ("code") DO UPDATE SET
    "name" = EXCLUDED."name",
    "isActive" = true,
    "trackingUrlTemplate" = EXCLUDED."trackingUrlTemplate",
    "notes" = EXCLUDED."notes",
    "updatedAt" = CURRENT_TIMESTAMP;
