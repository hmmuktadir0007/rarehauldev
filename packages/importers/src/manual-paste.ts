/**
 * Manual-paste adapter ("manual-paste", Phase 7) — spec §8.1/§8.2.
 * The admin pastes data they already have; nothing is fetched and
 * nothing is scraped. The ref is "manual:" + the pasted content, or
 * the pasted content itself.
 *
 * - If the content parses as JSON, it is treated as a RawProduct-shaped
 *   object (title required, variants array, prices validated).
 * - Otherwise it is parsed as CSV rows with the Phase 5 core batch
 *   parser (parseBatchText / rowsToRecords / validateBatchRecords) and
 *   the first product group is mapped to a RawProduct.
 *
 * Prices in pasted JSON are taken as minor units of `sourceCurrency`
 * (default BDT when the currency is absent); the service recomputes
 * the BDT store price from them with the import pricing rule.
 */
import { createHash } from "node:crypto";
import { ImportError, type RawProduct } from "./types";
import { parseBatchText, rowsToRecords, validateBatchRecords, type BatchValidationContext } from "@ecommerce/core/batch";

function contentHash(text: string): string {
  return createHash("sha256").update(text, "utf-8").digest("hex").slice(0, 8);
}

function fail(message: string): never {
  throw new ImportError("ParseFailed", message);
}

interface PastedVariantJson {
  sku?: unknown;
  optionValues?: unknown;
  price?: unknown;
  pricePaisa?: unknown;
  sourcePrice?: unknown;
  sourceCurrency?: unknown;
  stock?: unknown;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

function asMinorUnits(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return Math.round(value);
  return null;
}

/**
 * A price given in major units (e.g. 12.50 USD) → minor units (1250).
 * Returns null when the value is not a usable number.
 */
function majorToMinor(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return Math.round(value * 100);
  }
  if (typeof value === "string" && /^\d+(\.\d{1,2})?$/.test(value.trim())) {
    const [whole, frac = ""] = value.trim().split(".");
    return Number(whole) * 100 + Number(frac.padEnd(2, "0"));
  }
  return null;
}

function mapPastedVariant(v: PastedVariantJson, index: number): RawProduct["variants"][number] {
  const record = asRecord(v) ?? {};
  const optionValues: Record<string, string> = {};
  const rawOptions = asRecord(record.optionValues);
  if (rawOptions) {
    for (const [k, val] of Object.entries(rawOptions)) {
      if (typeof val === "string") optionValues[k] = val;
    }
  }
  const sourceCurrency = asString(record.sourceCurrency) ?? "BDT";
  // sourcePrice (minor units) wins; else `price` (major units); else
  // `pricePaisa` (minor units, BDT prices pasted as paisa).
  let sourcePrice: number | null = asMinorUnits(record.sourcePrice);
  if (sourcePrice === null) sourcePrice = majorToMinor(record.price);
  if (sourcePrice === null) sourcePrice = asMinorUnits(record.pricePaisa);
  const stock =
    typeof record.stock === "number" && Number.isInteger(record.stock) && record.stock >= 0
      ? record.stock
      : undefined;
  return {
    sku: asString(record.sku) ?? `manual-${index + 1}`,
    optionValues,
    pricePaisa: sourcePrice ?? 0,
    sourcePrice,
    sourceCurrency,
    stock,
  };
}

function parsePastedJson(text: string): RawProduct {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (e) {
    fail(`Pasted text looks like JSON but could not be parsed: ${e instanceof Error ? e.message : "invalid JSON"}`);
  }
  const record = asRecord(data);
  if (!record) fail("Pasted JSON must be an object with a \"title\" and a \"variants\" array.");
  const title = asString(record.title);
  if (!title) fail("Pasted JSON needs a \"title\" (3–150 characters).");
  if (title.length < 3 || title.length > 150) {
    fail("Pasted JSON title must be 3–150 characters.");
  }
  const description = asString(record.description) ?? "";
  const images: RawProduct["images"] = [];
  if (Array.isArray(record.images)) {
    for (const img of record.images) {
      const imgRecord = asRecord(img);
      const url = imgRecord ? asString(imgRecord.url) : typeof img === "string" ? img.trim() : undefined;
      if (!url) fail("Pasted JSON images must each have a \"url\".");
      if (!/^https?:\/\//.test(url)) fail(`Image URL must start with http:// or https:// — got "${url}".`);
      images.push({ url, altText: imgRecord ? (asString(imgRecord.altText) ?? title) : title });
    }
  }
  const variantsRaw = Array.isArray(record.variants) ? record.variants : [];
  const variants = variantsRaw.map((v, i) => mapPastedVariant(v as PastedVariantJson, i));
  if (variants.length === 0) {
    // Title-only paste: one default variant; the price is unknown so
    // the review queue asks the admin to enter one.
    variants.push({
      sku: asString(record.sourceSku) ?? asString(record.sku) ?? "manual-1",
      optionValues: {},
      pricePaisa: 0,
      sourcePrice: null,
      sourceCurrency: "BDT",
      stock: undefined,
    });
  }
  const sourceSku =
    asString(record.sourceSku) ?? asString(record.sku) ?? variants[0].sku ?? `manual-${contentHash(text)}`;
  const sourceUrl = asString(record.sourceUrl);
  if (sourceUrl && !/^https?:\/\//.test(sourceUrl)) {
    fail(`"sourceUrl" must start with http:// or https:// — got "${sourceUrl}".`);
  }
  return {
    sourceUrl,
    sourceSku,
    title,
    description,
    images: images.slice(0, 20),
    variants,
    rightsConfirmed: false,
  };
}

const EMPTY_BATCH_CTX: BatchValidationContext = {
  existingSkus: new Map(),
  existingHandles: new Map(),
  existingBarcodes: new Map(),
  categoriesByPath: new Map(),
  locationsByName: new Map(),
  sizeChartsByName: new Map(),
  onExisting: "update",
  createCategories: true,
};

function parsePastedCsv(text: string): RawProduct {
  const parsed = parseBatchText(Buffer.from(text, "utf-8"));
  if (parsed.error) fail(parsed.error);
  const { records, missingColumns } = rowsToRecords(parsed.rows);
  if (missingColumns.length > 0) {
    fail(`Pasted CSV is missing required column(s): ${missingColumns.join(", ")}.`);
  }
  if (records.length === 0) fail("Pasted CSV has no data rows.");
  const validated = validateBatchRecords(records, EMPTY_BATCH_CTX);
  if (validated.errors.length > 0) {
    const first = validated.errors[0];
    fail(`Pasted CSV row ${first.row}, column "${first.column}": ${first.rule} (Fix: ${first.fix})`);
  }
  const draft = validated.products[0];
  if (!draft) fail("Pasted CSV has no product rows.");
  return {
    sourceSku: draft.variants[0]?.sku ?? `manual-${contentHash(text)}`,
    title: draft.title,
    description: draft.description ?? "",
    images: draft.imageUrls.slice(0, 20).map((url, i) => ({ url, altText: draft.imageAlts[i] ?? draft.title })),
    variants: draft.variants.map((v) => ({
      sku: v.sku,
      optionValues: v.optionValues,
      pricePaisa: v.pricePaisa,
      sourcePrice: v.pricePaisa,
      sourceCurrency: "BDT",
      stock: v.stock,
    })),
    rightsConfirmed: false,
  };
}

export class ManualPasteAdapter {
  readonly id = "manual-paste";
  readonly capabilities = { variants: true, images: true, stock: true, price: true };

  canHandle(ref: string): boolean {
    const t = ref.trim();
    return t.startsWith("manual:") || (t.startsWith("{") && t.includes('"title"'));
  }

  async fetchProduct(ref: string): Promise<RawProduct> {
    const content = ref.trim().startsWith("manual:") ? ref.trim().slice("manual:".length) : ref;
    const text = content.trim();
    if (!text) {
      throw new ImportError(
        "ParseFailed",
        "Nothing was pasted — paste product data (JSON or CSV) after \"manual:\".",
      );
    }
    if (text.startsWith("{")) return parsePastedJson(text);
    return parsePastedCsv(text);
  }
}
