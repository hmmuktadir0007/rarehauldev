import Link from "next/link";
import type { Metadata } from "next";
import ProductCard from "@/components/ProductCard";
import SortSelect from "@/components/SortSelect";
import FilterPanel from "@/components/FilterPanel";
import FilterSheet from "@/components/FilterSheet";
import LoadMoreGrid from "@/components/LoadMoreGrid";
import { searchProducts } from "@/lib/catalog-server";
import { applyListing, filterFacets, hasActiveFilters, parseListingParams, setUrl } from "@/lib/listing";
import { getLocale } from "@/lib/theme";
import { t } from "@/lib/i18n";

/** Search results (spec §3.8): same filter/sort system as the PLP.
 *  Matches title, tags, SKU and variant option values. */
export async function generateMetadata({ searchParams }: { searchParams: Promise<{ q?: string }> }): Promise<Metadata> {
  const { q = "" } = await searchParams;
  return {
    title: q ? `Search: ${q} — Rarehaul` : "Search — Rarehaul",
    description: q ? `Search results for “${q}” at Rarehaul.` : "Search Rarehaul products by title, tag, SKU or size.",
    robots: { index: false, follow: true },
  };
}

export default async function SearchPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q : "";
  const locale = await getLocale();
  const { filters, sort } = parseListingParams(sp);
  const base = "/search";
  const matched = q.trim().length >= 2 ? await searchProducts(q) : [];
  const facets = filterFacets(matched as never);
  const sorted = applyListing(matched, { filters, sort });
  const activeCount =
    (filters.sizes?.length ?? 0) + (filters.colours?.length ?? 0) + (filters.genders?.length ?? 0) +
    (filters.brands?.length ?? 0) + (filters.tags?.length ?? 0) + (filters.categories?.length ?? 0) +
    (filters.minPricePaisa !== undefined || filters.maxPricePaisa !== undefined ? 1 : 0) +
    (filters.inStockOnly ? 1 : 0) + (filters.onSaleOnly ? 1 : 0);

  return (
    <div className="max-w-[1600px] mx-auto px-4 md:px-6 lg:px-12 py-6">
      <h1 className="text-3xl font-extrabold uppercase">{t(locale, "search.title")}</h1>
      <form action="/search" role="search" className="mt-4 flex gap-2 max-w-xl">
        <label htmlFor="search-q" className="sr-only">{t(locale, "search.title")}</label>
        <input
          id="search-q" name="q" type="search" defaultValue={q} placeholder={t(locale, "search.placeholder")}
          className="border border-[var(--color-border)] rounded-full px-4 py-3 flex-1 min-w-0"
        />
        <button type="submit" className="btn">{t(locale, "general.search")}</button>
      </form>

      {q.trim().length < 2 ? (
        <p className="mt-6 text-[var(--color-text-muted)]">{t(locale, "search.min_chars")}</p>
      ) : matched.length === 0 ? (
        <div className="text-center py-20">
          <p className="text-lg font-semibold">{t(locale, "search.no_results", { query: q })}</p>
          <p className="text-[var(--color-text-muted)] mt-2">{t(locale, "search.no_results_hint")}</p>
          <Link href="/collections/new" className="btn mt-4">{t(locale, "cart.bag_empty_cta")}</Link>
        </div>
      ) : (
        <>
          <p className="mt-6 text-[var(--color-text-muted)]">
            {t(locale, sorted.length === 1 ? "search.results_for" : "search.results_for_plural", { count: sorted.length, query: q })}
          </p>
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
                  <Link href={`/search?q=${encodeURIComponent(q)}`} className="btn mt-4">{t(locale, "collection.clear_filters")}</Link>
                </div>
              ) : (
                <LoadMoreGrid total={sorted.length}>
                  {sorted.map((p) => <ProductCard key={p.id} product={p} />)}
                </LoadMoreGrid>
              )}
              {hasActiveFilters(filters) && sorted.length > 0 && (
                <p className="text-center mt-6">
                  <Link href={`/search?q=${encodeURIComponent(q)}`} className="text-sm underline">{t(locale, "collection.clear_filters")}</Link>
                </p>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
