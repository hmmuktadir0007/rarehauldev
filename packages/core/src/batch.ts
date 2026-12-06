/**
 * Batch product upload — spec §6.2. Pure logic (no I/O): column
 * definitions, CSV text parsing (BOM, encoding, delimiter detection),
 * row→product grouping and full row validation with per-row errors that
 * name the row, column, value, rule broken and suggested fix.
 *
 * XLSX workbooks are converted to string rows by the DB service
 * (packages/db, which owns the `xlsx` dependency) and then flow through
 * the same `rowsToRecords` / `validateBatchRecords` path, so CSV and
 * XLSX validate identically.
 */
import { validateBarcode, validateSku } from "./sku";
import { validateHandle } from "./slug";
import { normalizeTags, validateTags } from "./validation";
import { validateCompareAt, validatePrice } from "./pricing";
import { validateAxes, variantKey as buildVariantKey, DEFAULT_VARIANT_LIMIT } from "./variants";
import { parseCsvRows } from "./sizecharts";

/* ------------------------------------------------------------------ */
/* Columns                                                             */
/* ------------------------------------------------------------------ */

export interface BatchColumn {
  name: string;
  required: boolean;
  guide: string;
}

/** Exact column names, case-sensitive (spec §6.2). */
export const BATCH_COLUMNS: BatchColumn[] = [
  { name: "product_handle", required: true, guide: "Groups rows into one product. Lowercase letters, numbers and hyphens only, e.g. classic-cotton-tee." },
  { name: "title", required: true, guide: "Required on the first row of each product. 3–150 characters." },
  { name: "description", required: false, guide: "Plain text or basic HTML (bold, italic, lists, links). Other HTML is stripped." },
  { name: "status", required: false, guide: "draft (default) or active. Active products need at least one image — images are downloaded after the commit; a product whose images all fail stays a draft and is flagged \"image missing\"." },
  { name: "brand", required: false, guide: "Brand name, e.g. Rarehaul. Blank means no brand." },
  { name: "category_path", required: false, guide: "e.g. Men > Tops > T-Shirts. Missing categories are created when \"Create missing categories\" is on, otherwise the row errors." },
  { name: "tags", required: false, guide: "Comma-separated, max 50 tags." },
  { name: "option1_name", required: false, guide: "First variant axis, e.g. Size. Must match on every row of the product." },
  { name: "option2_name", required: false, guide: "Second variant axis, e.g. Colour. Leave blank for fewer axes." },
  { name: "option3_name", required: false, guide: "Third variant axis, e.g. Material. At most 3 axes per product." },
  { name: "option1_value", required: false, guide: "Value for the first axis on this variant row, e.g. M." },
  { name: "option2_value", required: false, guide: "Value for the second axis on this variant row, e.g. Black." },
  { name: "option3_value", required: false, guide: "Value for the third axis on this variant row." },
  { name: "sku", required: true, guide: "Leave blank to generate one automatically (RH-TSH-0001 style), or enter your own. Globally unique — an existing SKU updates that variant." },
  { name: "price", required: true, guide: "Required per variant row. Decimal with at most 2 places, e.g. 1250.00. Must be above 0 and at most 10,000,000 BDT." },
  { name: "compare_at_price", required: false, guide: "Optional. Must be greater than or equal to price." },
  { name: "stock", required: false, guide: "Whole number 0–1,000,000. Default 0." },
  { name: "location", required: false, guide: "Must match an existing location name. Blank uses the default location (Main Warehouse)." },
  { name: "barcode", required: false, guide: "Validated EAN-13, UPC-A or Code 128 value." },
  { name: "weight_grams", required: true, guide: "Required per variant row. Whole grams, 1–50,000." },
  { name: "image_urls", required: false, guide: "Pipe-separated URLs, max 20 per product, e.g. https://…/a.jpg|https://…/b.jpg. Downloaded after the commit; a failed URL flags the product, it never fails the product." },
  { name: "image_alt", required: false, guide: "Pipe-separated alt texts in the same order as image_urls." },
  { name: "size_chart_name", required: false, guide: "Must match an existing size chart name." },
  { name: "seo_title", required: false, guide: "Max 70 characters." },
  { name: "seo_description", required: false, guide: "Max 160 characters." },
];

export const BATCH_REQUIRED_COLUMNS = BATCH_COLUMNS.filter((c) => c.required).map((c) => c.name);
export const BATCH_HEADER = BATCH_COLUMNS.map((c) => c.name);

/** Spec §6.2 limits. */
export const BATCH_MAX_BYTES = 5 * 1024 * 1024;
export const BATCH_MAX_ROWS = 5000;
export const BATCH_MAX_IMAGES_PER_PRODUCT = 20;
export const MAX_PRICE_BDT = 10_000_000;

/* ------------------------------------------------------------------ */
/* Errors                                                              */
/* ------------------------------------------------------------------ */

export interface BatchRowError {
  /** 1-based file row (header is row 1). 0 = file-level error. */
  row: number;
  column: string;
  value: string;
  rule: string;
  fix: string;
}

export function batchError(
  row: number,
  column: string,
  value: string,
  rule: string,
  fix: string,
): BatchRowError {
  return { row, column, value, rule, fix };
}

/* ------------------------------------------------------------------ */
/* Text parsing: BOM, encoding, delimiter                             */
/* ------------------------------------------------------------------ */

export interface ParsedBatchText {
  rows: string[][];
  delimiter: string;
  /** File-level problem (empty file, bad encoding) — no rows to validate. */
  error?: string;
}

function detectDelimiter(headerLine: string): string {
  const candidates = [",", ";", "\t"];
  let best = ",";
  let bestScore = -1;
  for (const d of candidates) {
    // Count delimiter occurrences outside quotes on the header line.
    let count = 0;
    let inQuotes = false;
    for (let i = 0; i < headerLine.length; i++) {
      const ch = headerLine[i];
      if (ch === '"') inQuotes = !inQuotes;
      else if (ch === d && !inQuotes) count++;
    }
    if (count > bestScore) {
      bestScore = count;
      best = d;
    }
  }
  return best;
}

/**
 * Parse uploaded CSV bytes. Strips a UTF-8 BOM, rejects non-UTF-8 bytes
 * with a clear message, detects the delimiter from the header line.
 */
export function parseBatchText(buffer: Buffer): ParsedBatchText {
  let bytes = buffer;
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    bytes = bytes.subarray(3);
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return { rows: [], delimiter: ",", error: "The file is not valid UTF-8 text. Save it as UTF-8 CSV and upload again." };
  }
  if (text.trim() === "") return { rows: [], delimiter: ",", error: "The file is empty." };
  const firstLine = text.split(/\r\n|\n|\r/)[0] ?? "";
  const delimiter = detectDelimiter(firstLine);
  const rows = delimiter === "," ? parseCsvRows(text) : parseDelimitedRows(text, delimiter);
  if (rows.length === 0) return { rows: [], delimiter, error: "The file is empty." };
  return { rows, delimiter };
}

/** Delimited-row parser (same quoting rules as parseCsvRows). */
export function parseDelimitedRows(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  const pushField = () => {
    row.push(field);
    field = "";
  };
  const pushRow = () => {
    pushField();
    rows.push(row);
    row = [];
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else inQuotes = false;
      } else field += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === delimiter) pushField();
    else if (ch === "\n") pushRow();
    else if (ch === "\r") {
      if (text[i + 1] === "\n") i++;
      pushRow();
    } else field += ch;
  }
  if (field !== "" || row.length > 0) pushRow();
  return rows.map((r) => r.map((c) => c.trim())).filter((r) => r.some((c) => c !== ""));
}

/* ------------------------------------------------------------------ */
/* Records                                                             */
/* ------------------------------------------------------------------ */

export interface BatchRecord {
  /** 1-based file row (header is row 1). */
  row: number;
  values: Record<string, string>;
}

export interface RecordsResult {
  records: BatchRecord[];
  /** Missing required columns — stops the whole job (spec §6.2). */
  missingColumns: string[];
  header: string[];
}

/**
 * Map string rows onto records keyed by the exact (case-sensitive)
 * column names. Extra columns are ignored; missing required columns are
 * reported, not guessed.
 */
export function rowsToRecords(rows: string[][]): RecordsResult {
  const header = (rows[0] ?? []).map((h) => h.trim());
  const missingColumns = BATCH_REQUIRED_COLUMNS.filter((c) => !header.includes(c));
  const records: BatchRecord[] = [];
  rows.slice(1).forEach((row, idx) => {
    const values: Record<string, string> = {};
    header.forEach((h, i) => {
      if (h) values[h] = row[i] ?? "";
    });
    records.push({ row: idx + 2, values });
  });
  return { records, missingColumns, header };
}

/* ------------------------------------------------------------------ */
/* Money                                                               */
/* ------------------------------------------------------------------ */

/**
 * Parse a decimal price string to integer paisa. Returns null with a
 * reason when the value is not a valid price. Thousands separators are
 * accepted and normalised when unambiguous ("1,250" → 125000 paisa, §15);
 * anything else that does not parse gets a clear error instead of a guess.
 */
export function parsePriceToPaisa(text: string): { paisa: number } | { error: string } {
  const raw = text.trim();
  const v = /^\d{1,3}(,\d{3})+(\.\d{1,2})?$/.test(raw) ? raw.replace(/,/g, "") : raw;
  if (!/^\d+(\.\d{1,2})?$/.test(v)) {
    return { error: "Price must be a number with at most 2 decimal places, e.g. 1250.00" };
  }
  const [whole, frac = ""] = v.split(".");
  const paisa = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
  if (!Number.isSafeInteger(paisa) || paisa <= 0) {
    return { error: "Price must be greater than 0" };
  }
  if (paisa > MAX_PRICE_BDT * 100) {
    return { error: `Price must be at most ${MAX_PRICE_BDT.toLocaleString("en-US")} BDT` };
  }
  return { paisa };
}

/* ------------------------------------------------------------------ */
/* Validation + grouping                                               */
/* ------------------------------------------------------------------ */

export interface BatchVariantDraft {
  row: number;
  optionValues: Record<string, string>;
  variantKey: string;
  sku: string;
  /** True when the SKU was blank in the file and will be generated. */
  skuGenerated: boolean;
  pricePaisa: number;
  compareAtPaisa: number | null;
  stock: number;
  location: string | null;
  barcode: string | null;
  weightGrams: number;
  /** "create" when the SKU is new, "update" when it already exists. */
  action: "create" | "update";
}

export interface BatchProductDraft {
  handle: string;
  rows: number[];
  title: string;
  description: string;
  status: "draft" | "active";
  brand: string | null;
  categoryPath: string | null;
  categoryId: string | null;
  /** Categories that must be created (path segments) before commit. */
  categoriesToCreate: string[] | null;
  tags: string[];
  optionNames: string[];
  optionValues: Record<string, Array<{ value: string; order: number }>>;
  sizeChartName: string | null;
  sizeChartId: string | null;
  seoTitle: string | null;
  seoDescription: string | null;
  imageUrls: string[];
  imageAlts: string[];
  variants: BatchVariantDraft[];
  /** create | update | skip | fail (onExisting=update|skip|fail). */
  action: "create" | "update" | "skip" | "fail";
  existingProductId: string | null;
}

export interface BatchCounts {
  totalRows: number;
  totalProducts: number;
  productsToCreate: number;
  productsToUpdate: number;
  productsToSkip: number;
  productsToFail: number;
  variantsToCreate: number;
  variantsToUpdate: number;
  rowsWithErrors: number;
}

export interface BatchValidation {
  products: BatchProductDraft[];
  errors: BatchRowError[];
  warnings: string[];
  counts: BatchCounts;
}

export interface BatchValidationContext {
  /** Lower-cased SKU → owning product. */
  existingSkus: Map<string, { productId: string; productTitle: string; handle: string }>;
  /** Lower-cased handle → product id + title. */
  existingHandles: Map<string, { id: string; title: string }>;
  /** Barcode → owning product title. */
  existingBarcodes: Map<string, string>;
  /** Lower-cased full path ("men > tops > t-shirts") → category id. */
  categoriesByPath: Map<string, string>;
  /** Lower-cased location name → canonical name. */
  locationsByName: Map<string, string>;
  /** Lower-cased size chart name → chart id. */
  sizeChartsByName: Map<string, string>;
  onExisting: "update" | "skip" | "fail";
  createCategories: boolean;
}

const HANDLE_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function isHttpUrl(value: string): boolean {
  try {
    const u = new URL(value);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

function splitPipe(value: string): string[] {
  return value
    .split("|")
    .map((s) => s.trim())
    .filter((s) => s !== "");
}

/**
 * Validate every record and group rows into product drafts. Collects ALL
 * errors (never stops at the first) — each with row, column, value, rule
 * and fix. Product-level fields (title, status, brand, category, tags,
 * description, SEO, size chart, images) must be consistent across the
 * rows of one product; the first non-empty value wins and conflicts are
 * errors.
 */
export function validateBatchRecords(records: BatchRecord[], ctx: BatchValidationContext): BatchValidation {
  const errors: BatchRowError[] = [];
  const warnings: string[] = [];
  const err = (row: number, column: string, value: string, rule: string, fix: string) =>
    errors.push(batchError(row, column, value, rule, fix));

  // Group records by product_handle (file order preserved).
  const groups = new Map<string, BatchRecord[]>();
  const groupOrder: string[] = [];
  for (const rec of records) {
    const handle = (rec.values.product_handle ?? "").trim();
    if (!groups.has(handle)) {
      groups.set(handle, []);
      groupOrder.push(handle);
    }
    groups.get(handle)?.push(rec);
  }

  const seenSkuInFile = new Map<string, number>(); // lower sku → first row
  const seenBarcodeInFile = new Map<string, number>();
  const products: BatchProductDraft[] = [];

  for (const handle of groupOrder) {
    const rows = groups.get(handle) ?? [];
    const firstRow = rows[0].row;
    const productErrorsBefore = errors.length;

    // --- handle -------------------------------------------------------
    if (!handle) {
      for (const r of rows) err(r.row, "product_handle", "", "product_handle is required", "Fill in a handle, e.g. classic-cotton-tee.");
      continue;
    }
    if (!HANDLE_RE.test(handle)) {
      for (const r of rows) {
        err(r.row, "product_handle", handle, "Handle must be lowercase letters, numbers and hyphens only", "Rewrite the handle in lowercase with hyphens, e.g. classic-cotton-tee.");
      }
    }
    const existing = ctx.existingHandles.get(handle.toLowerCase()) ?? null;

    // --- product-level fields (first non-empty wins; conflicts error) -
    const pick = (column: string): { value: string; row: number } => {
      for (const r of rows) {
        const v = (r.values[column] ?? "").trim();
        if (v !== "") return { value: v, row: r.row };
      }
      return { value: "", row: firstRow };
    };
    const checkConsistent = (column: string) => {
      const seen = new Map<string, number>();
      for (const r of rows) {
        const v = (r.values[column] ?? "").trim();
        if (v === "") continue;
        if (!seen.has(v)) seen.set(v, r.row);
      }
      if (seen.size > 1) {
        const vals = [...seen.entries()];
        err(vals[1][1], column, vals[1][0], `${column} must be the same on every row of a product`, `Use "${vals[0][0]}" on every row of ${handle}.`);
      }
    };
    for (const col of ["title", "description", "status", "brand", "category_path", "tags", "size_chart_name", "seo_title", "seo_description", "image_urls", "image_alt"]) {
      checkConsistent(col);
    }

    const title = pick("title");
    if (title.value === "") {
      err(firstRow, "title", "", "title is required on the first row of a product", "Add a title of 3–150 characters.");
    } else if (title.value.length < 3 || title.value.length > 150) {
      err(title.row, "title", title.value, "Title must be 3–150 characters", "Shorten or lengthen the title to 3–150 characters.");
    }
    const statusRaw = pick("status").value.toLowerCase();
    const status: "draft" | "active" = statusRaw === "" ? "draft" : statusRaw === "active" ? "active" : "draft";
    if (statusRaw !== "" && statusRaw !== "draft" && statusRaw !== "active") {
      err(pick("status").row, "status", statusRaw, "status must be draft or active", "Use draft or active (blank means draft).");
    }
    const description = pick("description").value;
    const brand = pick("brand").value || null;

    // --- category ------------------------------------------------------
    const categoryPath = pick("category_path").value || null;
    let categoryId: string | null = null;
    let categoriesToCreate: string[] | null = null;
    if (categoryPath) {
      const segments = categoryPath.split(">").map((s) => s.trim()).filter((s) => s !== "");
      if (segments.length === 0) {
        err(pick("category_path").row, "category_path", categoryPath, "category_path must list at least one category", "Use e.g. Men > Tops > T-Shirts, or leave blank.");
      } else if (segments.length > 4) {
        err(pick("category_path").row, "category_path", categoryPath, "Categories are at most 4 levels deep", "Shorten the path to at most 4 levels.");
      } else {
        const key = segments.map((s) => s.toLowerCase()).join(" > ");
        categoryId = ctx.categoriesByPath.get(key) ?? null;
        if (!categoryId) {
          if (ctx.createCategories) categoriesToCreate = segments;
          else {
            err(pick("category_path").row, "category_path", categoryPath, `Category "${categoryPath}" does not exist`, "Create the category first, or turn on \"Create missing categories\".");
          }
        }
      }
    }

    // --- tags ----------------------------------------------------------
    const tagsRaw = pick("tags").value;
    let tags: string[] = [];
    if (tagsRaw) {
      tags = normalizeTags(tagsRaw.split(","));
      const tagError = validateTags(tags);
      if (tagError) err(pick("tags").row, "tags", tagsRaw, tagError, "Use at most 50 comma-separated tags.");
    }

    // --- size chart ----------------------------------------------------
    const sizeChartName = pick("size_chart_name").value || null;
    let sizeChartId: string | null = null;
    if (sizeChartName) {
      sizeChartId = ctx.sizeChartsByName.get(sizeChartName.toLowerCase()) ?? null;
      if (!sizeChartId) {
        err(pick("size_chart_name").row, "size_chart_name", sizeChartName, `No size chart named "${sizeChartName}" exists`, "Use the exact name of an existing size chart, or leave blank.");
      }
    }

    // --- SEO -----------------------------------------------------------
    const seoTitle = pick("seo_title").value || null;
    if (seoTitle && seoTitle.length > 70) {
      err(pick("seo_title").row, "seo_title", seoTitle, "SEO title must be at most 70 characters", "Shorten the SEO title to 70 characters.");
    }
    const seoDescription = pick("seo_description").value || null;
    if (seoDescription && seoDescription.length > 160) {
      err(pick("seo_description").row, "seo_description", seoDescription, "SEO description must be at most 160 characters", "Shorten the SEO description to 160 characters.");
    }

    // --- images --------------------------------------------------------
    const imageUrls = splitPipe(pick("image_urls").value);
    const imageAlts = splitPipe(pick("image_alt").value);
    if (imageUrls.length > BATCH_MAX_IMAGES_PER_PRODUCT) {
      err(pick("image_urls").row, "image_urls", pick("image_urls").value, `At most ${BATCH_MAX_IMAGES_PER_PRODUCT} images per product`, "Remove image URLs until at most 20 remain.");
    }
    for (const url of imageUrls) {
      if (!isHttpUrl(url)) {
        err(pick("image_urls").row, "image_urls", url, "Each image URL must start with http:// or https://", "Fix the URL or remove it.");
      }
    }
    if (imageAlts.length > 0 && imageAlts.length !== imageUrls.length) {
      err(pick("image_alt").row, "image_alt", pick("image_alt").value, "image_alt must list one alt text per image URL, in the same order", "Add one alt text per image URL, separated by |.");
    }

    // --- axes ----------------------------------------------------------
    const axisNames: string[] = [];
    for (let i = 1; i <= 3; i++) {
      const n = (rows[0].values[`option${i}_name`] ?? "").trim();
      if (n) axisNames.push(n);
    }
    // Names must match across all rows of the product.
    for (const r of rows.slice(1)) {
      for (let i = 1; i <= 3; i++) {
        const n = (r.values[`option${i}_name`] ?? "").trim();
        const expected = axisNames[i - 1] ?? "";
        if (n !== expected) {
          const expectedLabel = expected === "" ? "(blank)" : expected;
          err(r.row, `option${i}_name`, n, `option${i}_name must match across all rows of a product (expected "${expectedLabel}")`, `Use "${expected}" here, or fix the first row.`);
        }
      }
    }
    if (axisNames.length > 3) {
      err(firstRow, "option3_name", axisNames[3], "At most 3 option axes per product", "Remove the extra axis.");
    }
    const axesForCheck = axisNames.map((name) => {
      const seen = new Map<string, string>(); // lower value → first spelling
      const values: string[] = [];
      for (const r of rows) {
        const val = (r.values[`option${axisNames.indexOf(name) + 1}_value`] ?? "").trim();
        if (val === "") continue;
        const key = val.toLowerCase();
        const first = seen.get(key);
        if (first !== undefined) {
          // Same value on two rows is normal (M/Black and L/Black share
          // a colour) — but a different spelling that differs only by
          // case would create two near-identical option values.
          if (first !== val) {
            err(r.row, `option${axisNames.indexOf(name) + 1}_value`, val, `Option value "${val}" differs from "${first}" only by case`, `Use "${first}" on every row.`);
          }
          continue;
        }
        seen.set(key, val);
        values.push(val);
      }
      return { name, values };
    });
    const axisError = axisNames.length > 0 ? validateAxes(axesForCheck) : null;
    if (axisError) err(firstRow, "option1_name", axisNames.join(", "), axisError, "Fix the option values so no value repeats within an axis.");

    // --- variants ------------------------------------------------------
    const variants: BatchVariantDraft[] = [];
    const seenKeys = new Set<string>();
    for (const r of rows) {
      const v = r.values;
      const optionValues: Record<string, string> = {};
      let missingValue = false;
      axisNames.forEach((name, i) => {
        const val = (v[`option${i + 1}_value`] ?? "").trim();
        if (val === "") {
          missingValue = true;
          err(r.row, `option${i + 1}_value`, "", `option${i + 1}_value is required when the product has a ${name} axis`, `Fill in the ${name} value for this variant.`);
        } else optionValues[name] = val;
      });
      // Extra values without an axis.
      for (let i = axisNames.length + 1; i <= 3; i++) {
        const val = (v[`option${i}_value`] ?? "").trim();
        if (val !== "") {
          err(r.row, `option${i}_value`, val, `option${i}_value has no matching option${i}_name axis`, `Add option${i}_name on the first row, or remove this value.`);
        }
      }
      const variantKey = buildVariantKey(optionValues, axisNames);
      if (!missingValue) {
        if (seenKeys.has(variantKey)) {
          err(r.row, "option1_value", variantKey, "Two rows have the same variant combination", "Change one row's option values so each combination is unique.");
        }
        seenKeys.add(variantKey);
      }

      const sku = (v.sku ?? "").trim();
      // A blank SKU is not an error: the parse step generates one
      // (RH-TSH-0001 style) and records it on the draft. Only a
      // present-but-invalid or duplicate SKU errors here.
      if (sku !== "") {
        const skuError = validateSku(sku);
        if (skuError) err(r.row, "sku", sku, skuError, "Use letters, numbers, hyphens and underscores only.");
        const lower = sku.toLowerCase();
        const firstSeen = seenSkuInFile.get(lower);
        if (firstSeen !== undefined && firstSeen !== r.row) {
          err(r.row, "sku", sku, `SKU "${sku}" is used twice in this file (first on row ${firstSeen})`, "Give each variant its own SKU.");
        } else seenSkuInFile.set(lower, r.row);
        const inDb = ctx.existingSkus.get(lower);
        if (inDb && (!existing || inDb.productId !== existing.id)) {
          err(r.row, "sku", sku, `SKU "${sku}" is already used by product "${inDb.productTitle}"`, "Use a different SKU, or put the variant under the product that owns it.");
        }
      }

      const priceRaw = (v.price ?? "").trim();
      let pricePaisa = 0;
      if (priceRaw === "") {
        err(r.row, "price", "", "price is required per variant row", "Fill in a price, e.g. 1250.00.");
      } else {
        const parsed = parsePriceToPaisa(priceRaw);
        if ("error" in parsed) err(r.row, "price", priceRaw, parsed.error, "Enter a price above 0 with at most 2 decimal places.");
        else {
          pricePaisa = parsed.paisa;
          const priceError = validatePrice(pricePaisa);
          if (priceError) err(r.row, "price", priceRaw, priceError, "Enter a price above 0 and at most 10,000,000 BDT.");
        }
      }
      let compareAtPaisa: number | null = null;
      const compareRaw = (v.compare_at_price ?? "").trim();
      if (compareRaw !== "") {
        const parsed = parsePriceToPaisa(compareRaw);
        if ("error" in parsed) err(r.row, "compare_at_price", compareRaw, parsed.error, "Enter a price with at most 2 decimal places, or leave blank.");
        else {
          compareAtPaisa = parsed.paisa;
          const cmpError = validateCompareAt(pricePaisa, compareAtPaisa);
          if (cmpError) err(r.row, "compare_at_price", compareRaw, cmpError, "Set compare-at price greater than or equal to the price.");
        }
      }

      const stockRaw = (v.stock ?? "").trim();
      let stock = 0;
      if (stockRaw !== "") {
        if (!/^\d+$/.test(stockRaw)) err(r.row, "stock", stockRaw, "stock must be a whole number", "Enter a whole number from 0 to 1,000,000.");
        else {
          stock = Number(stockRaw);
          if (stock > 1_000_000) err(r.row, "stock", stockRaw, "stock must be at most 1,000,000", "Enter a stock count from 0 to 1,000,000.");
        }
      }
      const locationRaw = (v.location ?? "").trim();
      let location: string | null = null;
      if (locationRaw !== "") {
        location = ctx.locationsByName.get(locationRaw.toLowerCase()) ?? null;
        if (!location) {
          err(r.row, "location", locationRaw, `No location named "${locationRaw}" exists`, "Use an existing location name, or leave blank for the default location.");
        }
      }
      const barcode = (v.barcode ?? "").trim() || null;
      if (barcode) {
        const bcError = validateBarcode(barcode);
        if (bcError) err(r.row, "barcode", barcode, bcError, "Use a valid EAN-13, UPC-A or Code 128 barcode, or leave blank.");
        const lowerBc = barcode.toLowerCase();
        const firstSeenBc = seenBarcodeInFile.get(lowerBc);
        if (firstSeenBc !== undefined && firstSeenBc !== r.row) {
          err(r.row, "barcode", barcode, `Barcode "${barcode}" is used twice in this file (first on row ${firstSeenBc})`, "Give each variant its own barcode, or leave blank.");
        } else seenBarcodeInFile.set(lowerBc, r.row);
        const inDbBc = ctx.existingBarcodes.get(barcode);
        if (inDbBc && (!existing || inDbBc !== existing.title)) {
          err(r.row, "barcode", barcode, `Barcode "${barcode}" is already used by product "${inDbBc}"`, "Use a different barcode, or leave blank.");
        }
      }
      const weightRaw = (v.weight_grams ?? "").trim();
      let weightGrams = 0;
      if (weightRaw === "") {
        err(r.row, "weight_grams", "", "weight_grams is required per variant row", "Fill in the weight in grams.");
      } else if (!/^\d+$/.test(weightRaw)) {
        err(r.row, "weight_grams", weightRaw, "weight_grams must be a whole number of grams", "Enter a whole number from 1 to 50,000.");
      } else {
        weightGrams = Number(weightRaw);
        if (weightGrams < 1 || weightGrams > 50_000) {
          err(r.row, "weight_grams", weightRaw, "weight_grams must be between 1 and 50,000", "Enter a weight from 1 to 50,000 grams.");
        }
      }

      variants.push({
        row: r.row,
        optionValues,
        variantKey,
        sku,
        skuGenerated: sku === "",
        pricePaisa,
        compareAtPaisa,
        stock,
        location,
        barcode,
        weightGrams,
        action: sku !== "" && ctx.existingSkus.has(sku.toLowerCase()) ? "update" : "create",
      });
    }
    if (variants.length > DEFAULT_VARIANT_LIMIT) {
      err(firstRow, "sku", "", `At most ${DEFAULT_VARIANT_LIMIT} variants per product`, `Split ${handle} across two products, or remove variants.`);
    }

    // --- action --------------------------------------------------------
    let action: BatchProductDraft["action"] = existing ? "update" : "create";
    if (existing) {
      if (ctx.onExisting === "skip") action = "skip";
      else if (ctx.onExisting === "fail") {
        action = "fail";
        for (const r of rows) {
          err(r.row, "product_handle", handle, `Product "${existing.title}" already exists`, "Change the handle, or set \"When a product exists\" to Update or Skip.");
        }
      }
    }
    const hasProductErrors = errors.length > productErrorsBefore;

    // Build optionValues (axis → ordered unique values) for the catalogue service.
    const optionValues: Record<string, Array<{ value: string; order: number }>> = {};
    axisNames.forEach((name) => {
      const seen = new Map<string, number>();
      for (const variant of variants) {
        const val = variant.optionValues[name];
        if (val && !seen.has(val)) seen.set(val, seen.size);
      }
      optionValues[name] = [...seen.entries()].map(([value, order]) => ({ value, order }));
    });

    products.push({
      handle,
      rows: rows.map((r) => r.row),
      title: title.value,
      description,
      status,
      brand,
      categoryPath,
      categoryId,
      categoriesToCreate,
      tags,
      optionNames: axisNames,
      optionValues,
      sizeChartName,
      sizeChartId,
      seoTitle,
      seoDescription,
      imageUrls,
      imageAlts,
      variants,
      action,
      existingProductId: existing?.id ?? null,
    });
    if (hasProductErrors && action === "skip") {
      // A skipped product still shows its row errors in the preview.
    }
  }

  const rowsWithErrors = new Set(errors.map((e) => e.row)).size;
  const counts: BatchCounts = {
    totalRows: records.length,
    totalProducts: products.length,
    productsToCreate: products.filter((p) => p.action === "create").length,
    productsToUpdate: products.filter((p) => p.action === "update").length,
    productsToSkip: products.filter((p) => p.action === "skip").length,
    productsToFail: products.filter((p) => p.action === "fail").length,
    variantsToCreate: products.flatMap((p) => p.variants).filter((v) => v.action === "create").length,
    variantsToUpdate: products.flatMap((p) => p.variants).filter((v) => v.action === "update").length,
    rowsWithErrors,
  };
  return { products, errors, warnings, counts };
}

/* ------------------------------------------------------------------ */
/* Template + error report                                             */
/* ------------------------------------------------------------------ */

function csvEscape(value: string): string {
  if (/[",\n\r]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

export function buildBatchTemplateCsv(): string {
  const header = BATCH_HEADER.join(",");
  const rows = [
    ["classic-cotton-tee", "Classic Cotton Tee", "Soft combed cotton tee, regular fit.", "draft", "Rarehaul", "Men > Tops > T-Shirts", "cotton,new", "Size", "Colour", "", "M", "Black", "", "TEE-BLK-M", "1250.00", "1490.00", "10", "", "", "180", "https://example.com/images/tee-black.jpg", "Classic Cotton Tee in black", "", "", ""],
    ["classic-cotton-tee", "", "", "", "", "", "", "Size", "Colour", "", "L", "Black", "", "TEE-BLK-L", "1250.00", "1490.00", "8", "", "", "180", "", "", "", "", ""],
    ["linen-kurta", "Linen Kurta", "Breathable linen kurta for summer.", "draft", "Rarehaul", "Men > Ethnic > Kurtas", "linen,summer", "Size", "", "", "M", "", "", "KUR-LIN-M", "2450.00", "", "5", "", "", "320", "https://example.com/images/kurta.jpg", "Linen Kurta", "Men's Tops", "", ""],
  ];
  return [header, ...rows.map((r) => r.map(csvEscape).join(","))].join("\n") + "\n";
}

/**
 * Error report CSV: the original rows plus one extra `error` column
 * listing every error for that row (spec §6.2).
 */
export function buildBatchErrorCsv(records: BatchRecord[], errors: BatchRowError[], header: string[]): string {
  const byRow = new Map<number, BatchRowError[]>();
  for (const e of errors) {
    const list = byRow.get(e.row) ?? [];
    list.push(e);
    byRow.set(e.row, list);
  }
  const lines = [[...header, "error"].map(csvEscape).join(",")];
  for (const rec of records) {
    const rowErrors = byRow.get(rec.row) ?? [];
    const text = rowErrors.map((e) => `${e.column}: ${e.rule} (found "${e.value}"). Fix: ${e.fix}`).join(" | ");
    lines.push([...header.map((h) => rec.values[h] ?? ""), text].map(csvEscape).join(","));
  }
  return lines.join("\n") + "\n";
}

/* ------------------------------------------------------------------ */
/* Batch image upload — file-name matching                             */
/* ------------------------------------------------------------------ */

/**
 * Batch image upload (Phase 5 addition): the file's name stem (filename
 * without extension) is matched against variant SKUs first, then product
 * handles. Matching is exact and case-insensitive. A stem that matches
 * neither is unmatched, with the reason shown.
 */
export interface ImageMatchTarget {
  type: "variant" | "product";
  sku?: string;
  variantId?: string;
  handle?: string;
  productId: string;
  productTitle: string;
}

export interface ImageMatch {
  fileName: string;
  stem: string;
  match: ImageMatchTarget | null;
  /** Why the file is unmatched (null when matched). */
  reason: string | null;
}

export function imageFileStem(fileName: string): string {
  const base = fileName.split("/").pop() ?? fileName;
  const dot = base.lastIndexOf(".");
  return (dot > 0 ? base.slice(0, dot) : base).trim();
}

export function matchBatchImageFiles(
  fileNames: string[],
  skus: Map<string, { variantId: string; productId: string; productTitle: string; sku: string }>,
  handles: Map<string, { productId: string; title: string; handle: string }>,
): ImageMatch[] {
  return fileNames.map((fileName) => {
    const stem = imageFileStem(fileName);
    if (stem === "") {
      return { fileName, stem, match: null, reason: "The file name is empty." };
    }
    const key = stem.toLowerCase();
    const bySku = skus.get(key);
    if (bySku) {
      return {
        fileName,
        stem,
        match: { type: "variant", sku: bySku.sku, variantId: bySku.variantId, productId: bySku.productId, productTitle: bySku.productTitle },
        reason: null,
      };
    }
    const byHandle = handles.get(key);
    if (byHandle) {
      return {
        fileName,
        stem,
        match: { type: "product", handle: byHandle.handle, productId: byHandle.productId, productTitle: byHandle.title },
        reason: null,
      };
    }
    return { fileName, stem, match: null, reason: `No variant SKU or product handle matches "${stem}".` };
  });
}
