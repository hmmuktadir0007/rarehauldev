"use client";
/** Locale context for client components (spec §3.10). The server layout
 *  reads the `rarehaul-locale` cookie and passes the locale in; the
 *  toggle writes the cookie and reloads so server components re-render. */
import { createContext, useCallback, useContext, type ReactNode } from "react";
import { LOCALE_COOKIE, t as translate, type Locale } from "@/lib/i18n";

const LocaleContext = createContext<Locale>("en");

export function LocaleProvider({ locale, children }: { locale: Locale; children: ReactNode }) {
  return <LocaleContext.Provider value={locale}>{children}</LocaleContext.Provider>;
}

export function useLocale(): Locale {
  return useContext(LocaleContext);
}

/** Bound translator for the current locale (client components). */
export function useT() {
  const locale = useLocale();
  return useCallback((key: string, vars?: Record<string, string | number>) => translate(locale, key, vars), [locale]);
}

/** Switch locale: persist the cookie, then reload so server content follows. */
export function setLocaleCookie(locale: Locale) {
  document.cookie = `${LOCALE_COOKIE}=${locale}; path=/; max-age=${60 * 60 * 24 * 365}; SameSite=Lax`;
  document.documentElement.lang = locale === "bn" ? "bn" : "en";
  window.location.reload();
}
