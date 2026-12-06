/**
 * Generic product-page adapter ("generic-page", Phase 7) — spec §8.1/§8.2.
 * Fetches a permitted product page and maps its schema.org JSON-LD
 * Product data to a RawProduct. The server NEVER scrapes Amazon, 1688
 * or Shein — those hosts are refused here with an Unsupported error
 * pointing at the official API / manual import.
 *
 * Fetch rules (all enforced, all tested):
 * - robots.txt is fetched first (cached 24h per origin). A disallow for
 *   our user-agent (or `*`) → Blocked. 404 on robots.txt = allowed.
 *   Any other robots.txt HTTP error is treated as allowed (no disallow
 *   could be established); a network failure fetching robots.txt is a
 *   NetworkError.
 * - At most 1 request every 3 seconds per domain (shared limiter for
 *   the robots fetch and the page fetch), exponential backoff on
 *   429/503 (3s/6s/12s, then RateLimited).
 * - 401/403, a redirect to a login page, a 402, or CAPTCHA markers in
 *   the page text → Blocked. Login walls and paywalls are never
 *   followed. 404 → NotFound.
 * - Fetched page bodies are cached per URL for 24h, so a re-import
 *   does not re-fetch.
 * - No JSON-LD Product data → ParseFailed with a clear message.
 *
 * Caches and the limiter live on the adapter instance. The import
 * service creates ONE adapter per job and reuses it for every item, so
 * the per-domain budget holds across the whole batch. They are
 * in-process: a multi-instance deployment needs a shared cache —
 * recorded in DECISIONS.md.
 */
import { createHash } from "node:crypto";
import { ImportError, type RawProduct, type SourceAdapter } from "./types";
import { isAllowedByRobotsTxt } from "./robots";
import { DomainRateLimiter, backoffDelayMs, type Clock, type Sleeper } from "./rate-limit";
import { TtlCache, CACHE_TTL_MS } from "./http-cache";
import { isAmazonHost, is1688Host, isSheinHost } from "./hosts";

const CAPTCHA_MARKERS = [
  "captcha",
  "are you a robot",
  "verify you are human",
  "verify you're human",
  "please verify you are not a robot",
  "human verification",
];

const LOGIN_PATH_RE = /\/(login|signin|sign-in|sign_up|signup|auth|account\/login)\b/i;

export interface GenericPageAdapterDeps {
  fetchImpl?: typeof fetch;
  /** Contact email shown in the crawler user-agent (§8.1). */
  crawlerContact?: string;
  now?: Clock;
  sleep?: Sleeper;
  limiter?: DomainRateLimiter;
  robotsCache?: TtlCache<string>;
  pageCache?: TtlCache<string>;
}

function sha8(text: string): string {
  return createHash("sha256").update(text, "utf-8").digest("hex").slice(0, 8);
}

function toMinorUnits(price: unknown): number | null {
  if (typeof price === "number" && Number.isFinite(price) && price >= 0) return Math.round(price * 100);
  if (typeof price === "string") {
    const cleaned = price.trim().replace(/,/g, "");
    if (/^\d+(\.\d{1,2})?$/.test(cleaned)) {
      const [whole, frac = ""] = cleaned.split(".");
      return Number(whole) * 100 + Number(frac.padEnd(2, "0"));
    }
  }
  return null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

function imageUrlsFrom(value: unknown): string[] {
  const out: string[] = [];
  const push = (v: unknown) => {
    if (typeof v === "string" && /^https?:\/\//.test(v.trim())) out.push(v.trim());
    else {
      const r = asRecord(v);
      const url = r ? asString(r.url) : undefined;
      if (url && /^https?:\/\//.test(url)) out.push(url);
    }
  };
  if (Array.isArray(value)) value.forEach(push);
  else push(value);
  return out;
}

function isProductNode(value: unknown): boolean {
  const r = asRecord(value);
  if (!r) return false;
  const type = r["@type"];
  if (typeof type === "string") return type.toLowerCase() === "product";
  if (Array.isArray(type)) return type.some((t) => typeof t === "string" && t.toLowerCase() === "product");
  return false;
}

/** Pull every schema.org Product node out of parsed JSON-LD blocks. */
export function collectJsonLdProducts(parsed: unknown): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  const visit = (value: unknown) => {
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    const r = asRecord(value);
    if (!r) return;
    if (isProductNode(r)) out.push(r);
    const graph = r["@graph"];
    if (Array.isArray(graph)) graph.forEach(visit);
  };
  visit(parsed);
  return out;
}

/** Extract and parse all application/ld+json script blocks from HTML. */
export function extractJsonLdProducts(html: string): Array<Record<string, unknown>> {
  const found: Array<Record<string, unknown>> = [];
  const re = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html)) !== null) {
    try {
      found.push(...collectJsonLdProducts(JSON.parse(match[1])));
    } catch {
      // A malformed block is skipped; other blocks may still parse.
    }
  }
  return found;
}

function stockFromAvailability(offer: Record<string, unknown>): number | undefined {
  const availability = asString(offer.availability) ?? "";
  if (/OutOfStock/i.test(availability)) return 0;
  const level = offer.inventoryLevel;
  if (typeof level === "number" && Number.isInteger(level) && level >= 0) return level;
  return undefined; // InStock (or unknown) without a quantity: don't invent one
}

/**
 * Map one JSON-LD Product node to a RawProduct. Exported for tests.
 * Throws ParseFailed when the node has no usable name.
 */
export function mapJsonLdProduct(product: Record<string, unknown>, sourceUrl: string): RawProduct {
  const title = asString(product.name);
  if (!title) {
    throw new ImportError(
      "ParseFailed",
      "The page's Product data has no name — the source may have changed its layout.",
    );
  }
  const description = asString(product.description) ?? "";
  const images = imageUrlsFrom(product.image).slice(0, 20).map((url) => ({ url, altText: title }));
  const productSku =
    asString(product.sku) ?? asString(product.mpn) ?? asString(product.gtin13) ?? asString(product.gtin) ?? null;
  const offersRaw = product.offers;
  const offers = Array.isArray(offersRaw) ? offersRaw : offersRaw ? [offersRaw] : [];
  const offerRecords = offers.map(asRecord).filter((r): r is Record<string, unknown> => r !== null);
  let variants: RawProduct["variants"];
  if (offerRecords.length === 0) {
    const sku = productSku ?? `src-${sha8(sourceUrl)}`;
    variants = [{ sku, optionValues: {}, pricePaisa: 0, sourcePrice: null, sourceCurrency: "", stock: undefined }];
  } else {
    variants = offerRecords.map((offer, i) => {
      const sourcePrice = toMinorUnits(offer.price);
      const sku = asString(offer.sku) ?? productSku ?? `src-${sha8(sourceUrl)}-${i + 1}`;
      // Several offers for one product differ only by seller/price, so
      // they need distinct option values or their variant keys collide.
      const optionValues: Record<string, string> =
        offerRecords.length > 1 ? { Offer: sku } : {};
      return {
        sku,
        optionValues,
        pricePaisa: sourcePrice ?? 0,
        sourcePrice,
        sourceCurrency: asString(offer.priceCurrency) ?? "",
        stock: stockFromAvailability(offer),
      };
    });
  }
  return {
    sourceUrl,
    sourceSku: productSku ?? variants[0].sku,
    title,
    description,
    images,
    variants,
    rightsConfirmed: false,
  };
}

export class GenericPageAdapter implements SourceAdapter {
  readonly id = "generic-page";
  /** stock: false — JSON-LD availability is an enum, not a quantity. */
  readonly capabilities = { variants: true, images: true, stock: false, price: true };

  private readonly fetchImpl: typeof fetch;
  private readonly crawlerContact: string;
  private readonly now: Clock;
  private readonly sleep: Sleeper;
  private readonly limiter: DomainRateLimiter;
  private readonly robotsCache: TtlCache<string>;
  private readonly pageCache: TtlCache<string>;

  constructor(deps: GenericPageAdapterDeps = {}) {
    this.fetchImpl = deps.fetchImpl ?? fetch;
    this.crawlerContact = (deps.crawlerContact ?? "").trim();
    this.now = deps.now ?? (() => Date.now());
    this.sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.limiter = deps.limiter ?? new DomainRateLimiter(this.now, this.sleep);
    this.robotsCache = deps.robotsCache ?? new TtlCache<string>(CACHE_TTL_MS, this.now);
    this.pageCache = deps.pageCache ?? new TtlCache<string>(CACHE_TTL_MS, this.now);
  }

  get userAgent(): string {
    return this.crawlerContact
      ? `RarehaulBot/1.0 (+${this.crawlerContact})`
      : "RarehaulBot/1.0";
  }

  canHandle(url: string): boolean {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return false;
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    const host = parsed.hostname.toLowerCase();
    if (isAmazonHost(host) || is1688Host(host) || isSheinHost(host)) return false;
    return true;
  }

  private unsupportedMessage(host: string): string {
    if (isAmazonHost(host)) {
      return "Amazon pages must not be scraped — use the Amazon SP-API adapter with the store's own credentials, or import manually.";
    }
    if (is1688Host(host)) {
      return "1688 pages must not be scraped — use the 1688 open-platform adapter with the store's own credentials, or import manually.";
    }
    if (isSheinHost(host)) {
      return "Shein has no public API and the server must not scrape it — import manually instead.";
    }
    return "This source cannot be fetched with the generic page adapter — use manual import instead.";
  }

  /** Fetch with exponential backoff on 429/503 (3 attempts, 3s/6s/12s). */
  private async fetchWithBackoff(url: string, init: RequestInit): Promise<Response> {
    let lastResponse: Response | null = null;
    for (let attempt = 0; attempt <= 3; attempt++) {
      let response: Response;
      try {
        response = await this.fetchImpl(url, init);
      } catch (e) {
        throw new ImportError(
          "NetworkError",
          `Could not reach ${url}: ${e instanceof Error ? e.message : "network error"}`,
        );
      }
      if (response.status !== 429 && response.status !== 503) return response;
      lastResponse = response;
      if (attempt < 3) await this.sleep(backoffDelayMs(attempt));
    }
    throw new ImportError(
      "RateLimited",
      `The source is rate-limiting requests (HTTP ${lastResponse?.status ?? 429}) — try again later.`,
    );
  }

  private async robotsAllows(url: URL): Promise<void> {
    const origin = url.origin;
    let text = this.robotsCache.get(origin);
    if (text === undefined) {
      await this.limiter.waitForSlot(url.hostname);
      let response: Response;
      try {
        response = await this.fetchImpl(`${origin}/robots.txt`, {
          headers: { "User-Agent": this.userAgent },
        });
      } catch (e) {
        throw new ImportError(
          "NetworkError",
          `Could not fetch robots.txt for ${url.hostname}: ${e instanceof Error ? e.message : "network error"}`,
        );
      }
      if (response.status === 404) {
        text = ""; // no robots.txt = allowed
      } else if (!response.ok) {
        text = ""; // no disallow could be established — treat as allowed
      } else {
        text = await response.text();
      }
      this.robotsCache.set(origin, text);
    }
    const path = url.pathname + url.search;
    if (!isAllowedByRobotsTxt(text, "RarehaulBot", path)) {
      throw new ImportError("Blocked", `Blocked by the source's robots.txt (${url.hostname}).`);
    }
  }

  async fetchProduct(ref: string): Promise<RawProduct> {
    let url: URL;
    try {
      url = new URL(ref);
    } catch {
      throw new ImportError("Unsupported", `"${ref}" is not a valid http(s) URL.`);
    }
    const host = url.hostname.toLowerCase();
    if (!this.canHandle(ref)) {
      throw new ImportError("Unsupported", this.unsupportedMessage(host));
    }
    await this.robotsAllows(url);

    let html = this.pageCache.get(ref);
    if (html === undefined) {
      await this.limiter.waitForSlot(url.hostname);
      const response = await this.fetchWithBackoff(ref, {
        headers: { "User-Agent": this.userAgent, Accept: "text/html" },
      });
      const finalUrl = response.url || ref;
      let finalPath = "";
      try {
        finalPath = new URL(finalUrl).pathname;
      } catch {
        finalPath = "";
      }
      if (LOGIN_PATH_RE.test(finalPath)) {
        throw new ImportError("Blocked", "Blocked by source — redirected to a login page.");
      }
      if (response.status === 401 || response.status === 403) {
        throw new ImportError("Blocked", `Blocked by source (HTTP ${response.status}).`);
      }
      if (response.status === 402) {
        throw new ImportError("Blocked", "Blocked by source — the page is behind a paywall.");
      }
      if (response.status === 404) {
        throw new ImportError("NotFound", `Product page not found (HTTP 404): ${ref}`);
      }
      if (!response.ok) {
        throw new ImportError("NetworkError", `Source returned HTTP ${response.status} for ${ref}.`);
      }
      html = await response.text();
      const lowered = html.toLowerCase();
      if (CAPTCHA_MARKERS.some((m) => lowered.includes(m))) {
        throw new ImportError("Blocked", "Blocked by source — bot protection (CAPTCHA) detected.");
      }
      this.pageCache.set(ref, html);
    }

    const products = extractJsonLdProducts(html);
    if (products.length === 0) {
      throw new ImportError(
        "ParseFailed",
        "No Product data (schema.org JSON-LD) found on this page — the source may have changed its layout.",
      );
    }
    return mapJsonLdProduct(products[0], ref);
  }
}
