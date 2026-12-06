/**
 * Storefront pure logic — Phase 3.
 *
 * Filtering, facets, sorting, search, coupon-format validation, bag maths,
 * variant lookup and recently-viewed handling for the Rarehaul storefront.
 *
 * Pure functions only: no UI, no I/O, no imports from the app. Money is
 * integer paisa (never floats); all times are UTC ISO strings.
 *
 * The product/variant shapes below are minimal structural mirrors of the
 * SeedProduct / SeedVariant shapes in apps/storefront/src/lib/catalog.ts —
 * a full SeedProduct is assignable to StorefrontProduct, so callers can pass
 * catalog data straight in.
 */

export interface StorefrontVariant {
  id: string;
  sku: string;
  optionValues: Record<string, string>;
  pricePaisa: number;
  compareAtPaisa: number | null;
  stock: number;
  /** Variant status, e.g. "active" — optional; not used by these helpers. */
  status?: string;
}

export interface StorefrontProduct {
  id: string;
  handle: string;
  title: string;
  description: string;
  status: string;
  brand: string;
  category: string;
  productType: string;
  tags: string[];
  gender: string;
  variants: StorefrontVariant[];
  publishedAt: string;
}

export interface ProductFilters {
  sizes?: string[];
  colours?: string[];
  minPricePaisa?: number;
  maxPricePaisa?: number;
  genders?: string[];
  categories?: string[];
  brands?: string[];
  inStockOnly?: boolean;
  onSaleOnly?: boolean;
  tags?: string[];
}

export interface FacetValue {
  value: string;
  /** Number of products (not variants) that have this value. */
  count: number;
}

export interface ProductFacets {
  sizes: FacetValue[];
  colours: FacetValue[];
  brands: FacetValue[];
  genders: FacetValue[];
  categories: FacetValue[];
  tags: FacetValue[];
}

export type ProductSort =
  | "featured"
  | "newest"
  | "price-asc"
  | "price-desc"
  | "best-selling"
  | "name";

export interface BagLine {
  variantId: string;
  quantity: number;
}

/** Minimal variant shape the bag helpers need (price only). */
export interface BagVariant {
  pricePaisa: number;
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function norm(value: string): string {
  return value.trim().toLowerCase();
}

function normSet(values: readonly string[] | undefined): Set<string> | null {
  if (!values || values.length === 0) return null;
  return new Set(values.map(norm));
}

/**
 * Look up one option value on a variant, matching the axis name
 * case-insensitively (e.g. "size" finds the "Size" axis).
 */
function optionValue(variant: StorefrontVariant, axis: string): string | undefined {
  const wanted = norm(axis);
  for (const [key, value] of Object.entries(variant.optionValues)) {
    if (norm(key) === wanted) return value;
  }
  return undefined;
}

/** Minimum variant price, or null when the product has no variants. */
function minVariantPrice(product: StorefrontProduct): number | null {
  if (product.variants.length === 0) return null;
  return Math.min(...product.variants.map((v) => v.pricePaisa));
}

function isBestseller(product: StorefrontProduct): boolean {
  return product.tags.some((t) => norm(t) === "bestseller");
}

/* ------------------------------------------------------------------ */
/* 1. Filtering                                                        */
/* ------------------------------------------------------------------ */

/**
 * Filter products. A product matches a filter group if ANY of its variants
 * satisfies it (size/colour/price/on-sale are variant-level; gender,
 * category, brand and tags are product-level). Groups combine with AND.
 * Empty arrays are ignored. A price range with min > max is swapped, and
 * negative prices are clamped to 0. When `inStockOnly` is set, the
 * variant-level groups only consider variants with stock > 0.
 */
export function filterProducts(
  products: readonly StorefrontProduct[],
  filters: ProductFilters = {}
): StorefrontProduct[] {
  const sizes = normSet(filters.sizes);
  const colours = normSet(filters.colours);
  const genders = normSet(filters.genders);
  const categories = normSet(filters.categories);
  const brands = normSet(filters.brands);
  const tags = normSet(filters.tags);

  let min = filters.minPricePaisa;
  let max = filters.maxPricePaisa;
  if (min !== undefined) min = Math.max(0, min);
  if (max !== undefined) max = Math.max(0, max);
  if (min !== undefined && max !== undefined && min > max) {
    [min, max] = [max, min];
  }
  const hasPriceFilter = min !== undefined || max !== undefined;

  return products.filter((product) => {
    const variants = filters.inStockOnly
      ? product.variants.filter((v) => v.stock > 0)
      : product.variants;

    if (sizes && !variants.some((v) => {
      const value = optionValue(v, "Size");
      return value !== undefined && sizes.has(norm(value));
    })) return false;

    if (colours && !variants.some((v) => {
      const colour = optionValue(v, "Colour") ?? optionValue(v, "Color");
      return colour !== undefined && colours.has(norm(colour));
    })) return false;

    if (hasPriceFilter && !variants.some((v) => {
      if (min !== undefined && v.pricePaisa < min) return false;
      if (max !== undefined && v.pricePaisa > max) return false;
      return true;
    })) return false;

    if (filters.onSaleOnly && !variants.some(
      (v) => v.compareAtPaisa != null && v.compareAtPaisa > v.pricePaisa
    )) return false;

    if (filters.inStockOnly && variants.length === 0) return false;

    if (genders && !genders.has(norm(product.gender))) return false;
    if (categories && !categories.has(norm(product.category))) return false;
    if (brands && !brands.has(norm(product.brand))) return false;
    if (tags && !product.tags.some((t) => tags.has(norm(t)))) return false;

    return true;
  });
}

/* ------------------------------------------------------------------ */
/* 2. Facets                                                           */
/* ------------------------------------------------------------------ */

function sortFacetValues(counts: Map<string, { value: string; count: number }>): FacetValue[] {
  return [...counts.values()].sort((a, b) =>
    b.count - a.count || a.value.localeCompare(b.value)
  );
}

function bump(counts: Map<string, { value: string; count: number }>, value: string): void {
  const key = norm(value);
  const entry = counts.get(key);
  if (entry) entry.count += 1;
  else counts.set(key, { value: value.trim(), count: 1 });
}

/**
 * Facet counts for the given products. Each value counts the products that
 * have it (a product counts once per value, however many of its variants
 * share it). Results are sorted by count desc, then value asc, and only
 * values present in the given products appear.
 */
export function filterFacets(products: readonly StorefrontProduct[]): ProductFacets {
  const sizes = new Map<string, { value: string; count: number }>();
  const colours = new Map<string, { value: string; count: number }>();
  const brands = new Map<string, { value: string; count: number }>();
  const genders = new Map<string, { value: string; count: number }>();
  const categories = new Map<string, { value: string; count: number }>();
  const tags = new Map<string, { value: string; count: number }>();

  for (const product of products) {
    // Distinct normalised values per product, keeping the first-seen
    // display spelling for each, so a product counts once per value.
    const productSizes = new Map<string, string>();
    const productColours = new Map<string, string>();
    for (const variant of product.variants) {
      const size = optionValue(variant, "Size");
      if (size !== undefined && !productSizes.has(norm(size))) {
        productSizes.set(norm(size), size.trim());
      }
      const colour = optionValue(variant, "Colour") ?? optionValue(variant, "Color");
      if (colour !== undefined && !productColours.has(norm(colour))) {
        productColours.set(norm(colour), colour.trim());
      }
    }
    for (const display of productSizes.values()) bump(sizes, display);
    for (const display of productColours.values()) bump(colours, display);

    if (product.brand.trim()) bump(brands, product.brand);
    if (product.gender.trim()) bump(genders, product.gender);
    if (product.category.trim()) bump(categories, product.category);
    for (const tag of product.tags) {
      if (tag.trim()) bump(tags, tag);
    }
  }

  return {
    sizes: sortFacetValues(sizes),
    colours: sortFacetValues(colours),
    brands: sortFacetValues(brands),
    genders: sortFacetValues(genders),
    categories: sortFacetValues(categories),
    tags: sortFacetValues(tags),
  };
}

/* ------------------------------------------------------------------ */
/* 3. Sorting                                                          */
/* ------------------------------------------------------------------ */

/**
 * Sort products. "featured" keeps the input order; "newest" is publishedAt
 * desc; "price-asc"/"price-desc" use the minimum variant price (products
 * with no variants sort last in both directions); "best-selling" puts
 * products tagged "bestseller" first, then featured order; "name" is
 * title localeCompare. Never mutates the input array.
 */
export function sortProducts(
  products: readonly StorefrontProduct[],
  sort: ProductSort
): StorefrontProduct[] {
  const indexed = products.map((product, index) => ({ product, index }));
  const byFeatured = (a: { index: number }, b: { index: number }) => a.index - b.index;

  indexed.sort((a, b) => {
    switch (sort) {
      case "newest": {
        const ta = Date.parse(a.product.publishedAt);
        const tb = Date.parse(b.product.publishedAt);
        const da = Number.isNaN(ta) ? 0 : ta;
        const db = Number.isNaN(tb) ? 0 : tb;
        return db - da || byFeatured(a, b);
      }
      case "price-asc":
      case "price-desc": {
        const pa = minVariantPrice(a.product);
        const pb = minVariantPrice(b.product);
        if (pa === null && pb === null) return byFeatured(a, b);
        if (pa === null) return 1;
        if (pb === null) return -1;
        return (sort === "price-asc" ? pa - pb : pb - pa) || byFeatured(a, b);
      }
      case "best-selling": {
        const ba = isBestseller(a.product) ? 0 : 1;
        const bb = isBestseller(b.product) ? 0 : 1;
        return ba - bb || byFeatured(a, b);
      }
      case "name":
        return a.product.title.localeCompare(b.product.title) || byFeatured(a, b);
      case "featured":
      default:
        return byFeatured(a, b);
    }
  });

  return indexed.map(({ product }) => product);
}

/* ------------------------------------------------------------------ */
/* 4. Search                                                           */
/* ------------------------------------------------------------------ */

/**
 * Does the product match the query? Matches (case-insensitive substring)
 * title, description, productType, brand, handle, tags, variant SKUs and
 * variant option values. A query under 2 chars after trimming never matches.
 */
export function searchMatch(query: string, product: StorefrontProduct): boolean {
  const q = norm(query);
  if (q.length < 2) return false;
  const haystack = [
    product.title,
    product.description,
    product.productType,
    product.brand,
    product.handle,
    ...product.tags,
    ...product.variants.map((v) => v.sku),
    ...product.variants.flatMap((v) => Object.values(v.optionValues)),
  ].join(" ").toLowerCase();
  return haystack.includes(q);
}

/**
 * Relevance score for a query (0 = no match). Points, each counted once
 * per product: title starts-with 10, title contains 8, SKU exact 9, SKU
 * contains 7, tag exact 6, tag contains 4, option value contains 4,
 * description contains 2, brand/handle contains 3. A query under 2 chars
 * after trimming scores 0. (productType matches via searchMatch but earns
 * no points.)
 */
export function searchScore(query: string, product: StorefrontProduct): number {
  const q = norm(query);
  if (q.length < 2) return 0;
  let score = 0;

  const title = product.title.toLowerCase();
  if (title.startsWith(q)) score += 10;
  else if (title.includes(q)) score += 8;

  const skus = product.variants.map((v) => v.sku.toLowerCase());
  if (skus.some((s) => s === q)) score += 9;
  else if (skus.some((s) => s.includes(q))) score += 7;

  const tags = product.tags.map((t) => t.toLowerCase());
  if (tags.some((t) => t === q)) score += 6;
  else if (tags.some((t) => t.includes(q))) score += 4;

  const optionValues = product.variants.flatMap((v) =>
    Object.values(v.optionValues).map((o) => o.toLowerCase())
  );
  if (optionValues.some((o) => o.includes(q))) score += 4;

  if (product.description.toLowerCase().includes(q)) score += 2;

  if (
    product.brand.toLowerCase().includes(q) ||
    product.handle.toLowerCase().includes(q)
  ) score += 3;

  return score;
}

/**
 * Search active products only, sorted by score desc (input order breaks
 * ties), keeping only products with a score above 0.
 */
export function searchProductsList(
  query: string,
  products: readonly StorefrontProduct[]
): StorefrontProduct[] {
  return products
    .map((product, index) => ({ product, index, score: searchScore(query, product) }))
    .filter(({ product, score }) => product.status === "active" && score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map(({ product }) => product);
}

/* ------------------------------------------------------------------ */
/* 5. Coupon format (Phase 8 does the discount engine)                */
/* ------------------------------------------------------------------ */

/**
 * Validate a coupon code's format only: trimmed and uppercased, 4–20
 * letters or digits. Returns `{ ok: true }` or `{ ok: false, error }`.
 */
export function validateCouponFormat(code: string): { ok: boolean; error?: string } {
  const normalised = code.trim().toUpperCase();
  if (/^[A-Z0-9]{4,20}$/.test(normalised)) return { ok: true };
  return { ok: false, error: "Coupon codes are 4–20 letters or numbers." };
}

/* ------------------------------------------------------------------ */
/* 6. Bag helpers                                                      */
/* ------------------------------------------------------------------ */

/** One bag line's total: variant price × quantity (integer paisa). */
export function bagLineTotal(line: BagLine, variant: BagVariant): number {
  return variant.pricePaisa * line.quantity;
}

/**
 * Bag subtotal over plain line data. Lines whose variant is missing from
 * `variantsById` are skipped. `count` is the total quantity of the
 * lines that were found.
 */
export function bagSubtotal(
  lines: readonly BagLine[],
  variantsById: Map<string, BagVariant>
): { count: number; subtotalPaisa: number } {
  let count = 0;
  let subtotalPaisa = 0;
  for (const line of lines) {
    const variant = variantsById.get(line.variantId);
    if (!variant) continue;
    count += line.quantity;
    subtotalPaisa += bagLineTotal(line, variant);
  }
  return { count, subtotalPaisa };
}

/**
 * Clamp a requested quantity to what can actually be bought: 0 when there
 * is no stock, otherwise at least 1 and at most the stock and `maxPerItem`
 * (default 10).
 */
export function clampBagQuantity(requested: number, stock: number, maxPerItem = 10): number {
  if (stock <= 0) return 0;
  return Math.min(Math.max(Math.floor(requested), 1), stock, maxPerItem);
}

/**
 * Inside-Dhaka delivery charge (integer paisa): free once the subtotal
 * reaches `freeOverPaisa` (default ৳2,000 = 200000 paisa), and 0 for an
 * empty / non-positive subtotal; otherwise `insideDhakaCharge`
 * (default ৳70 = 7000 paisa).
 */
export function deliveryChargePaisa(
  subtotalPaisa: number,
  insideDhakaCharge = 7000,
  freeOverPaisa = 200000
): number {
  if (subtotalPaisa <= 0 || subtotalPaisa >= freeOverPaisa) return 0;
  return insideDhakaCharge;
}

/* ------------------------------------------------------------------ */
/* 7. Variant lookup                                                   */
/* ------------------------------------------------------------------ */

/**
 * Find the variant whose option values match ALL given axes (axis names
 * and values compared case-insensitively, trimmed), or undefined when no
 * variant matches. An empty `partial` matches the first variant.
 */
export function findVariant(
  product: StorefrontProduct,
  partial: Record<string, string>
): StorefrontVariant | undefined {
  const wanted = Object.entries(partial).map(([axis, value]) => [norm(axis), norm(value)] as const);
  return product.variants.find((variant) =>
    wanted.every(([axis, value]) => {
      const actual = optionValue(variant, axis);
      return actual !== undefined && norm(actual) === value;
    })
  );
}

/**
 * Availability of a single axis value on a product: `exists` when some
 * variant has that axis=value, `inStock` when at least one such variant
 * has stock > 0.
 */
export function variantAvailability(
  product: StorefrontProduct,
  axis: string,
  value: string
): { exists: boolean; inStock: boolean } {
  const wanted = norm(value);
  const matching = product.variants.filter((variant) => {
    const actual = optionValue(variant, axis);
    return actual !== undefined && norm(actual) === wanted;
  });
  return {
    exists: matching.length > 0,
    inStock: matching.some((v) => v.stock > 0),
  };
}

/* ------------------------------------------------------------------ */
/* 8. Recently viewed                                                  */
/* ------------------------------------------------------------------ */

/**
 * Add a product handle to the front of the recently-viewed list, removing
 * any earlier occurrence and capping the list at `max` (default 8).
 * Pure — no localStorage. Returns a new list; the input is untouched.
 * An empty handle leaves the list unchanged (still capped).
 */
export function recentlyViewedAdd(list: readonly string[], handle: string, max = 8): string[] {
  const cleaned = handle.trim();
  const deduped = list.filter((h) => h !== cleaned);
  const next = cleaned ? [cleaned, ...deduped] : deduped;
  return next.slice(0, Math.max(0, max));
}
