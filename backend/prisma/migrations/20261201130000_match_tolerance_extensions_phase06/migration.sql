-- Phase 06 — invoice verification tolerance extensions (additive).

ALTER TABLE "mm_po_tolerance_configs"
    ADD COLUMN IF NOT EXISTS "taxTolerancePct" DECIMAL(65,30) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "freightToleranceAmount" DECIMAL(65,30) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "roundingToleranceAmount" DECIMAL(65,30) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "toleranceGroup" VARCHAR(40),
    ADD COLUMN IF NOT EXISTS "requireApprovalOutsideTolerance" BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS "effectiveFrom" TIMESTAMP(3);
