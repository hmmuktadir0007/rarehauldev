import Link from "next/link";
import type { ProductFacets } from "@ecommerce/core/storefront";
import type { ListingFilters } from "@/lib/listing";
import { hasActiveFilters, setUrl, toggleUrl } from "@/lib/listing";
import PriceFilter from "./PriceFilter";
import { t, type Locale } from "@/lib/i18n";

/**
 * PLP filter panel (spec §3.4, server-rendered): collapsible groups,
 * counts, only values that exist in the collection. Every toggle is a
 * link, so filters work with JavaScript off and stay shareable.
 */
export default function FilterPanel({
  base,
  sp,
  facets,
  filters,
  locale,
}: {
  base: string;
  sp: Record<string, string | string[] | undefined>;
  facets: ProductFacets;
  filters: ListingFilters;
  locale: Locale;
}) {
  const activeCount =
    (filters.sizes?.length ?? 0) +
    (filters.colours?.length ?? 0) +
    (filters.genders?.length ?? 0) +
    (filters.brands?.length ?? 0) +
    (filters.tags?.length ?? 0) +
    (filters.categories?.length ?? 0) +
    (filters.minPricePaisa !== undefined || filters.maxPricePaisa !== undefined ? 1 : 0) +
    (filters.inStockOnly ? 1 : 0) +
    (filters.onSaleOnly ? 1 : 0);

  const group = (
    key: string,
    title: string,
    values: Array<{ value: string; count: number }>,
    param: string,
    selected: string[] | undefined,
    pill = false,
  ) => {
    if (values.length === 0) return null;
    return (
      <details open className="border-b border-[var(--color-border)] pb-4">
        <summary className="font-bold uppercase text-sm cursor-pointer py-1">{title}</summary>
        <div className={`flex flex-wrap gap-2 mt-3 ${pill ? "" : ""}`}>
          {values.map((v) => {
            const isActive = selected?.includes(v.value) ?? false;
            return (
              <Link
                key={v.value}
                href={toggleUrl(base, sp, param, v.value)}
                aria-current={isActive ? true : undefined}
                className={
                  pill
                    ? `size-pill !min-w-0 !px-3 !py-1.5 text-sm ${isActive ? "!bg-[var(--color-primary)] !text-white" : ""}`
                    : `px-3 py-1.5 rounded-full border text-sm ${isActive ? "bg-[var(--color-primary)] text-white border-[var(--color-primary)]" : "border-[var(--color-border)]"}`
                }
              >
                {v.value} <span className="text-xs opacity-70">({v.count})</span>
              </Link>
            );
          })}
        </div>
      </details>
    );
  };

  return (
    <div className="space-y-5">
      {group("size", t(locale, "collection.size"), facets.sizes, "size", filters.sizes, true)}
      {group("colour", t(locale, "collection.colour"), facets.colours, "colour", filters.colours)}
      <details open className="border-b border-[var(--color-border)] pb-4">
        <summary className="font-bold uppercase text-sm cursor-pointer py-1">{t(locale, "collection.price")}</summary>
        <PriceFilter
          base={base}
          min={filters.minPricePaisa !== undefined ? filters.minPricePaisa / 100 : undefined}
          max={filters.maxPricePaisa !== undefined ? filters.maxPricePaisa / 100 : undefined}
        />
      </details>
      {group("gender", t(locale, "collection.gender"), facets.genders, "gender", filters.genders)}
      {group("brand", t(locale, "collection.brand"), facets.brands, "brand", filters.brands)}
      {group("tags", t(locale, "collection.tags"), facets.tags, "tag", filters.tags)}
      <details open className="border-b border-[var(--color-border)] pb-4">
        <summary className="font-bold uppercase text-sm cursor-pointer py-1">{t(locale, "collection.availability")}</summary>
        <div className="space-y-2 text-sm mt-3">
          <Link href={setUrl(base, sp, { in_stock: filters.inStockOnly ? undefined : "1" })} aria-current={filters.inStockOnly ? true : undefined} className="flex items-center gap-2">
            <span aria-hidden="true" className={`inline-flex w-4 h-4 items-center justify-center border ${filters.inStockOnly ? "bg-[var(--color-primary)] text-white border-[var(--color-primary)]" : "border-[var(--color-text-muted)]"}`}>{filters.inStockOnly ? "✓" : ""}</span>
            {t(locale, "collection.in_stock_only")}
          </Link>
          <Link href={setUrl(base, sp, { sale: filters.onSaleOnly ? undefined : "1" })} aria-current={filters.onSaleOnly ? true : undefined} className="flex items-center gap-2">
            <span aria-hidden="true" className={`inline-flex w-4 h-4 items-center justify-center border ${filters.onSaleOnly ? "bg-[var(--color-primary)] text-white border-[var(--color-primary)]" : "border-[var(--color-text-muted)]"}`}>{filters.onSaleOnly ? "✓" : ""}</span>
            {t(locale, "collection.on_sale")}
          </Link>
        </div>
      </details>
      {hasActiveFilters(filters) && (
        <Link href={base} className="text-sm underline">
          {t(locale, "collection.clear_filters")} ({activeCount})
        </Link>
      )}
    </div>
  );
}
