/**
 * Live search suggestions (spec §3.8): GET /api/search/suggest?q=...
 * Returns matching products (title/tags/SKU/option values), matching
 * categories, and popular searches derived from real catalogue tags.
 * Requires at least 2 characters; capped at 6 products / 4 categories.
 */
import { NextResponse } from "next/server";
import { searchProductsList } from "@ecommerce/core/storefront";
import { getActiveProducts, getCategories } from "@/lib/catalog-server";

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const q = (searchParams.get("q") ?? "").trim();
  if (q.length < 2) return NextResponse.json({ products: [], categories: [], popular: [] });

  const [matches, categories, active] = await Promise.all([
    getActiveProducts().then((all) => searchProductsList(q, all as never)),
    getCategories(),
    getActiveProducts(),
  ]);

  const needle = q.toLowerCase();
  const products = matches.slice(0, 6).map((p) => {
    const full = active.find((a) => a.handle === p.handle);
    return {
      handle: p.handle,
      title: p.title,
      pricePaisa: Math.min(...p.variants.map((v) => v.pricePaisa)),
      image: full?.images[0]?.url ?? null,
      alt: full?.images[0]?.altText ?? p.title,
    };
  });
  const cats = categories
    .filter((c) => c.name.toLowerCase().includes(needle))
    .slice(0, 4)
    .map((c) => ({ slug: c.slug, name: c.name }));

  // Popular searches: the most-used tags across active products.
  const tagCount = new Map<string, number>();
  for (const p of active) for (const tag of p.tags) tagCount.set(tag, (tagCount.get(tag) ?? 0) + 1);
  const popular = [...tagCount.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 5)
    .map(([tag]) => tag);

  return NextResponse.json({ products, categories: cats, popular });
}
