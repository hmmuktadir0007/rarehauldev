/**
 * Catalogue read layer — Phase 1.
 * Reads the PUBLIC seed data (packages/db/seed/seed-public.json) directly,
 * so the storefront renders without a live Postgres. The public file
 * contains no users — the admin password hash lives only in the full
 * seed-data.json, read server-side by server-catalog.ts. When the DB is connected
 * (Phase 2), this module is replaced by Prisma queries with the same
 * return shapes; the pages above it do not change.
 *
 * All money is integer paisa (spec §10). All times are UTC ISO strings.
 */
import seedData from "@ecommerce/db/seed/seed-public.json";

export interface SeedVariant {
  id: string;
  sku: string;
  optionValues: Record<string, string>;
  variantKey: string;
  pricePaisa: number;
  compareAtPaisa: number | null;
  costPaisa: number;
  barcode: string | null;
  weightGrams: number;
  stock: number;
  status: string;
  imageColour: string;
}

export interface SeedImage {
  id: string;
  url: string;
  altText: string;
  width: number;
  height: number;
  fileSize: number;
  sortOrder: number;
  colours: string[];
}

export interface SeedProduct {
  id: string;
  handle: string;
  title: string;
  description: string;
  status: "active" | "draft" | "archived";
  brand: string;
  vendor: string;
  category: string;
  productType: string;
  tags: string[];
  gender: string;
  ageGroup: string | null;
  sizeChart: string | null;
  optionNames: string[];
  optionValues: Record<string, Array<{ value: string; swatchHex: string | null; order: number }>>;
  images: SeedImage[];
  variants: SeedVariant[];
  seoTitle: string;
  seoDescription: string;
  publishedAt: string;
}

export interface SeedSizeChart {
  id: string;
  name: string;
  category: string;
  description: string;
  howToMeasure: string;
  howToMeasureImage?: string | null;
  fitGuide?: string | null;
  status: string;
  version: number;
  measurements: Array<{ name: string; howToMeasure: string; order: number }>;
  sizes: Array<{ label: string; order: number; fitNote?: string | null }>;
  cells: Array<{ measurement: string; size: string; minCm: number; maxCm: number | null }>;
}

export interface SeedCategory {
  id: string;
  name: string;
  slug: string;
  description: string;
  parentId: string | null;
}

export const settings = seedData.settings as {
  storeName: string;
  currency: string;
  timezone: string;
  deliveryChargeInsideDhakaPaisa: number;
  deliveryChargeOutsideDhakaPaisa: number;
  maxQuantityPerItem: number;
  announcement: string;
};

export const categories = seedData.categories as SeedCategory[];
export const sizeCharts = seedData.sizeCharts as SeedSizeChart[];
export const products = seedData.products as SeedProduct[];
export const collections = seedData.collections as Array<{
  id: string;
  title: string;
  handle: string;
  kind: string;
  rules: Record<string, unknown>;
}>;


export function getProduct(handle: string): SeedProduct | undefined {
  return products.find((p) => p.handle === handle);
}

export function getActiveProducts(): SeedProduct[] {
  return products.filter((p) => p.status === "active");
}

export function getSizeChart(id: string | null): SeedSizeChart | undefined {
  if (!id) return undefined;
  return sizeCharts.find((c) => c.id === id);
}

export function getCategory(slug: string): SeedCategory | undefined {
  return categories.find((c) => c.slug === slug);
}

export function productsInCollection(handle: string): SeedProduct[] {
  const active = getActiveProducts();
  if (handle === "new") return active.filter((p) => p.tags.includes("new"));
  if (handle === "best-sellers") return active.filter((p) => p.tags.includes("bestseller"));
  if (handle === "sale") return active.filter((p) => p.variants.some((v) => v.compareAtPaisa != null && v.compareAtPaisa > v.pricePaisa));
  const category = getCategory(handle);
  if (category) return active.filter((p) => p.category === category.slug);
  return active;
}

export function collectionTitle(handle: string): string {
  const found = collections.find((c) => c.handle === handle);
  if (found) return found.title;
  const category = getCategory(handle);
  if (category) return category.name;
  return "All products";
}

/** First available variant (used as the PDP default). */
export function firstAvailableVariant(product: SeedProduct): SeedVariant | undefined {
  return product.variants.find((v) => v.status === "active" && v.stock > 0) ?? product.variants[0];
}

export function variantById(product: SeedProduct, variantId: string | null | undefined): SeedVariant | undefined {
  if (!variantId) return undefined;
  return product.variants.find((v) => v.id === variantId);
}

export function minPrice(product: SeedProduct): number {
  return Math.min(...product.variants.map((v) => v.pricePaisa));
}

export function maxCompareAt(product: SeedProduct): number | null {
  const values = product.variants.map((v) => v.compareAtPaisa).filter((v): v is number => v != null);
  return values.length ? Math.max(...values) : null;
}

export function totalStock(product: SeedProduct): number {
  return product.variants.reduce((n, v) => n + v.stock, 0);
}

export function searchProducts(query: string): SeedProduct[] {
  const q = query.trim().toLowerCase();
  if (q.length < 2) return [];
  return getActiveProducts().filter((p) => {
    const haystack = [
      p.title, p.description, p.productType, p.brand, p.handle,
      ...p.tags,
      ...p.variants.map((v) => v.sku),
      ...p.variants.flatMap((v) => Object.values(v.optionValues)),
    ].join(" ").toLowerCase();
    return haystack.includes(q);
  });
}

/** cm -> inches, 1 inch = 2.54 cm, rounded to one decimal (spec §7.2). */
export { cmToInches, inchesToCm } from "@ecommerce/core/sizecharts";
