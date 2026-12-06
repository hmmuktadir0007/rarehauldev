"use client";
/**
 * Bag (cart) state — Phase 1: client-side, persisted to localStorage.
 * Line items are keyed by variant id. Stock is re-checked against the
 * catalogue on every render. Phase 2: products are fetched from
 * /api/catalog/products (DB-backed) when a bag line's handle is not in
 * the seed data, so admin-created products work in the bag too.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { products as seedProducts, type SeedProduct } from "@/lib/catalog";

export interface BagLine {
  variantId: string;
  productHandle: string;
  quantity: number;
}

interface BagContextValue {
  lines: BagLine[];
  count: number;
  subtotalPaisa: number;
  isOpen: boolean;
  openBag: () => void;
  closeBag: () => void;
  addLine: (variantId: string, productHandle: string, quantity?: number) => { ok: boolean; message?: string };
  removeLine: (variantId: string) => void;
  setQuantity: (variantId: string, quantity: number) => void;
  /** Swap a line to a different variant of the same product (size/colour edit). */
  changeVariant: (oldVariantId: string, newVariantId: string) => { ok: boolean; message?: string };
  /** Seed products plus any DB products fetched for the current bag lines. */
  catalogProducts: SeedProduct[];
}

const BagContext = createContext<BagContextValue | null>(null);
const STORAGE_KEY = "rarehaul-bag-v1";

export function BagProvider({ children }: { children: ReactNode }) {
  const [lines, setLines] = useState<BagLine[]>([]);
  const [isOpen, setIsOpen] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [fetched, setFetched] = useState<SeedProduct[]>([]);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) setLines(JSON.parse(raw) as BagLine[]);
    } catch { /* corrupted bag: start empty */ }
    setLoaded(true);
  }, []);

  useEffect(() => {
    if (loaded) localStorage.setItem(STORAGE_KEY, JSON.stringify(lines));
  }, [lines, loaded]);

  // Fetch DB products for bag lines whose handle is not in the seed data.
  const missingHandles = useMemo(() => {
    const known = new Set([...seedProducts.map((p) => p.handle), ...fetched.map((p) => p.handle)]);
    return [...new Set(lines.map((l) => l.productHandle))].filter((h) => !known.has(h));
  }, [lines, fetched]);
  useEffect(() => {
    if (missingHandles.length === 0) return;
    let cancelled = false;
    fetch(`/api/catalog/products?handles=${encodeURIComponent(missingHandles.join(","))}`)
      .then((r) => (r.ok ? r.json() : []))
      .then((rows: SeedProduct[]) => {
        if (!cancelled) setFetched((prev) => [...prev, ...rows.filter((p) => !prev.some((q) => q.handle === p.handle))]);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [missingHandles]);

  const catalogProducts = useMemo(() => [...seedProducts, ...fetched], [fetched]);

  const addLine = useCallback((variantId: string, productHandle: string, quantity = 1) => {
    const product = catalogProducts.find((p) => p.handle === productHandle);
    const variant = product?.variants.find((v) => v.id === variantId);
    if (!variant || !product) return { ok: false, message: "This item is no longer available." };
    if (variant.stock <= 0) return { ok: false, message: "This item is sold out." };
    let result: { ok: boolean; message?: string } = { ok: true };
    setLines((prev) => {
      const existing = prev.find((l) => l.variantId === variantId);
      const nextQty = (existing?.quantity ?? 0) + quantity;
      if (nextQty > variant.stock) {
        result = { ok: false, message: `Only ${variant.stock} left` };
        return prev;
      }
      if (nextQty > 10) {
        result = { ok: false, message: "Maximum 10 of this item per order" };
        return prev;
      }
      return existing
        ? prev.map((l) => (l.variantId === variantId ? { ...l, quantity: nextQty } : l))
        : [...prev, { variantId, productHandle, quantity }];
    });
    return result;
  }, [catalogProducts]);

  const removeLine = useCallback((variantId: string) => {
    setLines((prev) => prev.filter((l) => l.variantId !== variantId));
  }, []);

  const setQuantity = useCallback((variantId: string, quantity: number) => {
    setLines((prev) => {
      if (quantity <= 0) return prev.filter((l) => l.variantId !== variantId);
      const line = prev.find((l) => l.variantId === variantId);
      const product = line ? catalogProducts.find((p) => p.handle === line.productHandle) : undefined;
      const variant = product?.variants.find((v) => v.id === variantId);
      const capped = variant ? Math.min(quantity, Math.max(1, variant.stock), 10) : quantity;
      return prev.map((l) => (l.variantId === variantId ? { ...l, quantity: capped } : l));
    });
  }, [catalogProducts]);

  const changeVariant = useCallback((oldVariantId: string, newVariantId: string) => {
    let result: { ok: boolean; message?: string } = { ok: true };
    setLines((prev) => {
      const line = prev.find((l) => l.variantId === oldVariantId);
      if (!line) return prev;
      const product = catalogProducts.find((p) => p.handle === line.productHandle);
      const variant = product?.variants.find((v) => v.id === newVariantId);
      if (!variant || variant.stock <= 0) {
        result = { ok: false, message: "That size or colour is sold out." };
        return prev;
      }
      const existing = prev.find((l) => l.variantId === newVariantId);
      const mergedQty = (existing?.quantity ?? 0) + line.quantity;
      if (mergedQty > variant.stock) {
        result = { ok: false, message: `Only ${variant.stock} left in that size.` };
        return prev;
      }
      const withoutOld = prev.filter((l) => l.variantId !== oldVariantId);
      if (existing) {
        return withoutOld.map((l) => (l.variantId === newVariantId ? { ...l, quantity: mergedQty } : l));
      }
      return withoutOld.concat({ variantId: newVariantId, productHandle: line.productHandle, quantity: line.quantity });
    });
    return result;
  }, [catalogProducts]);

  const { count, subtotalPaisa } = useMemo(() => {
    let count = 0;
    let subtotalPaisa = 0;
    for (const line of lines) {
      const product = catalogProducts.find((p) => p.handle === line.productHandle);
      const variant = product?.variants.find((v) => v.id === line.variantId);
      if (!variant) continue;
      count += line.quantity;
      subtotalPaisa += variant.pricePaisa * line.quantity;
    }
    return { count, subtotalPaisa };
  }, [lines, catalogProducts]);

  const value: BagContextValue = {
    lines, count, subtotalPaisa, isOpen, catalogProducts,
    openBag: () => setIsOpen(true),
    closeBag: () => setIsOpen(false),
    addLine, removeLine, setQuantity, changeVariant,
  };
  return <BagContext.Provider value={value}>{children}</BagContext.Provider>;
}

export function useBag(): BagContextValue {
  const ctx = useContext(BagContext);
  if (!ctx) throw new Error("useBag must be used inside <BagProvider>");
  return ctx;
}
