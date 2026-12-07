-- Unified External Platform Sales fulfillment: the fulfillment method decides
-- which shipping fields are mandatory before READY_FOR_DISPATCH, and the
-- attached label reference is shared with the MM packing document.

ALTER TABLE "wm_packages"
  ADD COLUMN "fulfillmentMethod" TEXT,
  ADD COLUMN "shippingLabelRef" TEXT;

ALTER TABLE "sd_ext_platform_transactions"
  ADD COLUMN "fulfillmentMethod" TEXT,
  ADD COLUMN "shippingLabelRef" TEXT;
