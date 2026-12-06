/**
 * Storefront i18n (spec §3.10). All customer-facing strings live in the
 * default theme locale files (themes/default/locales/en.default.json,
 * bn.json); this module loads them and resolves keys with {{var}}
 * interpolation. Missing keys fall back to English, never to a blank.
 * Locale is stored in the `rarehaul-locale` cookie (en | bn).
 */
import en from "../../../../themes/default/locales/en.default.json";
import bn from "../../../../themes/default/locales/bn.json";

export type Locale = "en" | "bn";
export const LOCALES: Locale[] = ["en", "bn"];
export const LOCALE_COOKIE = "rarehaul-locale";
export const DEFAULT_LOCALE: Locale = "en";

type Dict = Record<string, unknown>;
const DICTS: Record<Locale, Dict> = { en: en as Dict, bn: bn as Dict };

export function normalizeLocale(value: string | null | undefined): Locale {
  return value === "bn" ? "bn" : "en";
}

function lookup(dict: Dict, path: string): string | undefined {
  let node: unknown = dict;
  for (const part of path.split(".")) {
    if (node == null || typeof node !== "object") return undefined;
    node = (node as Dict)[part];
  }
  return typeof node === "string" ? node : undefined;
}

/** Resolve a dotted key, interpolating {{var}} placeholders. Falls back to English. */
export function t(locale: Locale, key: string, vars?: Record<string, string | number>): string {
  const raw = lookup(DICTS[locale], key) ?? lookup(DICTS.en, key) ?? key;
  if (!vars) return raw;
  return raw.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, name: string) =>
    vars[name] === undefined ? `{{${name}}}` : String(vars[name]),
  );
}

/** Every key present in English, for coverage checks in tests. */
export function enKeys(): string[] {
  const out: string[] = [];
  const walk = (node: unknown, prefix: string) => {
    if (typeof node === "string") {
      out.push(prefix);
      return;
    }
    if (node && typeof node === "object") {
      for (const [k, v] of Object.entries(node as Dict)) walk(v, prefix ? `${prefix}.${k}` : k);
    }
  };
  walk(DICTS.en, "");
  return out;
}

/** Keys missing from the Bengali file (English fallback will be used). */
export function missingBnKeys(): string[] {
  return enKeys().filter((k) => lookup(DICTS.bn, k) === undefined);
}
