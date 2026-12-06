"use client";
/** PLP sort control — navigates so the URL reflects the sort (spec §3.4).
 * baseHref is a plain URL string with a "{sort}" placeholder (a function prop
 * cannot cross the server/client boundary). */
export default function SortSelect({ value, baseHref }: { value: string; baseHref: string }) {
  return (
    <>
      <label htmlFor="plp-sort" className="sr-only">Sort products</label>
      <select
        id="plp-sort"
        value={value}
        onChange={(e) => { window.location.href = baseHref.replace("{sort}", encodeURIComponent(e.target.value)).replace("%7Bsort%7D", encodeURIComponent(e.target.value)); }}
        className="border border-[var(--color-border)] rounded-full px-4 py-2"
      >
        <option value="featured">Featured</option>
        <option value="newest">Newest</option>
        <option value="price-asc">Price: Low to High</option>
        <option value="price-desc">Price: High to Low</option>
        <option value="best-selling">Best selling</option>
        <option value="name">Name A–Z</option>
      </select>
    </>
  );
}
