ALTER TABLE "sd_external_platform_fee_rules"
  ADD COLUMN "templateId" TEXT,
  ADD COLUMN "templateVersion" INTEGER;

ALTER TABLE "sd_ext_platform_transaction_lines"
  ADD COLUMN "pricingTemplateId" TEXT,
  ADD COLUMN "pricingTemplateVersion" INTEGER,
  ADD COLUMN "pricingTemplateName" TEXT;

ALTER TABLE "sd_external_platform_transaction_fees"
  ADD COLUMN "sourceTemplateId" TEXT,
  ADD COLUMN "sourceTemplateVersion" INTEGER,
  ADD COLUMN "sourceTemplateName" TEXT;

CREATE TABLE "sd_external_platform_pricing_templates" (
  "id" TEXT NOT NULL,
  "companyId" TEXT NOT NULL,
  "salesSourceId" TEXT NOT NULL,
  "shopId" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "pricingMethod" TEXT NOT NULL DEFAULT 'STANDARD_SRP',
  "pricingValue" DECIMAL(18,4) NOT NULL DEFAULT 0,
  "effectiveFrom" DATE NOT NULL,
  "effectiveTo" DATE,
  "status" TEXT NOT NULL DEFAULT 'DRAFT',
  "currentVersion" INTEGER NOT NULL DEFAULT 1,
  "createdBy" TEXT,
  "updatedBy" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "sd_external_platform_pricing_templates_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "sd_external_platform_pricing_template_versions" (
  "id" TEXT NOT NULL,
  "templateId" TEXT NOT NULL,
  "version" INTEGER NOT NULL,
  "snapshot" JSONB NOT NULL,
  "effectiveFrom" DATE NOT NULL,
  "effectiveTo" DATE,
  "createdBy" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "sd_external_platform_pricing_template_versions_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "sd_external_platform_pricing_template_audits" (
  "id" TEXT NOT NULL,
  "templateId" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "previousValues" JSONB,
  "newValues" JSONB,
  "performedBy" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "sd_external_platform_pricing_template_audits_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "sd_external_platform_pricing_template_assignments" (
  "id" TEXT NOT NULL,
  "templateId" TEXT NOT NULL,
  "companyId" TEXT NOT NULL,
  "salesSourceId" TEXT NOT NULL,
  "shopId" TEXT,
  "productId" TEXT NOT NULL,
  "templateVersion" INTEGER NOT NULL,
  "pricingMethod" TEXT NOT NULL,
  "pricingValue" DECIMAL(18,4) NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "validFrom" DATE NOT NULL,
  "validTo" DATE,
  "createdBy" TEXT,
  "updatedBy" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "sd_external_platform_pricing_template_assignments_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "sd_external_platform_pricing_template_assignment_audits" (
  "id" TEXT NOT NULL,
  "assignmentId" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "previousValues" JSONB,
  "newValues" JSONB,
  "performedBy" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "sd_external_platform_pricing_template_assignment_audits_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "sd_external_platform_pricing_templates_companyId_salesSourceId_shopId_status_idx"
  ON "sd_external_platform_pricing_templates"("companyId", "salesSourceId", "shopId", "status");
CREATE UNIQUE INDEX "sd_external_platform_pricing_template_versions_templateId_version_key"
  ON "sd_external_platform_pricing_template_versions"("templateId", "version");
CREATE INDEX "sd_external_platform_pricing_template_versions_templateId_effectiveFrom_idx"
  ON "sd_external_platform_pricing_template_versions"("templateId", "effectiveFrom");
CREATE INDEX "sd_external_platform_pricing_template_audits_templateId_createdAt_idx"
  ON "sd_external_platform_pricing_template_audits"("templateId", "createdAt");
CREATE INDEX "sd_ext_template_assignment_resolve_idx"
  ON "sd_external_platform_pricing_template_assignments"("companyId", "salesSourceId", "shopId", "productId", "status", "validFrom", "validTo");
CREATE INDEX "sd_external_platform_pricing_template_assignments_templateId_status_idx"
  ON "sd_external_platform_pricing_template_assignments"("templateId", "status");
CREATE INDEX "sd_external_platform_pricing_template_assignment_audits_assignmentId_createdAt_idx"
  ON "sd_external_platform_pricing_template_assignment_audits"("assignmentId", "createdAt");
CREATE INDEX "sd_external_platform_fee_rules_templateId_templateVersion_isActive_validFrom_validTo_idx"
  ON "sd_external_platform_fee_rules"("templateId", "templateVersion", "isActive", "validFrom", "validTo");

ALTER TABLE "sd_external_platform_fee_rules"
  ADD CONSTRAINT "sd_external_platform_fee_rules_templateId_fkey"
  FOREIGN KEY ("templateId") REFERENCES "sd_external_platform_pricing_templates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "sd_external_platform_pricing_templates"
  ADD CONSTRAINT "sd_external_platform_pricing_templates_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "sd_external_platform_pricing_templates_salesSourceId_fkey"
  FOREIGN KEY ("salesSourceId") REFERENCES "sd_sales_sources"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "sd_external_platform_pricing_templates_shopId_fkey"
  FOREIGN KEY ("shopId") REFERENCES "sd_external_platform_shops"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "sd_external_platform_pricing_template_versions"
  ADD CONSTRAINT "sd_external_platform_pricing_template_versions_templateId_fkey"
  FOREIGN KEY ("templateId") REFERENCES "sd_external_platform_pricing_templates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "sd_external_platform_pricing_template_audits"
  ADD CONSTRAINT "sd_external_platform_pricing_template_audits_templateId_fkey"
  FOREIGN KEY ("templateId") REFERENCES "sd_external_platform_pricing_templates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "sd_external_platform_pricing_template_assignments"
  ADD CONSTRAINT "sd_external_platform_pricing_template_assignments_templateId_fkey"
  FOREIGN KEY ("templateId") REFERENCES "sd_external_platform_pricing_templates"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "sd_external_platform_pricing_template_assignments_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "sd_external_platform_pricing_template_assignments_salesSourceId_fkey"
  FOREIGN KEY ("salesSourceId") REFERENCES "sd_sales_sources"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "sd_external_platform_pricing_template_assignments_shopId_fkey"
  FOREIGN KEY ("shopId") REFERENCES "sd_external_platform_shops"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "sd_external_platform_pricing_template_assignments_productId_fkey"
  FOREIGN KEY ("productId") REFERENCES "sd_products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "sd_external_platform_pricing_template_assignment_audits"
  ADD CONSTRAINT "sd_external_platform_pricing_template_assignment_audits_assignmentId_fkey"
  FOREIGN KEY ("assignmentId") REFERENCES "sd_external_platform_pricing_template_assignments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "sd_external_platform_pricing_templates"
  ADD CONSTRAINT "sd_ext_platform_template_status_check"
  CHECK ("status" IN ('DRAFT', 'ACTIVE', 'INACTIVE', 'ARCHIVED'));
ALTER TABLE "sd_external_platform_pricing_template_assignments"
  ADD CONSTRAINT "sd_ext_platform_template_assignment_status_check"
  CHECK ("status" IN ('ACTIVE', 'INACTIVE', 'REMOVED'));

-- Existing standalone price and fee records remain unchanged and continue to resolve as before.
