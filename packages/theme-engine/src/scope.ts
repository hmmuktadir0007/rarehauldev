/**
 * Liquid scope builders — spec §3A.4. Convert platform data into the
 * objects Liquid templates read. Prices stay integer paisa; times are
 * ISO strings (the date filter renders them in Asia/Dhaka).
 */

export interface ScopeImage {
  url: string;
  alt: string;
  width?: number;
  height?: number;
}

export interface ScopeVariant {
  id: string;
  title: string;
  price: number;
  compare_at_price: number | null;
  available: boolean;
  inventory_quantity: number;
  sku: string;
  option1: string | null;
  option2: string | null;
  option3: string | null;
  image: ScopeImage | null;
}

export interface ScopeProduct {
  id: string;
  handle: string;
  title: string;
  url: string;
  description: string;
  type: string;
  vendor: string;
  tags: string[];
  price: number;
  compare_at_price: number | null;
  available: boolean;
  options: Array<{ name: string; values: string[] }>;
  variants: ScopeVariant[];
  images: ScopeImage[];
  featured_image: ScopeImage | null;
  selected_or_first_available_variant: ScopeVariant | null;
  metafields: Record<string, unknown>;
  size_chart?: Record<string, unknown> | null;
  created_at?: string;
}

export interface ProductInput {
  id: string;
  handle: string;
  title: string;
  description?: string;
  productType?: string | null;
  vendor?: string | null;
  tags?: string[];
  optionNames?: string[];
  optionValues?: Record<string, Array<{ value: string } | string>>;
  variants: Array<{
    id: string;
    sku: string;
    pricePaisa: number;
    compareAtPaisa?: number | null;
    onHand: number;
    reserved?: number;
    optionValues?: Record<string, string>;
    imageUrl?: string | null;
    imageAlt?: string | null;
  }>;
  images: Array<{ url: string; altText?: string; width?: number; height?: number }>;
  createdAt?: string | Date;
  sizeChart?: Record<string, unknown> | null;
}

export function buildProductScope(p: ProductInput, selectedVariantId?: string | null): ScopeProduct {
  const variants: ScopeVariant[] = p.variants.map((v, i) => {
    const opts = v.optionValues ?? {};
    const names = p.optionNames ?? [];
    const img = v.imageUrl
      ? { url: v.imageUrl, alt: v.imageAlt ?? p.title }
      : (p.images[0] ? { url: p.images[0].url, alt: p.images[0].altText ?? p.title } : null);
    return {
      id: v.id,
      title: names.map((n) => opts[n] ?? "").filter(Boolean).join(" / ") || `Variant ${i + 1}`,
      price: v.pricePaisa,
      compare_at_price: v.compareAtPaisa ?? null,
      available: v.onHand - (v.reserved ?? 0) > 0,
      inventory_quantity: Math.max(0, v.onHand - (v.reserved ?? 0)),
      sku: v.sku,
      option1: names[0] ? (opts[names[0]] ?? null) : null,
      option2: names[1] ? (opts[names[1]] ?? null) : null,
      option3: names[2] ? (opts[names[2]] ?? null) : null,
      image: img,
    };
  });
  const images: ScopeImage[] = p.images.map((im) => ({
    url: im.url,
    alt: im.altText ?? p.title,
    width: im.width,
    height: im.height,
  }));
  const selected =
    variants.find((v) => v.id === selectedVariantId) ??
    variants.find((v) => v.available) ??
    variants[0] ??
    null;
  const prices = variants.map((v) => v.price);
  const compareAts = variants.map((v) => v.compare_at_price).filter((x): x is number => x !== null);
  return {
    id: p.id,
    handle: p.handle,
    title: p.title,
    url: `/products/${p.handle}`,
    description: p.description ?? "",
    type: p.productType ?? "",
    vendor: p.vendor ?? "",
    tags: p.tags ?? [],
    price: prices.length ? Math.min(...prices) : 0,
    compare_at_price: compareAts.length ? Math.max(...compareAts) : null,
    available: variants.some((v) => v.available),
    options: (p.optionNames ?? []).map((name) => ({
      name,
      values: Array.from(
        new Set(
          variants
            .map((v) => {
              const idx = (p.optionNames ?? []).indexOf(name);
              return idx === 0 ? v.option1 : idx === 1 ? v.option2 : v.option3;
            })
            .filter((x): x is string => x !== null),
        ),
      ),
    })),
    variants,
    images,
    featured_image: images[0] ?? null,
    selected_or_first_available_variant: selected,
    metafields: {},
    size_chart: p.sizeChart ?? null,
    created_at: p.createdAt ? new Date(p.createdAt).toISOString() : undefined,
  };
}

export interface CollectionInput {
  handle: string;
  title: string;
  description?: string;
  image?: ScopeImage | null;
  products: ScopeProduct[];
}

export function buildCollectionScope(
  c: CollectionInput,
  opts: {
    sortBy?: string;
    filters?: Array<{ label: string; values: Array<{ label: string; value: string; count: number; active: boolean }> }>;
  } = {},
): Record<string, unknown> {
  return {
    handle: c.handle,
    title: c.title,
    url: `/collections/${c.handle}`,
    description: c.description ?? "",
    products: c.products,
    products_count: c.products.length,
    image: c.image ?? null,
    filters: opts.filters ?? [],
    sort_by: opts.sortBy ?? "featured",
    sort_options: [
      { value: "featured", name: "Featured" },
      { value: "newest", name: "Newest" },
      { value: "price-asc", name: "Price: Low to High" },
      { value: "price-desc", name: "Price: High to Low" },
      { value: "best-selling", name: "Best Selling" },
      { value: "title-asc", name: "Name A–Z" },
    ],
  };
}

export function buildShopScope(settings: Record<string, unknown>): Record<string, unknown> {
  return {
    name: "Rarehaul",
    currency: "BDT",
    domain: "rarehaul.store",
    url: "https://rarehaul.store",
    settings,
  };
}

export function buildRoutesScope(): Record<string, string> {
  return {
    root_url: "/",
    cart_url: "/bag",
    cart_add_url: "/bag",
    cart_update_url: "/bag",
    checkout_url: "/checkout",
    search_url: "/search",
    account_url: "/account",
    account_login_url: "/account/signin",
    account_register_url: "/account/register",
    account_logout_url: "/account/logout",
    collections_url: "/collections",
  };
}

export function buildCartScope(lines: Array<{
  title: string;
  quantity: number;
  price: number;
  image?: ScopeImage | null;
  url?: string;
  variant_title?: string;
}>): Record<string, unknown> {
  const total = lines.reduce((s, l) => s + l.price * l.quantity, 0);
  return {
    item_count: lines.reduce((s, l) => s + l.quantity, 0),
    total_price: total,
    items: lines,
  };
}

export function buildCustomerScope(customer: {
  first_name: string;
  last_name: string;
  email: string;
  orders?: Array<Record<string, unknown>>;
} | null): Record<string, unknown> | null {
  if (!customer) return null;
  return {
    first_name: customer.first_name,
    last_name: customer.last_name,
    email: customer.email,
    orders: (customer.orders ?? []).map((o) => ({
      ...o,
      url: `/account/orders/${String(o.name ?? "").replace(/^#/, "")}`,
    })),
  };
}

export function buildGiftCardScope(code: string, balancePaisa: number, expiresAt?: string | null): Record<string, unknown> {
  return {
    code,
    balance: balancePaisa,
    expired: expiresAt ? new Date(expiresAt).getTime() < Date.now() : false,
    expires_on: expiresAt ?? null,
    url: `/gift-cards/${code}`,
  };
}
