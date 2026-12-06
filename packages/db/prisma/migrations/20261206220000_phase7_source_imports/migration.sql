-- AlterTable
ALTER TABLE "products" ADD COLUMN     "autoSyncPrices" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "importAdapterId" TEXT,
ADD COLUMN     "rightsConfirmed" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "sourceSku" TEXT,
ADD COLUMN     "sourceUrl" TEXT;

-- AlterTable
ALTER TABLE "variants" ADD COLUMN     "sourceCurrency" TEXT,
ADD COLUMN     "sourcePriceMinor" INTEGER,
ADD COLUMN     "sourceSku" TEXT;

-- CreateTable
CREATE TABLE "source_import_items" (
    "id" TEXT NOT NULL,
    "jobId" TEXT,
    "adapterId" TEXT NOT NULL,
    "ref" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "reason" TEXT,
    "rawData" JSONB,
    "mappedData" JSONB,
    "diff" JSONB,
    "priceAlert" BOOLEAN NOT NULL DEFAULT false,
    "retryCount" INTEGER NOT NULL DEFAULT 0,
    "nextRetryAt" TIMESTAMP(3),
    "rightsConfirmed" BOOLEAN NOT NULL DEFAULT false,
    "productId" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "source_import_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "attribute_mappings" (
    "id" TEXT NOT NULL,
    "adapterId" TEXT NOT NULL DEFAULT 'global',
    "sourceAttribute" TEXT NOT NULL,
    "sourceValue" TEXT NOT NULL,
    "storeValue" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "attribute_mappings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "source_credentials" (
    "id" TEXT NOT NULL,
    "adapterId" TEXT NOT NULL,
    "encryptedBlob" TEXT NOT NULL,
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "source_credentials_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "source_import_items_jobId_idx" ON "source_import_items"("jobId");

-- CreateIndex
CREATE INDEX "source_import_items_status_idx" ON "source_import_items"("status");

-- CreateIndex
CREATE INDEX "source_import_items_productId_idx" ON "source_import_items"("productId");

-- CreateIndex
CREATE UNIQUE INDEX "attribute_mappings_adapterId_sourceAttribute_sourceValue_key" ON "attribute_mappings"("adapterId", "sourceAttribute", "sourceValue");

-- CreateIndex
CREATE UNIQUE INDEX "source_credentials_adapterId_key" ON "source_credentials"("adapterId");

-- CreateIndex
CREATE INDEX "products_sourceUrl_idx" ON "products"("sourceUrl");

-- CreateIndex
CREATE INDEX "products_sourceSku_idx" ON "products"("sourceSku");

-- AddForeignKey
ALTER TABLE "source_import_items" ADD CONSTRAINT "source_import_items_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "import_jobs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "source_import_items" ADD CONSTRAINT "source_import_items_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE SET NULL ON UPDATE CASCADE;

