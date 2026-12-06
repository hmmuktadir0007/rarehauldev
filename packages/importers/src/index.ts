/**
 * Product import adapters — spec §8. Phase 1 ships the interface, the typed
 * errors and the manual-CSV adapter contract. Official-API adapters
 * (Amazon SP-API, 1688) land in Phase 7 and only with the store's own
 * credentials. The server NEVER scrapes a site (§8.1).
 */

export type ImportErrorKind =
  | "NotFound" | "Blocked" | "RateLimited" | "AuthFailed"
  | "ParseFailed" | "NetworkError" | "Unsupported";

export class ImportError extends Error {
  readonly kind: ImportErrorKind;
  constructor(kind: ImportErrorKind, message: string) {
    super(message);
    this.name = "ImportError";
    this.kind = kind;
  }
}

export interface RawProduct {
  sourceUrl?: string;
  sourceSku: string;
  title: string;
  description: string;
  images: Array<{ url: string; altText: string }>;
  variants: Array<{
    sku: string;
    optionValues: Record<string, string>;
    pricePaisa: number;
    sourcePrice: number;
    sourceCurrency: string;
    stock?: number;
  }>;
  /** Rights must be confirmed by an admin before publishing (§8.1). */
  rightsConfirmed: boolean;
}

export interface SourceAdapter {
  readonly id: string;
  canHandle(url: string): boolean;
  fetchProduct(ref: string): Promise<RawProduct>;
  readonly capabilities: { variants: boolean; images: boolean; stock: boolean; price: boolean };
}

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
export const MIN_REQUEST_INTERVAL_MS = 3000;
export const MAX_IMPORT_BATCH = 100;

export const sourceAdapters: SourceAdapter[] = [new ManualCsvAdapter()];

export function adapterFor(url: string): SourceAdapter | null {
  return sourceAdapters.find((a) => a.canHandle(url)) ?? null;
}
