"use client";
/**
 * Search overlay (spec §3.8): full-width overlay with live suggestions
 * after 2 characters, debounced 250 ms. Products, categories and popular
 * searches; Enter goes to the results page; Esc closes.
 */
import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { formatBDT } from "@ecommerce/core/money";
import { useT } from "./LocaleProvider";

interface Suggestion {
  handle: string;
  title: string;
  pricePaisa: number;
  image: string | null;
  alt: string;
}

export default function SearchOverlay({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useT();
  const router = useRouter();
  const [q, setQ] = useState("");
  const [products, setProducts] = useState<Suggestion[]>([]);
  const [categories, setCategories] = useState<Array<{ slug: string; name: string }>>([]);
  const [popular, setPopular] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      inputRef.current?.focus();
      document.body.style.overflow = "hidden";
    } else {
      document.body.style.overflow = "";
    }
    return () => {
      document.body.style.overflow = "";
    };
  }, [open ]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    if (open) document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  useEffect(() => {
    if (q.trim().length < 2) {
      setProducts([]);
      setCategories([]);
      setPopular([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    const timer = setTimeout(() => {
      fetch(`/api/search/suggest?q=${encodeURIComponent(q.trim())}`)
        .then((r) => (r.ok ? r.json() : { products: [], categories: [], popular: [] }))
        .then((d) => {
          setProducts(d.products ?? []);
          setCategories(d.categories ?? []);
          setPopular(d.popular ?? []);
        })
        .catch(() => undefined)
        .finally(() => setLoading(false));
    }, 250);
    return () => clearTimeout(timer);
  }, [q]);

  if (!open) return null;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (q.trim().length < 2) return;
    onClose();
    router.push(`/search?q=${encodeURIComponent(q.trim())}`);
  };

  return (
    <div className="fixed inset-0 z-50" role="dialog" aria-modal="true" aria-label={t("search.title")}>
      <div className="absolute inset-0 bg-black/40" onClick={onClose} />
      <div className="absolute inset-x-0 top-0 bg-[var(--color-background)] shadow-lg">
        <div className="max-w-[1600px] mx-auto px-4 md:px-6 lg:px-12 py-6">
          <form role="search" onSubmit={submit} className="flex items-center gap-3">
            <label htmlFor="overlay-search" className="sr-only">{t("search.title")}</label>
            <input
              ref={inputRef}
              id="overlay-search"
              type="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder={t("search.placeholder")}
              autoComplete="off"
              className="flex-1 min-w-0 border-b-2 border-[var(--color-primary)] text-xl md:text-2xl py-2 outline-none bg-transparent"
            />
            <button type="submit" className="btn !py-2 !px-5">{t("general.search")}</button>
            <button type="button" onClick={onClose} aria-label={t("general.close")} className="text-2xl leading-none px-2">×</button>
          </form>

          <div className="py-6 min-h-24" aria-live="polite">
            {loading && <p className="text-[var(--color-text-muted)]">{t("general.loading")}</p>}
            {!loading && q.trim().length >= 2 && products.length === 0 && categories.length === 0 && (
              <p className="text-[var(--color-text-muted)]">{t("search.no_results", { query: q.trim() })}</p>
            )}
            {!loading && q.trim().length < 2 && popular.length === 0 && (
              <p className="text-[var(--color-text-muted)]">{t("search.min_chars")}</p>
            )}
            {products.length > 0 && (
              <div>
                <p className="font-bold uppercase text-sm">{t("search.products")}</p>
                <ul className="mt-3 divide-y divide-[var(--color-border)]">
                  {products.map((p) => (
                    <li key={p.handle}>
                      <Link href={`/products/${p.handle}`} onClick={onClose} className="flex items-center gap-3 py-2">
                        {p.image && <Image src={p.image} alt={p.alt} width={64} height={64} className="w-12 h-12 object-cover bg-[var(--color-surface)]" />}
                        <span className="flex-1 font-semibold">{p.title}</span>
                        <span className="text-sm">{formatBDT(p.pricePaisa)}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {categories.length > 0 && (
              <div className="mt-4">
                <p className="font-bold uppercase text-sm">{t("search.categories")}</p>
                <div className="flex flex-wrap gap-2 mt-2">
                  {categories.map((c) => (
                    <Link key={c.slug} href={`/collections/${c.slug}`} onClick={onClose} className="px-4 py-2 rounded-full border border-[var(--color-border)] text-sm font-semibold">{c.name}</Link>
                  ))}
                </div>
              </div>
            )}
            {popular.length > 0 && q.trim().length < 2 && (
              <div className="mt-4">
                <p className="font-bold uppercase text-sm">{t("search.popular")}</p>
                <div className="flex flex-wrap gap-2 mt-2">
                  {popular.map((tag) => (
                    <Link key={tag} href={`/search?q=${encodeURIComponent(tag)}`} onClick={onClose} className="px-4 py-2 rounded-full border border-[var(--color-border)] text-sm font-semibold">{tag}</Link>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
