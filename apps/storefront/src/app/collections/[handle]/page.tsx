import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import ProductCard from "@/components/ProductCard";
import SortSelect from "@/components/SortSelect";
import FilterPanel from "@/components/FilterPanel";
import FilterSheet from "@/components/FilterSheet";
import LoadMoreGrid from "@/components/LoadMoreGrid";
import { collectionTitle, getActiveProducts, getCategories, getCollections, productsInCollection } from "@/lib/catalog-server";
import { applyListing, filterFacets, hasActiveFilters, parseListingParams, setUrl } from "@/lib/listing";
import { getLocale } from "@/lib/theme";
import { baseScope, renderTemplateSections, seedToCollectionInput } from "@/lib/theme-render";
import { t } from "@/lib/i18n";

/**
 * PLP (spec §3.4, theme template `collection.json`): breadcrumb, count,
 * collapsible filter panel (desktop) + full-screen filter sheet (mobile),
 * sort, 2/3/4-column grid with Load more (24/page), URL reflects
 * filters+sort, empty state with Clear filters.
 */
export async function generateMetadata({ params }: { params: Promise<{ handle: string }> }): Promise<Metadata> {
  const { handle } = await params;
  const title = await collectionTitle(handle);
  return {
    title: `${title} — Rarehaul`,
    description: `Shop ${title} at Rarehaul — quality apparel for men, women and kids in Bangladesh.`,
    alternates: { canonical: `/collections/${handle}` },
    openGraph: { title: `${title} — Rarehaul`, type: "website" },
  };
}

export default async function CollectionPage({
  params, searchParams,
}: {
  params: Promise<{ handle: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { handle } = await params;
  const sp = await searchParams;
  const locale = await getLocale();
  const collections = await getCollections();
  const categories = await getCategories();
  const known = [...collections.map((c) => c.handle), ...categories.map((c) => c.slug), "new", "best-sellers", "sale"];
  if (!known.includes(handle)) notFound();

  const { filters, sort } = parseListingParams(sp);
  const base = `/collections/${handle}`;
  const collectionProducts = await productsInCollection(handle);
  const facets = filterFacets(collectionProducts as never);
  const sorted = applyListing(collectionProducts, { filters, sort });
  const title = await collectionTitle(handle);
  const activeCount =
    (filters.sizes?.length ?? 0) + (filters.colours?.length ?? 0) + (filters.genders?.length ?? 0) +
    (filters.brands?.length ?? 0) + (filters.tags?.length ?? 0) + (filters.categories?.length ?? 0) +
    (filters.minPricePaisa !== undefined || filters.maxPricePaisa !== undefined ? 1 : 0) +
    (filters.inStockOnly ? 1 : 0) + (filters.onSaleOnly ? 1 : 0);

  // Phase 3A: try the Liquid theme engine first (live theme); any render
  // failure falls back to the React PLP below.
  const { scope, ctx } = await baseScope(typeof sp.preview_theme === "string" ? sp.preview_theme : null);
  const liquid = await renderTemplateSections("collection", {
    ...scope,
    request: { page: Number(sp.page ?? 1) || 1, path: `/collections/${handle}` },
    collection: seedToCollectionInput(handle, title, sorted),
    collectionsByHandle: { [handle]: seedToCollectionInput(handle, title, sorted) },
  }, ctx);
  if (liquid) {
    return (
      <div className="max-w-[1600px] mx-auto px-4 md:px-6 lg:px-12 py-6">
        {/* eslint-disable-next-line react/no-danger */}
        <div dangerouslySetInnerHTML={{ __html: liquid.html }} />
      </div>
    );
  }

  return (
    <div className="max-w-[1600px] mx-auto px-4 md:px-6 lg:px-12 py-6">
      <nav aria-label="Breadcrumb" className="text-sm text-[var(--color-text-muted)]">
        <Link href="/">Home</Link> / {title}
      </nav>
      <div className="flex items-baseline justify-between mt-2">
        <h1 className="text-3xl font-extrabold uppercase">{title}</h1>
        <p className="text-[var(--color-text-muted)]">
          {t(locale, sorted.length === 1 ? "collection.products_count" : "collection.products_count_plural", { count: sorted.length })}
        </p>
      </div>

      <div className="grid lg:grid-cols-[240px_1fr] gap-8 mt-6">
        <aside aria-label={t(locale, "collection.filters")} className="hidden lg:block">
          <FilterPanel base={base} sp={sp} facets={facets} filters={filters} locale={locale} />
        </aside>

        <div>
          <div className="flex items-center justify-between mb-4 gap-3">
            <FilterSheet activeCount={activeCount}>
              <FilterPanel base={base} sp={sp} facets={facets} filters={filters} locale={locale} />
            </FilterSheet>
            <div className="ml-auto">
              <SortSelect value={sort} baseHref={setUrl(base, sp, { sort: "{sort}" })} />
            </div>
          </div>
          {sorted.length === 0 ? (
            <div className="text-center py-20">
              <p className="text-lg font-semibold">{t(locale, "collection.no_results")}</p>
              <Link href={base} className="btn mt-4">{t(locale, "collection.clear_filters")}</Link>
            </div>
          ) : (
            <LoadMoreGrid total={sorted.length}>
              {sorted.map((p) => <ProductCard key={p.id} product={p} />)}
            </LoadMoreGrid>
          )}
          {hasActiveFilters(filters) && sorted.length > 0 && (
            <p className="text-center mt-6">
              <Link href={base} className="text-sm underline">{t(locale, "collection.clear_filters")}</Link>
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
