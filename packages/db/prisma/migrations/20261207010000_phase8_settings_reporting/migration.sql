-- Phase 8 settings + reporting + carried fixes (spec §13, §4.2, §10).
-- Additive only. Customer groups, store-credit ledger (with an
-- atomically-maintained balance column on Customer), legal pages with
-- version history, 301 redirects, custom roles.
CREATE TABLE "customer_groups" (
  "id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "customer_groups_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "customer_groups_name_key" ON "customer_groups"("name");

ALTER TABLE "customers" ADD COLUMN "groupId" TEXT;
ALTER TABLE "customers" ADD COLUMN "storeCreditBalancePaisa" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "customers" ADD CONSTRAINT "customers_groupId_fkey"
  FOREIGN KEY ("groupId") REFERENCES "customer_groups"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Store-credit ledger (Phase 8, spec §10): every issue / use / refund is
-- a row; the running balance lives on the customer row and is moved only
-- by conditional updates, so a "use" can never exceed the balance even
-- under concurrency. balanceAfterPaisa is the balance after this entry.
CREATE TABLE "store_credit_ledger" (
  "id" TEXT NOT NULL,
  "customerId" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "amountPaisa" INTEGER NOT NULL,
  "balanceAfterPaisa" INTEGER NOT NULL,
  "orderId" TEXT,
  "returnId" TEXT,
  "note" TEXT,
  "createdById" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "store_credit_ledger_pkey" PRIMARY KEY ("id")
);
ALTER TABLE "store_credit_ledger" ADD CONSTRAINT "store_credit_ledger_customerId_fkey"
  FOREIGN KEY ("customerId") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "store_credit_ledger" ADD CONSTRAINT "store_credit_ledger_orderId_fkey"
  FOREIGN KEY ("orderId") REFERENCES "orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "store_credit_ledger" ADD CONSTRAINT "store_credit_ledger_returnId_fkey"
  FOREIGN KEY ("returnId") REFERENCES "return_requests"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "store_credit_ledger_customerId_createdAt_idx" ON "store_credit_ledger"("customerId", "createdAt");

-- Legal pages (§13): one row per page key, versioned. Every edit bumps
-- the version and snapshots the previous content into legal_page_versions.
CREATE TABLE "legal_pages" (
  "key" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "bodyHtml" TEXT NOT NULL DEFAULT '',
  "version" INTEGER NOT NULL DEFAULT 1,
  "updatedBy" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "legal_pages_pkey" PRIMARY KEY ("key")
);
CREATE TABLE "legal_page_versions" (
  "id" TEXT NOT NULL,
  "pageKey" TEXT NOT NULL,
  "version" INTEGER NOT NULL,
  "title" TEXT NOT NULL,
  "bodyHtml" TEXT NOT NULL DEFAULT '',
  "createdBy" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "legal_page_versions_pkey" PRIMARY KEY ("id")
);
ALTER TABLE "legal_page_versions" ADD CONSTRAINT "legal_page_versions_pageKey_fkey"
  FOREIGN KEY ("pageKey") REFERENCES "legal_pages"("key") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE UNIQUE INDEX "legal_page_versions_pageKey_version_key" ON "legal_page_versions"("pageKey", "version");

-- 301 redirects (§13 Domains). Runtime enforcement is in middleware
-- (apps/storefront/src/middleware.ts) via /api/redirects/lookup.
CREATE TABLE "redirects" (
  "id" TEXT NOT NULL,
  "fromPath" TEXT NOT NULL,
  "toPath" TEXT NOT NULL,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "redirects_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "redirects_fromPath_key" ON "redirects"("fromPath");

-- Custom roles (§4.2/§13 Staff): a name + a JSON array of permission
-- strings. Effective permissions = built-in role permissions PLUS the
-- custom role's (when the staff user has one assigned and it is active).
CREATE TABLE "custom_roles" (
  "id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "permissions" JSONB NOT NULL DEFAULT '[]',
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "custom_roles_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "custom_roles_name_key" ON "custom_roles"("name");

ALTER TABLE "users" ADD COLUMN "customRoleId" TEXT;
ALTER TABLE "users" ADD CONSTRAINT "users_customRoleId_fkey"
  FOREIGN KEY ("customRoleId") REFERENCES "custom_roles"("id") ON DELETE SET NULL ON UPDATE CASCADE;
