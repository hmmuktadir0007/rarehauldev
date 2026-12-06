import Link from "next/link";
import { collectionProducts, listCollections, listProducts } from "@ecommerce/db/catalogue";
import CollectionManager from "./CollectionManager";

/** Collections (spec §5.1) — Phase 2: manual + automated, create/edit with
 *  rule builder and matched-product preview. */
export default async function AdminCollectionsPage() {
  const collections = await listCollections().catch(() => []);
  const { items: products } = await listProducts({ pageSize: 100 }).catch(() => ({ items: [], total: 0, page: 1, pageSize: 100, pages: 1 }));

  const counts = new Map<string, number>();
  for (const c of collections) {
    try {
      counts.set(c.id, (await collectionProducts(c.id)).length);
    } catch {
      counts.set(c.id, 0);
    }
  }

  return (
    <div>
      <div className="flex items-center justify-between gap-4">
        <h1 className="text-2xl font-extrabold">Collections</h1>
        <Link href="/collections/new" className="btn btn--secondary !py-2">View storefront</Link>
      </div>
      <p className="text-[var(--color-text-muted)] mt-1">Manual collections are hand-picked. Automated collections match products by rules — e.g. tag equals “sale” AND price less than ৳2,000.</p>
      <CollectionManager
        collections={collections.map((c) => ({
          id: c.id,
          title: c.title,
          handle: c.handle,
          kind: c.kind as "manual" | "automated",
          rules: (c.rules ?? null) as never,
          productIds: c.productIds,
          productCount: counts.get(c.id) ?? 0,
        }))}
        products={products.map((p) => ({
          id: p.id,
          title: p.title,
          handle: p.handle,
          tags: p.tags,
          minPricePaisa: p.variants.length ? Math.min(...p.variants.map((v) => v.pricePaisa)) : 0,
          hasCompareAt: p.variants.some((v) => v.compareAtPaisa != null && v.compareAtPaisa > v.pricePaisa),
          category: p.category?.slug ?? null,
          brand: p.brand,
          productType: p.productType,
          gender: p.gender,
          status: p.status,
        }))}
      />
    </div>
  );
}
