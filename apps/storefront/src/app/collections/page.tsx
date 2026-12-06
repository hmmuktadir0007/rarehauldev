import Link from "next/link";
import Image from "next/image";
import type { Metadata } from "next";
import { getActiveProducts, getCategories, getCollections, productsInCollection } from "@/lib/catalog-server";
import { getLocale } from "@/lib/theme";
import { t } from "@/lib/i18n";

/** All collections page (theme template `list-collections.json`). */
export const metadata: Metadata = {
  title: "All Collections — Rarehaul",
  description: "Browse every Rarehaul collection and category.",
  alternates: { canonical: "/collections" },
};

export default async function CollectionsPage() {
  const locale = await getLocale();
  const [collections, categories, active] = await Promise.all([
    getCollections(),
    getCategories(),
    getActiveProducts(),
  ]);

  const tiles = [];
  for (const c of collections) {
    const items = await productsInCollection(c.handle);
    const first = items[0];
    tiles.push({ href: `/collections/${c.handle}`, title: c.title, count: items.length, image: first?.images[0] });
  }
  for (const cat of categories) {
    const first = active.find((p) => p.category === cat.slug);
    tiles.push({ href: `/collections/${cat.slug}`, title: cat.name, count: active.filter((p) => p.category === cat.slug).length, image: first?.images[0] });
  }

  return (
    <div className="max-w-[1600px] mx-auto px-4 md:px-6 lg:px-12 py-6">
      <nav aria-label="Breadcrumb" className="text-sm text-[var(--color-text-muted)]">
        <Link href="/">Home</Link> / {t(locale, "general.all_products")}
      </nav>
      <h1 className="text-3xl font-extrabold uppercase mt-2">{t(locale, "general.all_products")}</h1>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 mt-6">
        {tiles.map((tile) => (
          <Link key={tile.href} href={tile.href} className="group relative bg-[var(--color-surface)] aspect-[4/3] overflow-hidden">
            {tile.image && (
              <Image src={tile.image.url} alt={tile.title} width={800} height={600} loading="lazy" className="absolute inset-0 w-full h-full object-cover" />
            )}
            <span className="absolute bottom-4 left-4 bg-white px-4 py-2 font-bold uppercase">
              {tile.title} <span className="text-[var(--color-text-muted)] font-normal normal-case">({tile.count})</span>
            </span>
          </Link>
        ))}
      </div>
    </div>
  );
}
