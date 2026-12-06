-- Phase 3: storefront customer accounts, newsletter sign-ups and
-- back-in-stock notification requests. Additive only — no existing
-- model, column or constraint is changed.
-- Customer.passwordHash is nullable: guest-checkout customers never set
-- one. Customer.addresses stores a JSON array of CustomerAddress
-- objects (see apps/storefront/src/lib/customers.ts).

ALTER TABLE "customers" ADD COLUMN "passwordHash" TEXT;
ALTER TABLE "customers" ADD COLUMN "addresses" JSONB NOT NULL DEFAULT '[]'::jsonb;

CREATE TABLE "newsletter_subscribers" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "locale" TEXT NOT NULL DEFAULT 'en',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "newsletter_subscribers_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "newsletter_subscribers_email_key" ON "newsletter_subscribers"("email");

CREATE TABLE "stock_notify_requests" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "variantId" TEXT NOT NULL,
    "productHandle" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "notifiedAt" TIMESTAMP(3),
    CONSTRAINT "stock_notify_requests_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "stock_notify_requests_variantId_idx" ON "stock_notify_requests"("variantId");
