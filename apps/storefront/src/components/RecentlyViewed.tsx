"use client";
/** Recently viewed rail (spec §3.5): reads product handles from
 *  localStorage (written by the PDP purchase panel), fetches the
 *  products, renders them as cards. Renders nothing when empty. */
import { useEffect, useState } from "react";
import ProductCard from "./ProductCard";
import { useT } from "./LocaleProvider";
import type { SeedProduct } from "@/lib/catalog";

const RECENT_KEY = "rarehaul-recently-viewed-v1";

export default function RecentlyViewed({ currentHandle }: { currentHandle: string }) {
  const t = useT();
  const [products, setProducts] = useState<SeedProduct[]>([]);

  useEffect(() => {
    let handles: string[] = [];
    try {
      const raw = localStorage.getItem(RECENT_KEY);
      handles = raw ? (JSON.parse(raw) as string[]) : [];
    } catch { /* ignore */ }
    const wanted = handles.filter((h) => h !== currentHandle).slice(0, 4);
    if (wanted.length === 0) return;
    let cancelled = false;
    fetch(`/api/catalog/products?handles=${encodeURIComponent(wanted.join(","))}`)
      .then((r) => (r.ok ? r.json() : []))
      .then((rows: SeedProduct[]) => {
        if (cancelled) return;
        // Keep the recently-viewed order.
        const byHandle = new Map(rows.map((p) => [p.handle, p]));
        setProducts(wanted.map((h) => byHandle.get(h)).filter((p): p is SeedProduct => Boolean(p)));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [currentHandle]);

  if (products.length === 0) return null;
  return (
    <section aria-label={t("product.recently_viewed")} className="mt-16">
      <h2 className="text-2xl font-extrabold uppercase">{t("product.recently_viewed")}</h2>
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4 md:gap-6 mt-6">
        {products.map((p) => <ProductCard key={p.id} product={p} />)}
      </div>
    </section>
  );
}
