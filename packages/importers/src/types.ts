/**
 * Shared import types — spec §8.2. Kept in their own module so adapters
 * can import them without a circular dependency on the registry
 * (packages/importers/src/index.ts).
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
    /**
     * Store price in BDT paisa as the adapter reports it. The service
     * ALWAYS recomputes this from `sourcePrice` + `sourceCurrency`
     * with the import pricing rule — never trust the adapter's value.
     * 0 when the source gives no price (the item then needs review).
     */
    pricePaisa: number;
    /**
     * Price in the source currency's minor units (e.g. USD 12.50 →
     * 1250). Null when the source provides no price — the review
     * queue then asks the admin to enter one.
     */
    sourcePrice: number | null;
    /** ISO currency code of `sourcePrice` ("" when unknown). */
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
