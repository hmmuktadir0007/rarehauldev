"use client";
import { useEffect, useState } from "react";
import ProductCard from "@/components/ProductCard";
import { t, type Locale } from "@/lib/i18n";
import type { SeedProduct } from "@/lib/catalog";

/**
 * Wishlist (Phase 3). The wishlist store itself — localStorage key
 * "rarehaul-wishlist-v1", an array of product handles — lives in the
 * storefront components (parent-owned); this page only reads that key
 * and renders the saved products.
 */
const WISHLIST_KEY = "rarehaul-wishlist-v1";

export default function WishlistClient({ locale }: { locale: Locale }) {
  const [handles, setHandles] = useState<string[] | null>(null);
  const [products, setProducts] = useState<SeedProduct[]>([]);

  useEffect(() => {
    let raw: unknown = [];
    try {
      raw = JSON.parse(localStorage.getItem(WISHLIST_KEY) ?? "[]");
    } catch {
      raw = [];
    }
    const list = Array.isArray(raw)
      ? raw.filter((h): h is string => typeof h === "string" && h !== "")
      : [];
    setHandles(list);
    if (list.length === 0) return;
    let cancelled = false;
    fetch(`/api/catalog/products?handles=${encodeURIComponent(list.join(","))}`)
      .then((r) => (r.ok ? r.json() : []))
      .then((data) => {
        if (!cancelled) setProducts(Array.isArray(data) ? data : []);
      })
      .catch(() => {
        if (!cancelled) setProducts([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Wait for the localStorage read so the empty state never flashes first.
  if (handles === null) return null;
  if (handles.length === 0) {
    return <p className="mt-4 text-lg">{t(locale, "account.wishlist_empty")}</p>;
  }
  if (products.length === 0) {
    return <p className="mt-4 text-[var(--color-text-muted)]">…</p>;
  }
  return (
    <div className="mt-6 grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-x-4 gap-y-8">
      {products.map((product) => (
        <ProductCard key={product.handle} product={product} />
      ))}
    </div>
  );
}
