/**
 * DB-backed catalogue reads (Phase 2, spec §5). Server-only: maps Prisma
 * rows onto the SeedProduct/SeedVariant/SeedImage shapes the storefront
 * already renders, so PLP/PDP/search/bag work unchanged whether the data
 * comes from Postgres or (fallback) the Phase 1 seed JSON.
 */
import "server-only";
import { prisma } from "@ecommerce/db/client";
import type {
  SeedCategory,
  SeedImage,
  SeedProduct,
  SeedSizeChart,
  SeedVariant,
} from "./catalog";

/** Collection row as the DB stores it (kind manual|automated). */
export interface DbCollectionRow {
  id: string;
  title: string;
  handle: string;
  kind: string;
  rules: Record<string, unknown> | null;
  productIds: string[];
}

/** Cached DB reachability probe — a dead DB must not hang every page. */
let probeAt = 0;
let probeOk = false;
let probePromise: Promise<boolean> | null = null;
export async function dbAvailable(): Promise<boolean> {
  const now = Date.now();
  if (now - probeAt < 10_000) {
    // A probe is in flight: wait for it instead of returning the stale
    // cached value. Returning a stale `false` while the first probe is
    // still running made every concurrent page fall back to seed data
    // (and 404 for products that only exist in the DB) right after a
    // server restart, when the Prisma engine is still cold.
    if (probePromise) return probePromise;
    return probeOk;
  }
  probePromise = (async () => {
    try {
      await Promise.race([
        prisma.$queryRaw`SELECT 1`,
        new Promise((_, reject) => setTimeout(() => reject(new Error("db probe timeout")), 2000)),
      ]);
      probeOk = true;
    } catch {
      probeOk = false;
    } finally {
      probeAt = Date.now();
      probePromise = null;
    }
    return probeOk;
  })();
  return probePromise;
}

type DbProductRow = Awaited<ReturnType<typeof fetchProductRows>>[number];

async function fetchProductRows(where: Record<string, unknown> = {}) {
  return prisma.product.findMany({
    where: { ...where, deletedAt: null, isDeleted: false },
    include: {
      category: true,
      sizeChart: true,
      variants: { include: { inventory: true }, orderBy: { position: "asc" } },
      images: { orderBy: { sortOrder: "asc" } },
    },
    orderBy: { createdAt: "desc" },
  });
}

function mapVariant(v: DbProductRow["variants"][number]): SeedVariant {
  return {
    id: v.id,
    sku: v.sku,
    optionValues: (v.optionValues ?? {}) as Record<string, string>,
    variantKey: v.variantKey,
    pricePaisa: v.pricePaisa,
    compareAtPaisa: v.compareAtPaisa ?? null,
    costPaisa: v.costPaisa ?? 0,
    barcode: v.barcode ?? null,
    weightGrams: v.weightGrams,
    stock: v.inventory.reduce((n, l) => n + l.onHand, 0),
    status: v.status,
    imageColour: ((v.optionValues ?? {}) as Record<string, string>).Colour ?? "",
  };
}

function mapImage(img: DbProductRow["images"][number], variants: DbProductRow["variants"]): SeedImage {
  const linked = variants.filter((v) => (img.variantIds ?? []).includes(v.id));
  const colours = [...new Set(linked.map((v) => ((v.optionValues ?? {}) as Record<string, string>).Colour).filter(Boolean))];
  return {
    id: img.id,
    url: img.url,
    altText: img.altText,
    width: img.width,
    height: img.height,
    fileSize: img.fileSize,
    sortOrder: img.sortOrder,
    colours,
  };
}

export function mapDbProduct(row: DbProductRow): SeedProduct {
  return {
    id: row.id,
    handle: row.handle,
    title: row.title,
    description: row.description,
    status: row.status as SeedProduct["status"],
    brand: row.brand ?? "",
    vendor: row.vendor ?? "",
    category: row.category?.slug ?? "",
    productType: row.productType ?? "",
    tags: row.tags,
    gender: row.gender ?? "",
    ageGroup: row.ageGroup ?? null,
    sizeChart: row.sizeChartId ?? null,
    optionNames: row.optionNames,
    optionValues: (row.optionValues ?? {}) as SeedProduct["optionValues"],
    images: row.images.map((img) => mapImage(img, row.variants)),
    variants: row.variants.map(mapVariant),
    seoTitle: row.seoTitle ?? "",
    seoDescription: row.seoDescription ?? "",
    publishedAt: row.publishedAt ? row.publishedAt.toISOString() : "",
  };
}

export async function getDbProducts(): Promise<SeedProduct[]> {
  const rows = await fetchProductRows();
  return rows.map(mapDbProduct);
}

export async function getDbActiveProducts(): Promise<SeedProduct[]> {
  const rows = await fetchProductRows({ status: "active" });
  return rows.map(mapDbProduct);
}

export async function getDbProduct(handle: string): Promise<SeedProduct | null> {
  const rows = await fetchProductRows({ handle });
  return rows.length > 0 ? mapDbProduct(rows[0]) : null;
}

export async function getDbCategories(): Promise<SeedCategory[]> {
  const rows = await prisma.category.findMany({ orderBy: { name: "asc" } });
  return rows.map((c) => ({
    id: c.id,
    name: c.name,
    slug: c.slug,
    description: c.description ?? "",
    parentId: c.parentId ?? null,
  }));
}

export async function getDbCollections(): Promise<DbCollectionRow[]> {
  const rows = await prisma.collection.findMany({ orderBy: { title: "asc" } });
  return rows.map((c) => ({
    id: c.id,
    title: c.title,
    handle: c.handle,
    kind: c.kind,
    rules: (c.rules ?? null) as Record<string, unknown> | null,
    productIds: c.productIds,
  }));
}

export async function getDbSizeCharts(): Promise<SeedSizeChart[]> {
  const rows = await prisma.sizeChart.findMany({ orderBy: { name: "asc" } });
  return rows.map((s) => ({
    id: s.id,
    name: s.name,
    category: s.category ?? "",
    description: s.description ?? "",
    howToMeasure: s.howToMeasure ?? "",
    howToMeasureImage: s.howToMeasureImage ?? null,
    fitGuide: s.fitGuide ?? null,
    status: s.status,
    version: s.version,
    measurements: (s.measurements ?? []) as SeedSizeChart["measurements"],
    sizes: (s.sizes ?? []) as SeedSizeChart["sizes"],
    cells: (s.cells ?? []) as SeedSizeChart["cells"],
  }));
}

export async function getDbSizeChart(id: string | null): Promise<SeedSizeChart | null> {
  if (!id) return null;
  const charts = await getDbSizeCharts();
  return charts.find((c) => c.id === id) ?? null;
}
