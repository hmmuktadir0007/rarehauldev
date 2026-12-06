"use client";
/**
 * Site header (spec §3.2): announcement bar (settings, dismissible once
 * per session), thin top bar (country/currency, help, store locator,
 * language toggle, sign-in), main header (logo, primary nav, search,
 * wishlist, bag with count), mega menu on hover (desktop) fed by the
 * collections/categories system, full-screen drawer (mobile). The header
 * is sticky and shrinks on scroll.
 */
import Image from "next/image";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useBag } from "./BagProvider";
import { useWishlist } from "@/lib/wishlist";
import { setLocaleCookie, useLocale, useT } from "./LocaleProvider";
import SearchOverlay from "./SearchOverlay";

export interface NavFeatured {
  handle: string;
  title: string;
  image: string | null;
  alt: string;
}

export interface NavCategory {
  slug: string;
  name: string;
  children: Array<{ slug: string; name: string }>;
  featured: NavFeatured[];
}

const ANNOUNCE_KEY = "rarehaul-announcement-dismissed";

export default function SiteHeader({
  announcement,
  announcementDismissible,
  categories,
  signedIn,
}: {
  announcement: string;
  announcementDismissible: boolean;
  categories: NavCategory[];
  signedIn: boolean;
}) {
  const t = useT();
  const locale = useLocale();
  const { count, openBag } = useBag();
  const { handles: wishlistHandles } = useWishlist();
  const [announcementVisible, setAnnouncementVisible] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const [shrunk, setShrunk] = useState(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    try {
      setAnnouncementVisible(!sessionStorage.getItem(ANNOUNCE_KEY));
    } catch {
      setAnnouncementVisible(true);
    }
  }, []);

  useEffect(() => {
    const onScroll = () => setShrunk(window.scrollY > 48);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpenMenu(null);
        setMobileNavOpen(false);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const dismissAnnouncement = () => {
    try {
      sessionStorage.setItem(ANNOUNCE_KEY, "1");
    } catch { /* ignore */ }
    setAnnouncementVisible(false);
  };

  const scheduleClose = () => {
    closeTimer.current = setTimeout(() => setOpenMenu(null), 150);
  };
  const cancelClose = () => {
    if (closeTimer.current) clearTimeout(closeTimer.current);
  };

  const openCategory = openMenu ? categories.find((c) => c.slug === openMenu) : undefined;

  return (
    <>
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:z-[60] focus:bg-white focus:px-4 focus:py-2 focus:font-bold">
        {t("header.skip_to_content")}
      </a>
      {announcementVisible && announcement && (
        <div className="bg-[var(--color-primary)] text-white text-center text-sm py-2 px-10 relative" role="note">
          {announcement}
          {announcementDismissible && (
            <button
              type="button"
              aria-label={t("header.announcement_dismiss")}
              onClick={dismissAnnouncement}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-lg leading-none px-2"
            >
              ×
            </button>
          )}
        </div>
      )}
      {/* Thin top bar */}
      <div className="border-b border-[var(--color-border)] text-xs md:text-sm">
        <div className="max-w-[1600px] mx-auto px-4 md:px-6 lg:px-12 h-9 flex items-center gap-4">
          <label className="sr-only" htmlFor="country-select">{t("general.country")}</label>
          <select id="country-select" className="bg-transparent outline-none" aria-label={t("general.country")} defaultValue="BD">
            <option value="BD">Bangladesh</option>
          </select>
          <label className="sr-only" htmlFor="currency-select">{t("general.currency")}</label>
          <select id="currency-select" className="bg-transparent outline-none" aria-label={t("general.currency")} defaultValue="BDT">
            <option value="BDT">BDT ৳</option>
          </select>
          <span className="ml-auto flex items-center gap-4">
            <Link href="/pages/help" className="hidden sm:inline hover:underline">Help</Link>
            <Link href="/pages/store-locator" className="hidden sm:inline hover:underline">Store locator</Link>
            <span className="flex items-center gap-1" role="group" aria-label={t("general.language")}>
              <button type="button" onClick={() => locale !== "en" && setLocaleCookie("en")} aria-pressed={locale === "en"} className={locale === "en" ? "font-bold underline" : "hover:underline"}>EN</button>
              <span aria-hidden="true">|</span>
              <button type="button" onClick={() => locale !== "bn" && setLocaleCookie("bn")} aria-pressed={locale === "bn"} className={locale === "bn" ? "font-bold underline" : "hover:underline"}>বাংলা</button>
            </span>
            <Link href={signedIn ? "/account" : "/account/signin"} className="font-semibold hover:underline">
              {signedIn ? t("general.my_account") : t("general.sign_in")}
            </Link>
          </span>
        </div>
      </div>

      <header className="sticky top-0 z-40 bg-[var(--color-background)] border-b border-[var(--color-border)]">
        <div className={`max-w-[1600px] mx-auto px-4 md:px-6 lg:px-12 flex items-center gap-6 transition-all duration-200 ${shrunk ? "h-12" : "h-16"}`}>
          <button
            type="button"
            className="lg:hidden text-2xl leading-none px-1"
            aria-label={mobileNavOpen ? t("general.close") : t("general.menu")}
            aria-expanded={mobileNavOpen}
            onClick={() => setMobileNavOpen((v) => !v)}
          >
            ☰
          </button>
          <Link href="/" className="text-2xl font-extrabold tracking-tight uppercase" aria-label="Rarehaul home">
            Rarehaul
          </Link>
          <nav className="hidden lg:flex items-center gap-8 mx-auto font-semibold" aria-label="Primary">
            <Link href="/collections/new" className="hover:underline">{t("header.new")}</Link>
            {categories.map((c) => (
              <span
                key={c.slug}
                onMouseEnter={() => { cancelClose(); setOpenMenu(c.slug); }}
                onMouseLeave={scheduleClose}
              >
                <Link
                  href={`/collections/${c.slug}`}
                  aria-expanded={openMenu === c.slug}
                  onFocus={() => { cancelClose(); setOpenMenu(c.slug); }}
                  onBlur={scheduleClose}
                  className="hover:underline py-4 inline-block"
                >
                  {c.name}
                </Link>
              </span>
            ))}
            <Link href="/collections/sale" className="text-[var(--color-sale)] hover:underline">{t("header.sale")}</Link>
          </nav>
          <div className="flex items-center gap-4 ml-auto">
            <button type="button" onClick={() => setSearchOpen(true)} aria-label={t("general.search")} className="text-xl px-1">⌕</button>
            <Link href="/account/wishlist" aria-label={`${t("general.wishlist")}, ${wishlistHandles.length}`} className="relative text-xl px-1">
              <span aria-hidden="true">♡</span>
              {wishlistHandles.length > 0 && (
                <span className="absolute -top-1 -right-2 bg-[var(--color-primary)] text-white text-[11px] font-bold rounded-full min-w-5 h-5 px-1 flex items-center justify-center">
                  {wishlistHandles.length}
                </span>
              )}
            </Link>
            <button
              type="button"
              onClick={openBag}
              aria-label={`${t("general.bag")}, ${count} item${count === 1 ? "" : "s"}`}
              className="relative text-xl px-1"
            >
              <span aria-hidden="true">🛍</span>
              {count > 0 && (
                <span className="absolute -top-1 -right-2 bg-[var(--color-primary)] text-white text-[11px] font-bold rounded-full min-w-5 h-5 px-1 flex items-center justify-center">
                  {count}
                </span>
              )}
            </button>
            <span className="sr-only" aria-live="polite">
              {count === 0 ? t("cart.empty") : `${t("general.bag")}: ${count}`}
            </span>
          </div>
        </div>

        {/* Mega menu (desktop) */}
        {openCategory && (
          <div
            className="hidden lg:block absolute inset-x-0 top-full bg-[var(--color-background)] border-b border-[var(--color-border)] shadow-lg"
            onMouseEnter={cancelClose}
            onMouseLeave={scheduleClose}
          >
            <div className="max-w-[1600px] mx-auto px-4 md:px-6 lg:px-12 py-8 grid grid-cols-[220px_1fr] gap-10">
              <div>
                <p className="font-bold uppercase text-sm">{openCategory.name}</p>
                <ul className="mt-3 space-y-2">
                  <li><Link href={`/collections/${openCategory.slug}`} className="hover:underline font-semibold">{t("header.view_all")}</Link></li>
                  {openCategory.children.map((sub) => (
                    <li key={sub.slug}>
                      <Link href={`/collections/${sub.slug}`} className="hover:underline">{sub.name}</Link>
                    </li>
                  ))}
                </ul>
              </div>
              <div className="grid grid-cols-2 gap-4">
                {openCategory.featured.map((f) => (
                  <Link key={f.handle} href={`/products/${f.handle}`} className="group relative bg-[var(--color-surface)] aspect-[4/3] overflow-hidden block">
                    {f.image && <Image src={f.image} alt={f.alt} width={600} height={450} loading="lazy" className="absolute inset-0 w-full h-full object-cover" />}
                    <span className="absolute bottom-3 left-3 bg-white px-3 py-1.5 font-bold uppercase text-sm">{f.title}</span>
                  </Link>
                ))}
              </div>
            </div>
          </div>
        )}
      </header>

      {/* Mobile full-screen drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 bg-[var(--color-background)] lg:hidden overflow-y-auto" role="dialog" aria-modal="true" aria-label={t("general.menu")}>
          <div className="flex items-center justify-between px-4 h-16 border-b border-[var(--color-border)]">
            <span className="text-2xl font-extrabold uppercase">Rarehaul</span>
            <button type="button" onClick={() => setMobileNavOpen(false)} aria-label={t("general.close")} className="text-3xl leading-none px-2">×</button>
          </div>
          <nav className="px-6 py-6 flex flex-col gap-5 text-xl font-bold uppercase" aria-label="Mobile">
            <Link href="/collections/new" onClick={() => setMobileNavOpen(false)}>{t("header.new")}</Link>
            {categories.map((c) => (
              <div key={c.slug}>
                <Link href={`/collections/${c.slug}`} onClick={() => setMobileNavOpen(false)}>{c.name}</Link>
                {c.children.length > 0 && (
                  <div className="mt-2 ml-4 flex flex-col gap-2 text-base font-semibold normal-case">
                    {c.children.map((sub) => (
                      <Link key={sub.slug} href={`/collections/${sub.slug}`} onClick={() => setMobileNavOpen(false)}>{sub.name}</Link>
                    ))}
                  </div>
                )}
              </div>
            ))}
            <Link href="/collections/sale" className="text-[var(--color-sale)]" onClick={() => setMobileNavOpen(false)}>{t("header.sale")}</Link>
            <span className="border-t border-[var(--color-border)] pt-5 flex flex-col gap-4 text-base font-semibold normal-case">
              <Link href={signedIn ? "/account" : "/account/signin"} onClick={() => setMobileNavOpen(false)}>{signedIn ? t("general.my_account") : t("general.sign_in")}</Link>
              <Link href="/account/wishlist" onClick={() => setMobileNavOpen(false)}>{t("general.wishlist")}</Link>
              <Link href="/pages/help" onClick={() => setMobileNavOpen(false)}>Help</Link>
              <Link href="/pages/store-locator" onClick={() => setMobileNavOpen(false)}>Store locator</Link>
              <button type="button" onClick={() => setSearchOpen(true)} className="text-left">{t("general.search")}</button>
            </span>
          </nav>
        </div>
      )}

      <SearchOverlay open={searchOpen} onClose={() => setSearchOpen(false)} />
    </>
  );
}
