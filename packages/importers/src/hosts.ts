/**
 * Source-host helpers — spec §8.1. Which hosts belong to which adapter,
 * and which hosts the server must NEVER scrape (Amazon, Shein: no
 * server-side scraping — official API or manual import only).
 */

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

export function isAmazonHost(host: string): boolean {
  const h = host.toLowerCase();
  // Any Amazon country domain: amazon.com, amazon.co.uk, amazon.de,
  // amazon.co.jp, ... — the label "amazon" followed by 1–2 TLD labels.
  // "notamazon.com" / "fake-amazon.com" must NOT match.
  return /(^|\.)amazon\.[a-z]{2,}(\.[a-z]{2})?$/.test(h);
}

export function is1688Host(host: string): boolean {
  const h = host.toLowerCase();
  return h === "1688.com" || h.endsWith(".1688.com");
}

export function isSheinHost(host: string): boolean {
  const h = host.toLowerCase();
  return h === "shein.com" || h.endsWith(".shein.com");
}

/** True when the URL is an Amazon product URL (or a bare ASIN). */
export function isAmazonRef(ref: string): boolean {
  const host = hostOf(ref);
  if (host) return isAmazonHost(host);
  return /^[A-Z0-9]{10}$/.test(ref.trim());
}

export function is1688Ref(ref: string): boolean {
  const host = hostOf(ref);
  return host !== null && is1688Host(host);
}

/** Extract a 10-character ASIN from a URL or return the bare ASIN. */
export function extractAsin(ref: string): string | null {
  const trimmed = ref.trim();
  if (/^[A-Z0-9]{10}$/.test(trimmed)) return trimmed;
  try {
    const url = new URL(trimmed);
    const match = url.pathname.match(/\/(?:dp|gp\/product|gp\/aw\/d)\/([A-Z0-9]{10})(?:[\/?]|$)/);
    if (match) return match[1];
    const asinParam = url.searchParams.get("asin");
    if (asinParam && /^[A-Z0-9]{10}$/.test(asinParam)) return asinParam;
  } catch {
    return null;
  }
  return null;
}
