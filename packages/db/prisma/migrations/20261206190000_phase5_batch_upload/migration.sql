-- Phase 5: batch product upload (spec §6.2). Additive only.
ALTER TABLE "products" ADD COLUMN "imageMissing" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "import_jobs" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'bulk-upload',
    "parentId" TEXT,
    "fileName" TEXT NOT NULL,
    "fileKey" TEXT NOT NULL,
    "fileSizeBytes" INTEGER NOT NULL,
    "fileHash" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'uploaded',
    "onExisting" TEXT NOT NULL DEFAULT 'update',
    "createCategories" BOOLEAN NOT NULL DEFAULT true,
    "commitValidOnly" BOOLEAN NOT NULL DEFAULT false,
    "claimedAt" TIMESTAMP(3),
    "totalRows" INTEGER NOT NULL DEFAULT 0,
    "processedRows" INTEGER NOT NULL DEFAULT 0,
    "progressPct" INTEGER NOT NULL DEFAULT 0,
    "currentRow" INTEGER NOT NULL DEFAULT 0,
    "preview" JSONB,
    "errors" JSONB,
    "report" JSONB,
    "parsedData" JSONB,
    "rollbackData" JSONB,
    "errorReportKey" TEXT,
    "productId" TEXT,
    "productHandle" TEXT,
    "createdById" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "rolledBackAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "import_jobs_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "import_jobs_status_idx" ON "import_jobs"("status");
CREATE INDEX "import_jobs_parentId_idx" ON "import_jobs"("parentId");
CREATE INDEX "import_jobs_createdAt_idx" ON "import_jobs"("createdAt");
ALTER TABLE "import_jobs" ADD CONSTRAINT "import_jobs_parentId_fkey"
  FOREIGN KEY ("parentId") REFERENCES "import_jobs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
