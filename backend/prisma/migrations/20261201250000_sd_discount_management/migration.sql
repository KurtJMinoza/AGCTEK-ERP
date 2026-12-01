-- SD Discount Management: templates, assignments, audit, SO line snapshots.

ALTER TABLE "fico_company_accounting_settings"
    ADD COLUMN IF NOT EXISTS "discountBelowCostPolicy" TEXT NOT NULL DEFAULT 'WARN';

ALTER TABLE "sd_sales_order_lines"
    ADD COLUMN IF NOT EXISTS "listUnitPrice" DECIMAL(18,4),
    ADD COLUMN IF NOT EXISTS "discountTemplateId" TEXT,
    ADD COLUMN IF NOT EXISTS "discountCode" TEXT,
    ADD COLUMN IF NOT EXISTS "discountName" TEXT,
    ADD COLUMN IF NOT EXISTS "discountType" TEXT,
    ADD COLUMN IF NOT EXISTS "discountValue" DECIMAL(18,4),
    ADD COLUMN IF NOT EXISTS "discountAmount" DECIMAL(18,4);

CREATE TABLE IF NOT EXISTS "sd_discount_templates" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "discountType" TEXT NOT NULL,
    "value" DECIMAL(18,4) NOT NULL,
    "companyId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "validFrom" DATE,
    "validTo" DATE,
    "createdBy" TEXT,
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "sd_discount_templates_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "sd_discount_templates_code_key"
    ON "sd_discount_templates"("code");
CREATE INDEX IF NOT EXISTS "sd_discount_templates_companyId_status_idx"
    ON "sd_discount_templates"("companyId", "status");
CREATE INDEX IF NOT EXISTS "sd_discount_templates_companyId_validFrom_validTo_idx"
    ON "sd_discount_templates"("companyId", "validFrom", "validTo");

CREATE TABLE IF NOT EXISTS "sd_discount_template_branches" (
    "id" TEXT NOT NULL,
    "templateId" TEXT NOT NULL,
    "branchId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "sd_discount_template_branches_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "sd_discount_template_branches_templateId_branchId_key"
    ON "sd_discount_template_branches"("templateId", "branchId");
CREATE INDEX IF NOT EXISTS "sd_discount_template_branches_branchId_idx"
    ON "sd_discount_template_branches"("branchId");

CREATE TABLE IF NOT EXISTS "sd_discount_product_assignments" (
    "id" TEXT NOT NULL,
    "templateId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "sd_discount_product_assignments_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "sd_discount_product_assignments_templateId_productId_key"
    ON "sd_discount_product_assignments"("templateId", "productId");
CREATE INDEX IF NOT EXISTS "sd_discount_product_assignments_productId_idx"
    ON "sd_discount_product_assignments"("productId");

CREATE TABLE IF NOT EXISTS "sd_discount_category_assignments" (
    "id" TEXT NOT NULL,
    "templateId" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "categoryCode" TEXT NOT NULL,
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "sd_discount_category_assignments_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "sd_discount_category_assignments_templateId_companyId_categoryCode_key"
    ON "sd_discount_category_assignments"("templateId", "companyId", "categoryCode");
CREATE INDEX IF NOT EXISTS "sd_discount_category_assignments_companyId_categoryCode_idx"
    ON "sd_discount_category_assignments"("companyId", "categoryCode");

CREATE TABLE IF NOT EXISTS "sd_discount_category_exclusions" (
    "id" TEXT NOT NULL,
    "assignmentId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "sd_discount_category_exclusions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "sd_discount_category_exclusions_assignmentId_productId_key"
    ON "sd_discount_category_exclusions"("assignmentId", "productId");
CREATE INDEX IF NOT EXISTS "sd_discount_category_exclusions_productId_idx"
    ON "sd_discount_category_exclusions"("productId");

CREATE TABLE IF NOT EXISTS "sd_discount_audit_logs" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "templateId" TEXT,
    "action" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "previousValues" JSONB,
    "newValues" JSONB,
    "performedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "sd_discount_audit_logs_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "sd_discount_audit_logs_companyId_createdAt_idx"
    ON "sd_discount_audit_logs"("companyId", "createdAt");
CREATE INDEX IF NOT EXISTS "sd_discount_audit_logs_templateId_createdAt_idx"
    ON "sd_discount_audit_logs"("templateId", "createdAt");

DO $$ BEGIN
    ALTER TABLE "sd_discount_templates"
        ADD CONSTRAINT "sd_discount_templates_companyId_fkey"
        FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    ALTER TABLE "sd_discount_template_branches"
        ADD CONSTRAINT "sd_discount_template_branches_templateId_fkey"
        FOREIGN KEY ("templateId") REFERENCES "sd_discount_templates"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    ALTER TABLE "sd_discount_template_branches"
        ADD CONSTRAINT "sd_discount_template_branches_branchId_fkey"
        FOREIGN KEY ("branchId") REFERENCES "branches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    ALTER TABLE "sd_discount_product_assignments"
        ADD CONSTRAINT "sd_discount_product_assignments_templateId_fkey"
        FOREIGN KEY ("templateId") REFERENCES "sd_discount_templates"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    ALTER TABLE "sd_discount_product_assignments"
        ADD CONSTRAINT "sd_discount_product_assignments_productId_fkey"
        FOREIGN KEY ("productId") REFERENCES "sd_products"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    ALTER TABLE "sd_discount_category_assignments"
        ADD CONSTRAINT "sd_discount_category_assignments_templateId_fkey"
        FOREIGN KEY ("templateId") REFERENCES "sd_discount_templates"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    ALTER TABLE "sd_discount_category_assignments"
        ADD CONSTRAINT "sd_discount_category_assignments_companyId_fkey"
        FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    ALTER TABLE "sd_discount_category_exclusions"
        ADD CONSTRAINT "sd_discount_category_exclusions_assignmentId_fkey"
        FOREIGN KEY ("assignmentId") REFERENCES "sd_discount_category_assignments"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    ALTER TABLE "sd_discount_category_exclusions"
        ADD CONSTRAINT "sd_discount_category_exclusions_productId_fkey"
        FOREIGN KEY ("productId") REFERENCES "sd_products"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    ALTER TABLE "sd_discount_audit_logs"
        ADD CONSTRAINT "sd_discount_audit_logs_companyId_fkey"
        FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    ALTER TABLE "sd_discount_audit_logs"
        ADD CONSTRAINT "sd_discount_audit_logs_templateId_fkey"
        FOREIGN KEY ("templateId") REFERENCES "sd_discount_templates"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
