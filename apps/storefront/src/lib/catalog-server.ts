/**
 * Storefront catalogue access (Phase 2). Async wrappers that read from
 * Postgres when it is reachable and fall back to the Phase 1 seed JSON
 * otherwise — the seed layer stays only as the no-DB fallback.
 */
import "server-only";
import { matchesCollectionRules, type RuleProduct } from "@ecommerce/core/collections";
import {
  categories as seedCategories,
  collections as seedCollections,
  getActiveProducts as seedActive,
  getProduct as seedGetProduct,
  getSizeChart as seedGetSizeChart,
  products as seedProducts,
  productsInCollection as seedInCollection,
  searchProducts as seedSearch,
  sizeCharts as seedSizeCharts,
  type SeedCategory,
  type SeedProduct,
  type SeedSizeChart,
} from "./catalog";
import {
  dbAvailable,
  getDbActiveProducts,
  getDbCategories,
  getDbCollections,
  getDbProduct,
  getDbProducts,
  getDbSizeChart,
  getDbSizeCharts,
  type DbCollectionRow,
} from "./db-catalog";

export async function getProducts(): Promise<SeedProduct[]> {
  if (await dbAvailable()) {
    try {
      return await getDbProducts();
    } catch {
      /* fall through to seed */
    }
  }
  return seedProducts;
}

export async function getActiveProducts(): Promise<SeedProduct[]> {
  if (await dbAvailable()) {
    try {
      return await getDbActiveProducts();
    } catch {
      /* fall through to seed */
    }
  }
  return seedActive();
}

export async function getProduct(handle: string): Promise<SeedProduct | null> {
  if (await dbAvailable()) {
    try {
      const p = await getDbProduct(handle);
      if (p) return p;
    } catch {
      /* fall through to seed */
    }
  }
  return seedGetProduct(handle) ?? null;
}

export async function getCategories(): Promise<SeedCategory[]> {
  if (await dbAvailable()) {
    try {
      return await getDbCategories();
    } catch {
      /* fall through to seed */
    }
  }
  return seedCategories;
}

export async function getCollections(): Promise<DbCollectionRow[]> {
  if (await dbAvailable()) {
    try {
      return await getDbCollections();
    } catch {
      /* fall through to seed */
    }
  }
  return seedCollections.map((c) => ({
    id: c.id,
    title: c.title,
    handle: c.handle,
    kind: c.kind,
    rules: c.rules,
    productIds: [],
  }));
}

export async function getSizeCharts(): Promise<SeedSizeChart[]> {
  if (await dbAvailable()) {
    try {
      return await getDbSizeCharts();
    } catch {
      /* fall through to seed */
    }
  }
  return seedSizeCharts;
}

export async function getSizeChart(id: string | null): Promise<SeedSizeChart | null> {
  if (await dbAvailable()) {
    try {
      return await getDbSizeChart(id);
    } catch {
      /* fall through to seed */
    }
  }
  return seedGetSizeChart(id) ?? null;
}

/** Collection contents from the DB layer (manual IDs + automated rules),
 *  with the same built-in fallbacks the seed layer has. */
export async function productsInCollection(handle: string): Promise<SeedProduct[]> {
  const active = await getActiveProducts();
  const collections = await getCollections();
  const coll = collections.find((c) => c.handle === handle);
  if (coll) {
    if (coll.kind === "manual") {
      return active.filter((p) => coll.productIds.includes(p.id));
    }
    if (coll.kind === "automated" && coll.rules) {
      return active.filter((p) => matchesCollectionRules(snapshot(p), coll.rules));
    }
    return [];
  }
  const categories = await getCategories();
  const category = categories.find((c) => c.slug === handle);
  if (category) return active.filter((p) => p.category === category.slug);
  // No DB collection/category: keep the seed's built-in rails.
  return seedInCollection(handle);
}

export async function collectionTitle(handle: string): Promise<string> {
  const collections = await getCollections();
  const coll = collections.find((c) => c.handle === handle);
  if (coll) return coll.title;
  const categories = await getCategories();
  const category = categories.find((c) => c.slug === handle);
  if (category) return category.name;
  if (handle === "sale") return "Sale";
  if (handle === "best-sellers") return "Best Sellers";
  if (handle === "new") return "New Arrivals";
  return "All Products";
}

export async function searchProducts(q: string): Promise<SeedProduct[]> {
  if (await dbAvailable()) {
    try {
      const active = await getDbActiveProducts();
      const needle = q.trim().toLowerCase();
      if (needle.length < 2) return [];
      return active.filter((p) =>
        [
          p.title,
          p.description,
          p.productType,
          p.brand,
          p.handle,
          ...p.tags,
          ...p.variants.map((v) => v.sku),
          ...p.variants.flatMap((v) => Object.values(v.optionValues)),
        ]
          .join(" ")
          .toLowerCase()
          .includes(needle)
      );
    } catch {
      /* fall through to seed */
    }
  }
  return seedSearch(q);
}

/** Minimal product snapshot for automated-collection rule matching. */
function snapshot(p: SeedProduct): RuleProduct {
  return {
    tags: p.tags,
    minPricePaisa: Math.min(...p.variants.map((v) => v.pricePaisa)),
    hasCompareAt: p.variants.some((v) => v.compareAtPaisa != null && v.compareAtPaisa > v.pricePaisa),
    category: p.category || null,
    brand: p.brand || null,
    productType: p.productType || null,
    gender: p.gender || null,
    status: p.status,
  };
}
