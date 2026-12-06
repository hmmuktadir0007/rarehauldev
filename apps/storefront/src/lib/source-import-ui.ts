/**
 * Client-safe helpers for Phase 7 source imports (spec §8).
 *
 * Pure functions only — no server imports, no node APIs — so the new-import
 * form can auto-detect the adapter live in the browser. The detection
 * mirrors the registry order in @ecommerce/importers (`adapterFor`):
 * official-API adapters first, then the manual adapters, then the
 * generic page adapter. The server re-detects nothing: the admin picks
 * the adapter (pre-filled from the detection) and the service validates
 * the adapter id.
 *
 * Money is integer paisa everywhere; formatting happens here only.
 */

export type SourceAdapterId =
  | "amazon-spapi"
  | "1688-open"
  | "manual-paste"
  | "manual-csv"
  | "generic-page";

export interface AdapterMeta {
  id: SourceAdapterId;
  label: string;
  /** True when the adapter works now with no credentials. */
  live: boolean;
  /** Short status line shown on the new-import form. */
  statusLine: string;
  /** Longer explanation shown on the form / settings page. */
  note: string;
}

export const ADAPTERS: AdapterMeta[] = [
  {
    id: "amazon-spapi",
    label: "Amazon SP-API",
    live: false,
    statusLine: "Needs credentials",
    note: "Uses the official Amazon Selling Partner API with the store's own credentials. Amazon pages are never scraped. The catalogue API returns no price, so every Amazon variant needs a price entered on review.",
  },
  {
    id: "1688-open",
    label: "1688 open platform",
    live: false,
    statusLine: "Needs credentials",
    note: "Uses the Alibaba / 1688 open platform with the store's own credentials. 1688 pages are never scraped.",
  },
  {
    id: "manual-paste",
    label: "Manual paste",
    live: true,
    statusLine: "Live — no network",
    note: "Paste product data you already have as JSON or CSV. Nothing is fetched and nothing is scraped.",
  },
  {
    id: "manual-csv",
    label: "Manual CSV (bulk upload)",
    live: true,
    statusLine: "Live — via bulk upload",
    note: "CSV files go through the Phase 5 bulk upload flow, not this form.",
  },
  {
    id: "generic-page",
    label: "Generic page",
    live: true,
    statusLine: "Live — permitted pages only",
    note: "Fetches a product page only when its robots.txt allows it, and reads its schema.org JSON-LD Product data. Refuses Amazon, 1688 and Shein hosts, login walls, CAPTCHAs and paywalls.",
  },
];

export function adapterMeta(id: string): AdapterMeta | null {
  return ADAPTERS.find((a) => a.id === id) ?? null;
}

export function adapterLabel(id: string): string {
  return adapterMeta(id)?.label ?? id;
}

function hostOf(ref: string): string | null {
  try {
    return new URL(ref.trim()).hostname.toLowerCase();
  } catch {
    return null;
  }
}

function isAmazonHost(host: string): boolean {
  return host === "amazon.com" || host.endsWith(".amazon.com") || /^amazon\.[a-z]{2,}(\.[a-z]{2,})?$/.test(host);
}

function is1688Host(host: string): boolean {
  return host === "1688.com" || host.endsWith(".1688.com") || host === "alibaba.com" || host.endsWith(".alibaba.com");
}

function isSheinHost(host: string): boolean {
  return host === "shein.com" || host.endsWith(".shein.com");
}

/**
 * Detect the adapter for one reference, mirroring the server registry
 * order. Shein has no adapter: a shein.com URL detects as generic-page
 * and the server refuses it with Unsupported — the form warns about
 * that up front instead of pretending it will work.
 */
export function detectAdapterForRef(ref: string): SourceAdapterId {
  const text = ref.trim();
  if (text.startsWith("manual:")) return "manual-paste";
  if (text.startsWith("{") && text.includes('"title"')) return "manual-paste";
  if (/\.csv(\?|#|$)/i.test(text)) return "manual-csv";
  const host = hostOf(text);
  if (host) {
    if (isAmazonHost(host)) return "amazon-spapi";
    if (is1688Host(host)) return "1688-open";
    if (/^https?:$/.test(new URL(text).protocol)) return "generic-page";
    return "manual-paste";
  }
  // A bare ASIN (10 chars, letters+digits) is an Amazon reference.
  if (/^[A-Z0-9]{10}$/i.test(text)) return "amazon-spapi";
  // A bare 1688 offer id is digits.
  if (/^\d{6,}$/.test(text)) return "1688-open";
  return "manual-paste";
}

/** One reference per line; blank lines dropped, order kept. */
export function parseRefs(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "");
}

export const MAX_IMPORT_REFS = 100;

export function refsOverLimit(refs: string[]): boolean {
  return refs.length > MAX_IMPORT_REFS;
}

/** ৳1,259 from integer paisa (125900). */
export function formatBdt(paisa: number | null | undefined): string {
  if (paisa === null || paisa === undefined || !Number.isFinite(paisa)) return "—";
  const sign = paisa < 0 ? "−" : "";
  const abs = Math.abs(Math.trunc(paisa));
  const whole = Math.floor(abs / 100);
  const frac = abs % 100;
  const grouped = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${sign}৳${grouped}.${frac.toString().padStart(2, "0")}`;
}

/** Short BDT without paisa, for compact tables (৳1,259). */
export function formatBdtShort(paisa: number | null | undefined): string {
  if (paisa === null || paisa === undefined || !Number.isFinite(paisa)) return "—";
  const whole = Math.floor(Math.abs(Math.trunc(paisa)) / 100);
  return `৳${whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",")}`;
}

export type OnDuplicate = "prices" | "everything" | "skip";

export const ON_DUPLICATE_OPTIONS: Array<{ value: OnDuplicate; label: string; hint: string }> = [
  {
    value: "prices",
    label: "Update prices and stock only",
    hint: "Title, description and images stay as they are on the live product.",
  },
  {
    value: "everything",
    label: "Update everything",
    hint: "Title, description, prices, stock and new images are replaced from the source.",
  },
  {
    value: "skip",
    label: "Skip duplicates",
    hint: "Products that already exist are left untouched.",
  },
];

export function onDuplicateLabel(value: string): string {
  return ON_DUPLICATE_OPTIONS.find((o) => o.value === value)?.label ?? value;
}

/** Human-readable status for a source-import item. */
export function sourceItemStatusLabel(status: string): string {
  return status
    .split("_")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}
