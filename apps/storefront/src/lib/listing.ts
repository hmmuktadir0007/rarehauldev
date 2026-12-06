/**
 * Shared listing logic (spec §3.4, §3.8): parses PLP/search URL params
 * into the core filter/sort functions and builds toggle URLs, so the
 * collection page and the search results page behave identically.
 */
import { filterFacets, filterProducts, sortProducts, type ProductFilters, type ProductSort } from "@ecommerce/core/storefront";
import type { SeedProduct } from "./catalog";

export type ListingFilters = ProductFilters;
export type ListingSort = ProductSort;

export interface ListingParams {
  filters: ListingFilters;
  sort: ListingSort;
}

const SORTS: ListingSort[] = ["featured", "newest", "price-asc", "price-desc", "best-selling", "name"];

function splitList(value: string | string[] | undefined): string[] {
  if (typeof value !== "string") return [];
  return value.split(",").map((s) => s.trim()).filter(Boolean);
}

function parsePrice(value: string | string[] | undefined): number | undefined {
  if (typeof value !== "string") return undefined;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return undefined;
  return Math.round(n * 100); // BDT -> paisa
}

/** Parse query params (collection page or search page) into filters + sort. */
export function parseListingParams(sp: Record<string, string | string[] | undefined>): ListingParams {
  const sortRaw = typeof sp.sort === "string" ? sp.sort : "featured";
  const sort: ListingSort = (SORTS as string[]).includes(sortRaw) ? (sortRaw as ListingSort) : "featured";
  return {
    sort,
    filters: {
      sizes: splitList(sp.size),
      colours: splitList(sp.colour),
      minPricePaisa: parsePrice(sp.min_price),
      maxPricePaisa: parsePrice(sp.max_price),
      genders: splitList(sp.gender),
      categories: splitList(sp.category),
      brands: splitList(sp.brand),
      tags: splitList(sp.tag),
      inStockOnly: sp.in_stock === "1",
      onSaleOnly: sp.sale === "1",
    },
  };
}

/** Apply filters + sort to a product list. */
export function applyListing(products: SeedProduct[], params: ListingParams): SeedProduct[] {
  return sortProducts(filterProducts(products as never, params.filters) as never, params.sort) as unknown as SeedProduct[];
}

export { filterFacets };

/** Build a URL with one query param toggled (multi-value lists are comma-joined). */
export function toggleUrl(
  base: string,
  current: Record<string, string | string[] | undefined>,
  key: string,
  value: string,
): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(current)) {
    if (typeof v === "string" && v) q.set(k, v);
  }
  const existing = splitList(current[key]);
  const next = existing.includes(value) ? existing.filter((v) => v !== value) : [...existing, value];
  if (next.length > 0) q.set(key, next.join(","));
  else q.delete(key);
  const s = q.toString();
  return s ? `${base}?${s}` : base;
}

/** Build a URL with a single-value param set (or removed when value is undefined). */
export function setUrl(
  base: string,
  current: Record<string, string | string[] | undefined>,
  patch: Record<string, string | undefined>,
): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(current)) {
    if (typeof v === "string" && v) q.set(k, v);
  }
  for (const [k, v] of Object.entries(patch)) {
    if (v) q.set(k, v);
    else q.delete(k);
  }
  const s = q.toString();
  return s ? `${base}?${s}` : base;
}

/** True when any filter (not sort) is active. */
export function hasActiveFilters(filters: ListingFilters): boolean {
  return Boolean(
    filters.sizes?.length ||
      filters.colours?.length ||
      filters.minPricePaisa !== undefined ||
      filters.maxPricePaisa !== undefined ||
      filters.genders?.length ||
      filters.categories?.length ||
      filters.brands?.length ||
      filters.tags?.length ||
      filters.inStockOnly ||
      filters.onSaleOnly,
  );
}
