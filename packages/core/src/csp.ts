/**
 * Content Security Policy — spec §14 / §3A.8 / §3A.12: strict CSP, blocking
 * inline scripts and disallowed external domains.
 *
 * The policy is built per request with a fresh nonce (generated in
 * middleware). Next.js picks the nonce up from the `x-nonce` request header
 * and applies it to the scripts it injects; author-authored inline scripts
 * are banned by the linter and by publish validation, so `script-src` never
 * contains `'unsafe-inline'`. `style-src 'unsafe-inline'` stays: Next.js
 * and the theme CSS variables render inline styles, and styles cannot
 * execute code. JSON-LD `<script type="application/ld+json">` blocks are
 * data, not executable scripts, and are not blocked by `script-src`.
 *
 * Allowed external domains come from settings (analytics / pixels / chat
 * widget allow-list, §3A.8); anything else is blocked and reported by the
 * `report-uri` / `report-to` endpoint when configured. With no allow-list
 * configured the policy is same-origin only.
 */

export interface CspOptions {
  /** Extra script/style/connect/img domains from the settings allow-list. */
  allowedDomains?: string[];
  /** Where violation reports go (relative path, e.g. /api/csp-report). Empty = no reporting. */
  reportUri?: string;
}

export function buildCsp(nonce: string, opts: CspOptions = {}): string {
  const extra = (opts.allowedDomains ?? []).filter(Boolean);
  const extraSrc = extra.length > 0 ? ` ${extra.join(" ")}` : "";
  const directives = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}'`,
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: blob:${extraSrc}`,
    `connect-src 'self'${extraSrc}`,
    `font-src 'self' data:${extraSrc}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "upgrade-insecure-requests",
  ];
  if (opts.reportUri) directives.push(`report-uri ${opts.reportUri}`);
  return directives.join("; ");
}

/** True when a URL's origin is allowed by the policy (same-origin or allow-listed). */
export function isAllowedExternalDomain(url: string, allowedDomains: string[], siteOrigin: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url, siteOrigin);
  } catch {
    return false;
  }
  if (parsed.origin === siteOrigin) return true;
  return allowedDomains.some((d) => parsed.hostname === d || parsed.hostname.endsWith(`.${d}`));
}
