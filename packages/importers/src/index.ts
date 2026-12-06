/**
 * Product import adapters — spec §8. The registry lives here; each
 * adapter lives in its own module. Adding a new source must not require
 * changes to the core import pipeline: implement SourceAdapter,
 * register it in `sourceAdapters`, and the service picks it up.
 *
 * The server NEVER scrapes Amazon, 1688 or Shein (§8.1): Amazon and
 * 1688 go through their official APIs with the store's own credentials,
 * and Shein is manual import only.
 */
import { ImportError, type RawProduct, type SourceAdapter } from "./types";
import { ManualPasteAdapter } from "./manual-paste";
import { GenericPageAdapter, type GenericPageAdapterDeps } from "./generic-page";
import { AmazonSpApiAdapter, parseAmazonCredentials, type AmazonCredentials } from "./amazon-spapi";
import { Alibaba1688Adapter, parse1688Credentials, type Alibaba1688Credentials } from "./alibaba-1688";

export { ImportError } from "./types";
export type { ImportErrorKind, RawProduct, SourceAdapter } from "./types";
export { ManualPasteAdapter } from "./manual-paste";
export { GenericPageAdapter, mapJsonLdProduct, extractJsonLdProducts } from "./generic-page";
export { AmazonSpApiAdapter, signAwsRequest, buildCanonicalRequest, mapAmazonCatalogItem, parseAmazonCredentials } from "./amazon-spapi";
export type { AmazonCredentials, SigV4Input } from "./amazon-spapi";
export { Alibaba1688Adapter, sign1688Params, map1688Product, parse1688Credentials, extract1688OfferId } from "./alibaba-1688";
export type { Alibaba1688Credentials } from "./alibaba-1688";
export { DomainRateLimiter, backoffDelayMs, MIN_REQUEST_INTERVAL_MS } from "./rate-limit";
export { TtlCache, CACHE_TTL_MS } from "./http-cache";
export { isAllowedByRobotsTxt } from "./robots";
export { applyAttributeMappings } from "./mapping";
export type { AttributeMappingRow } from "./mapping";
export { NoTranslationProvider, noTranslationProvider } from "./translate";
export type { TranslationProvider } from "./translate";
export { isAmazonHost, is1688Host, isSheinHost, isAmazonRef, is1688Ref, extractAsin } from "./hosts";

/**
 * Manual CSV adapter (Phase 5/7): the admin pastes or uploads data they
 * already have. No fetching, no scraping — the data comes from the admin.
 */
export class ManualCsvAdapter implements SourceAdapter {
  readonly id = "manual-csv";
  readonly capabilities = { variants: true, images: true, stock: true, price: true };
  canHandle(url: string): boolean {
    return url.startsWith("manual:") || url.endsWith(".csv");
  }
  async fetchProduct(): Promise<RawProduct> {
    throw new ImportError("Unsupported", "Manual CSV import goes through the bulk-upload flow (Phase 5), not fetchProduct.");
  }
}

/** Rate limit: max 1 request every 3 seconds per domain, exponential backoff (§8.1). */
export const MAX_IMPORT_BATCH = 100;

/**
 * Registration order matters for `adapterFor` (first match wins):
 * official-API adapters first (they own their hosts), then the manual
 * adapters (a ".csv" URL is data for the bulk flow, not a product
 * page), then the generic page adapter (which matches any other
 * http(s) URL but refuses Amazon/1688/Shein hosts itself).
 * ManualCsvAdapter stays after ManualPasteAdapter — its fetchProduct
 * always refuses, and a "manual:" ref belongs to the paste adapter.
 */
export const sourceAdapters: SourceAdapter[] = [
  new AmazonSpApiAdapter(null),
  new Alibaba1688Adapter(null),
  new ManualPasteAdapter(),
  new ManualCsvAdapter(),
  new GenericPageAdapter(),
];

export function adapterFor(url: string): SourceAdapter | null {
  return sourceAdapters.find((a) => a.canHandle(url)) ?? null;
}

/** Register an adapter at runtime (tests / a future source). */
export function registerAdapter(adapter: SourceAdapter): void {
  const existing = sourceAdapters.findIndex((a) => a.id === adapter.id);
  if (existing >= 0) sourceAdapters[existing] = adapter;
  else sourceAdapters.unshift(adapter);
}

export function unregisterAdapter(adapterId: string): void {
  const index = sourceAdapters.findIndex((a) => a.id === adapterId);
  if (index >= 0) sourceAdapters.splice(index, 1);
}

export interface AdapterFactoryDeps {
  /** Decrypted credential record for the adapter (from SourceCredential), if any. */
  credentials?: Record<string, unknown> | null;
  fetchImpl?: typeof fetch;
  /** Contact email for the crawler user-agent (generic-page adapter). */
  crawlerContact?: string;
  /** Extra deps forwarded to the generic-page adapter (tests). */
  genericPageDeps?: Omit<GenericPageAdapterDeps, "fetchImpl" | "crawlerContact">;
}

/**
 * Build a configured adapter for one job. Official-API adapters get
 * their decrypted credentials (without them they throw AuthFailed on
 * fetch); the generic-page adapter gets the crawler contact email.
 * Returns null for an unknown adapter id.
 */
export function createAdapter(adapterId: string, deps: AdapterFactoryDeps = {}): SourceAdapter | null {
  switch (adapterId) {
    case "amazon-spapi": {
      const creds: AmazonCredentials | null = deps.credentials
        ? parseAmazonCredentials(deps.credentials)
        : null;
      return new AmazonSpApiAdapter(creds, { fetchImpl: deps.fetchImpl });
    }
    case "1688-open": {
      const creds: Alibaba1688Credentials | null = deps.credentials
        ? parse1688Credentials(deps.credentials)
        : null;
      return new Alibaba1688Adapter(creds, { fetchImpl: deps.fetchImpl });
    }
    case "generic-page":
      return new GenericPageAdapter({
        fetchImpl: deps.fetchImpl,
        crawlerContact: deps.crawlerContact,
        ...deps.genericPageDeps,
      });
    case "manual-paste":
      return new ManualPasteAdapter();
    case "manual-csv":
      return new ManualCsvAdapter();
    default:
      return null;
  }
}

/** All registered adapter ids (for settings validation / the UI). */
export function adapterIds(): string[] {
  return sourceAdapters.map((a) => a.id);
}
