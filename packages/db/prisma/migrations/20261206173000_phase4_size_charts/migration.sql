-- Phase 4: size chart versioning + fit guide (spec §7.3). Additive only.
ALTER TABLE "size_charts" ADD COLUMN "fitGuide" TEXT;
ALTER TABLE "size_charts" ADD COLUMN "howToMeasureImage" TEXT;

CREATE TABLE "size_chart_versions" (
    "id" TEXT NOT NULL,
    "chartId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "snapshot" JSONB NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "size_chart_versions_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "size_chart_versions_chartId_version_key" ON "size_chart_versions"("chartId", "version");
ALTER TABLE "size_chart_versions" ADD CONSTRAINT "size_chart_versions_chartId_fkey"
  FOREIGN KEY ("chartId") REFERENCES "size_charts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
