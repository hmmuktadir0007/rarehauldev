/**
 * Seed script — spec §18. Loads seed/seed-data.json into Postgres via Prisma.
 * Run: npm run db:seed   (requires DATABASE_URL and a running Postgres)
 * Idempotent: upserts by handle / sku / slug / email, so re-running is safe.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();
const __dirname = dirname(fileURLToPath(import.meta.url));
const seed = JSON.parse(readFileSync(join(__dirname, "seed-data.json"), "utf-8"));

async function main() {
  await prisma.location.upsert({
    where: { name: "Main Warehouse" },
    update: {},
    create: { id: "loc-main", name: "Main Warehouse", address: "Dhaka, Bangladesh", isDefault: true },
  });

  for (const c of seed.categories) {
    await prisma.category.upsert({
      where: { slug: c.slug },
      update: { name: c.name, description: c.description },
      create: { id: c.id, name: c.name, slug: c.slug, description: c.description },
    });
  }

  for (const col of seed.collections ?? []) {
    await prisma.collection.upsert({
      where: { handle: col.handle },
      update: { title: col.title, kind: col.kind, rules: col.rules ?? {} },
      create: {
        id: col.id, title: col.title, handle: col.handle,
        kind: col.kind, rules: col.rules ?? {},
      },
    });
  }

  for (const sc of seed.sizeCharts) {
    await prisma.sizeChart.upsert({
      where: { name: sc.name },
      update: { measurements: sc.measurements, sizes: sc.sizes, cells: sc.cells, version: sc.version },
      create: {
        id: sc.id, name: sc.name, category: sc.category, description: sc.description,
        howToMeasure: sc.howToMeasure, status: sc.status, version: sc.version,
        measurements: sc.measurements, sizes: sc.sizes, cells: sc.cells,
      },
    });
  }

  for (const u of seed.users) {
    await prisma.user.upsert({
      where: { email: u.email },
      update: { role: u.role, name: u.name },
      create: { id: u.id, email: u.email, name: u.name, role: u.role, passwordHash: u.passwordHash },
    });
  }

  for (const p of seed.products) {
    const product = await prisma.product.upsert({
      where: { handle: p.handle },
      update: { title: p.title, description: p.description, status: p.status, tags: p.tags },
      create: {
        id: p.id, handle: p.handle, title: p.title, description: p.description,
        status: p.status, brand: p.brand, vendor: p.vendor,
        categoryId: `cat-${p.category}`, productType: p.productType, tags: p.tags,
        gender: p.gender, ageGroup: p.ageGroup,
        sizeChartId: p.sizeChart ?? null, optionNames: p.optionNames,
        optionValues: p.optionValues, publishedAt: p.publishedAt ? new Date(p.publishedAt) : null,
        seoTitle: p.seoTitle, seoDescription: p.seoDescription,
      },
    });

    for (const img of p.images) {
      await prisma.image.upsert({
        where: { id: img.id },
        update: { url: img.url, altText: img.altText },
        create: {
          id: img.id, productId: product.id, url: img.url, altText: img.altText,
          width: img.width, height: img.height, fileSize: img.fileSize, sortOrder: img.sortOrder,
        },
      });
    }

    for (const v of p.variants) {
      const variant = await prisma.variant.upsert({
        where: { sku: v.sku },
        update: { pricePaisa: v.pricePaisa, compareAtPaisa: v.compareAtPaisa },
        create: {
          id: v.id, productId: product.id, sku: v.sku, optionValues: v.optionValues,
          variantKey: v.variantKey, pricePaisa: v.pricePaisa, compareAtPaisa: v.compareAtPaisa,
          costPaisa: v.costPaisa, barcode: v.barcode, weightGrams: v.weightGrams,
          status: v.status,
        },
      });
      await prisma.inventoryLevel.upsert({
        where: { variantId_locationId: { variantId: variant.id, locationId: "loc-main" } },
        update: { onHand: v.stock },
        create: {
          variantId: variant.id, locationId: "loc-main", onHand: v.stock,
          reserved: 0, lowStockThreshold: 2, trackInventory: true, allowBackorder: false,
        },
      });
    }
  }

  console.log(`Seeded ${seed.products.length} products, ${seed.categories.length} categories, ${seed.sizeCharts.length} size chart(s).`);
}

main()
  .catch((e) => { console.error(e); process.exit(1); })
  .finally(() => prisma.$disconnect());
