import type { MetadataRoute } from "next";
import { getActiveProducts, getCategories, getCollections } from "@/lib/catalog-server";
import { CONTENT_PAGES } from "@/lib/content";

/** The sitemap must reflect the live catalogue (products are created in
 *  admin after the build), so it is rendered per request, not at build. */
export const dynamic = "force-dynamic";

/** Generated sitemap.xml (spec §3.10): home, collections, categories,
 *  content pages and every active product, from the live catalogue. */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const base = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";
  const [products, categories, collections] = await Promise.all([
    getActiveProducts(),
    getCategories(),
    getCollections(),
  ]);
  const now = new Date();
  return [
    { url: `${base}/`, lastModified: now, changeFrequency: "daily", priority: 1 },
    ...collections.map((c) => ({
      url: `${base}/collections/${c.handle}`,
      lastModified: now,
      changeFrequency: "weekly" as const,
      priority: 0.8,
    })),
    ...categories.map((c) => ({
      url: `${base}/collections/${c.slug}`,
      lastModified: now,
      changeFrequency: "weekly" as const,
      priority: 0.8,
    })),
    ...products.map((p) => ({
      url: `${base}/products/${p.handle}`,
      lastModified: p.publishedAt ? new Date(p.publishedAt) : now,
      changeFrequency: "weekly" as const,
      priority: 0.7,
    })),
    ...CONTENT_PAGES.map((p) => ({
      url: `${base}/pages/${p.slug}`,
      lastModified: now,
      changeFrequency: "monthly" as const,
      priority: 0.4,
    })),
  ];
}
