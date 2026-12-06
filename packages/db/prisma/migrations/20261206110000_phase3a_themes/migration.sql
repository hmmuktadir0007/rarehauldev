-- Phase 3A: theme library, versioning, preview tokens, render logs and
-- notification templates (spec §3A.11 / §3A.13). Additive only.
CREATE TYPE "ThemeStatus" AS ENUM ('DRAFT', 'LIVE', 'ARCHIVED');

CREATE TABLE "themes" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "status" "ThemeStatus" NOT NULL DEFAULT 'DRAFT',
    "files" JSONB NOT NULL,
    "createdBy" TEXT NOT NULL,
    "updatedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "themes_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "theme_versions" (
    "id" TEXT NOT NULL,
    "themeId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "summary" TEXT NOT NULL,
    "files" JSONB NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "theme_versions_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "theme_versions_themeId_version_key" ON "theme_versions"("themeId", "version");
ALTER TABLE "theme_versions" ADD CONSTRAINT "theme_versions_themeId_fkey"
  FOREIGN KEY ("themeId") REFERENCES "themes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "theme_preview_tokens" (
    "id" TEXT NOT NULL,
    "themeId" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "theme_preview_tokens_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "theme_preview_tokens_token_key" ON "theme_preview_tokens"("token");
ALTER TABLE "theme_preview_tokens" ADD CONSTRAINT "theme_preview_tokens_themeId_fkey"
  FOREIGN KEY ("themeId") REFERENCES "themes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "theme_render_logs" (
    "id" TEXT NOT NULL,
    "themeId" TEXT,
    "template" TEXT NOT NULL,
    "success" BOOLEAN NOT NULL,
    "error" TEXT,
    "durationMs" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "theme_render_logs_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "theme_render_logs_createdAt_idx" ON "theme_render_logs"("createdAt");
CREATE INDEX "theme_render_logs_themeId_createdAt_idx" ON "theme_render_logs"("themeId", "createdAt");

CREATE TABLE "notification_templates" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "subject" TEXT,
    "bodyLiquid" TEXT NOT NULL,
    "locale" TEXT NOT NULL DEFAULT 'en',
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "notification_templates_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "notification_templates_key_key" ON "notification_templates"("key");
