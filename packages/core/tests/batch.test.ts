/**
 * Batch upload — spec §6.2. Pure-logic tests: text parsing (BOM,
 * delimiter, encoding), column checks, row validation (every rule),
 * grouping, counts, template and error-report CSV.
 */
import { describe, it, expect } from "vitest";
import {
  BATCH_COLUMNS,
  BATCH_HEADER,
  BATCH_MAX_ROWS,
  buildBatchErrorCsv,
  buildBatchTemplateCsv,
  parseBatchText,
  parsePriceToPaisa,
  rowsToRecords,
  validateBatchRecords,
  type BatchRecord,
  type BatchValidationContext,
} from "../src/batch";

function ctx(overrides: Partial<BatchValidationContext> = {}): BatchValidationContext {
  return {
    existingSkus: new Map(),
    existingHandles: new Map(),
    existingBarcodes: new Map(),
    categoriesByPath: new Map([["men > tops > t-shirts", "cat-1"]]),
    locationsByName: new Map([["main warehouse", "Main Warehouse"]]),
    sizeChartsByName: new Map([["men's tops", "chart-1"]]),
    onExisting: "update",
    createCategories: true,
    ...overrides,
  };
}

function records(rows: Array<Record<string, string>>): BatchRecord[] {
  return rows.map((values, i) => ({ row: i + 2, values }));
}

function validRow(overrides: Record<string, string> = {}): Record<string, string> {
  return {
    product_handle: "classic-cotton-tee",
    title: "Classic Cotton Tee",
    description: "Soft tee.",
    status: "draft",
    brand: "Rarehaul",
    category_path: "Men > Tops > T-Shirts",
    tags: "cotton,new",
    option1_name: "Size",
    option2_name: "Colour",
    option3_name: "",
    option1_value: "M",
    option2_value: "Black",
    option3_value: "",
    sku: "TEE-BLK-M",
    price: "1250.00",
    compare_at_price: "1490.00",
    stock: "10",
    location: "",
    barcode: "",
    weight_grams: "180",
    image_urls: "",
    image_alt: "",
    size_chart_name: "",
    seo_title: "",
    seo_description: "",
    ...overrides,
  };
}

describe("parseBatchText", () => {
  it("strips a UTF-8 BOM and parses the header", () => {
    const buf = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("product_handle,title\ntee,Classic Tee\n")]);
    const parsed = parseBatchText(buf);
    expect(parsed.error).toBeUndefined();
    expect(parsed.rows[0][0]).toBe("product_handle");
  });

  it("rejects non-UTF-8 bytes with a clear message", () => {
    const parsed = parseBatchText(Buffer.from([0xff, 0xfe, 0xfd, 0x41]));
    expect(parsed.error).toMatch(/UTF-8/);
  });

  it("detects a semicolon delimiter", () => {
    const parsed = parseBatchText(Buffer.from("product_handle;title;sku\ntee;Tee;SKU-1\n"));
    expect(parsed.delimiter).toBe(";");
    expect(parsed.rows[0]).toEqual(["product_handle", "title", "sku"]);
  });

  it("reports an empty file", () => {
    expect(parseBatchText(Buffer.from("  \n")).error).toMatch(/empty/);
  });
});

describe("rowsToRecords", () => {
  it("lists missing required columns", () => {
    const { missingColumns } = rowsToRecords([["product_handle", "title"], ["tee", "Tee"]]);
    expect(missingColumns).toEqual(["sku", "price", "weight_grams"]);
  });

  it("maps rows to records with 1-based file row numbers", () => {
    const { records: recs, missingColumns } = rowsToRecords([
      ["product_handle", "title", "sku", "price", "weight_grams"],
      ["tee", "Tee", "SKU-1", "10.00", "100"],
    ]);
    expect(missingColumns).toEqual([]);
    expect(recs[0].row).toBe(2);
    expect(recs[0].values.sku).toBe("SKU-1");
  });
});

describe("parsePriceToPaisa", () => {
  it("parses decimals to integer paisa", () => {
    expect(parsePriceToPaisa("1250.00")).toEqual({ paisa: 125000 });
    expect(parsePriceToPaisa("1250.5")).toEqual({ paisa: 125050 });
    expect(parsePriceToPaisa("99")).toEqual({ paisa: 9900 });
  });
  it("rejects bad prices", () => {
    expect(parsePriceToPaisa("12.345")).toHaveProperty("error");
    expect(parsePriceToPaisa("0")).toHaveProperty("error");
    expect(parsePriceToPaisa("-5")).toHaveProperty("error");
    expect(parsePriceToPaisa("abc")).toHaveProperty("error");
    expect(parsePriceToPaisa("10000001")).toHaveProperty("error");
  });
  it("accepts a comma thousands separator and normalises it (§15)", () => {
    expect(parsePriceToPaisa("1,250")).toEqual({ paisa: 125000 });
    expect(parsePriceToPaisa("1,250.50")).toEqual({ paisa: 125050 });
    expect(parsePriceToPaisa("12,50")).toHaveProperty("error");
    expect(parsePriceToPaisa("1,25,0")).toHaveProperty("error");
  });
});

describe("validateBatchRecords", () => {
  it("accepts a valid two-variant product and counts it", () => {
    const result = validateBatchRecords(
      records([validRow(), validRow({ option1_value: "L", sku: "TEE-BLK-L", stock: "8" })]),
      ctx(),
    );
    expect(result.errors).toEqual([]);
    expect(result.counts.totalProducts).toBe(1);
    expect(result.counts.productsToCreate).toBe(1);
    expect(result.counts.variantsToCreate).toBe(2);
    const product = result.products[0];
    expect(product.variants[0].pricePaisa).toBe(125000);
    expect(product.variants[0].compareAtPaisa).toBe(149000);
    expect(product.categoryId).toBe("cat-1");
    expect(product.optionValues.Size.map((v) => v.value)).toEqual(["M", "L"]);
  });

  it("accepts a blank SKU: the parse step generates one instead of erroring", () => {
    const result = validateBatchRecords(
      records([validRow({ sku: "" }), validRow({ option1_value: "L", sku: "" })]),
      ctx(),
    );
    expect(result.errors).toEqual([]);
    expect(result.counts.variantsToCreate).toBe(2);
    const [v1, v2] = result.products[0].variants;
    expect(v1.sku).toBe("");
    expect(v1.skuGenerated).toBe(true);
    expect(v1.action).toBe("create");
    expect(v2.skuGenerated).toBe(true);
  });

  it("collects every row error instead of stopping at the first", () => {
    const result = validateBatchRecords(
      records([
        validRow({ price: "abc", weight_grams: "", stock: "1.5", sku: "BAD SKU!" }),
        validRow({ option1_value: "L", sku: "TEE-BLK-L", price: "-3", barcode: "123" }),
      ]),
      ctx(),
    );
    const columns = result.errors.map((e) => e.column);
    expect(columns).toContain("sku");
    expect(columns).toContain("price");
    expect(columns).toContain("weight_grams");
    expect(columns).toContain("stock");
    expect(columns).toContain("barcode");
    expect(result.errors.length).toBeGreaterThanOrEqual(5);
    for (const e of result.errors) {
      expect(e.row).toBeGreaterThan(1);
      expect(e.rule).toBeTruthy();
      expect(e.fix).toBeTruthy();
    }
    expect(result.counts.rowsWithErrors).toBe(2);
  });

  it("rejects a bad handle and a short title", () => {
    const result = validateBatchRecords(
      records([validRow({ product_handle: "Classic_Tee", title: "Te" })]),
      ctx(),
    );
    expect(result.errors.some((e) => e.column === "product_handle")).toBe(true);
    expect(result.errors.some((e) => e.column === "title")).toBe(true);
  });

  it("errors when option names differ across rows of a product", () => {
    const result = validateBatchRecords(
      records([validRow(), validRow({ option1_name: "Chest", option1_value: "L", sku: "TEE-BLK-L" })]),
      ctx(),
    );
    expect(result.errors.some((e) => e.column === "option1_name")).toBe(true);
  });

  it("errors on a duplicate variant combination and a duplicate SKU in the file", () => {
    const result = validateBatchRecords(
      records([validRow(), validRow({ sku: "TEE-BLK-M" })]),
      ctx(),
    );
    expect(result.errors.some((e) => e.rule.includes("same variant combination"))).toBe(true);
    expect(result.errors.some((e) => e.rule.includes("used twice in this file"))).toBe(true);
  });

  it("errors when a SKU already belongs to another product", () => {
    const result = validateBatchRecords(records([validRow()]), ctx({
      existingSkus: new Map([["tee-blk-m", { productId: "prod-other", productTitle: "Other Tee", handle: "other-tee" }]]),
    }));
    expect(result.errors.some((e) => e.column === "sku" && e.rule.includes("Other Tee"))).toBe(true);
  });

  it("matches an existing handle as an update, and honours skip/fail", () => {
    const existing = ctx({
      existingHandles: new Map([["classic-cotton-tee", { id: "prod-1", title: "Classic Cotton Tee" }]]),
      existingSkus: new Map([["tee-blk-m", { productId: "prod-1", productTitle: "Classic Cotton Tee", handle: "classic-cotton-tee" }]]),
    });
    const updated = validateBatchRecords(records([validRow()]), existing);
    expect(updated.products[0].action).toBe("update");
    expect(updated.products[0].variants[0].action).toBe("update");
    expect(updated.counts.productsToUpdate).toBe(1);
    expect(updated.counts.variantsToUpdate).toBe(1);

    const skipped = validateBatchRecords(records([validRow()]), { ...existing, onExisting: "skip" });
    expect(skipped.products[0].action).toBe("skip");
    expect(skipped.counts.productsToSkip).toBe(1);

    const failed = validateBatchRecords(records([validRow()]), { ...existing, onExisting: "fail" });
    expect(failed.products[0].action).toBe("fail");
    expect(failed.errors.some((e) => e.rule.includes("already exists"))).toBe(true);
  });

  it("errors on an unknown category when creation is off, and plans creation when on", () => {
    const off = validateBatchRecords(records([validRow({ category_path: "Men > New > Stuff" })]), ctx({ createCategories: false }));
    expect(off.errors.some((e) => e.column === "category_path")).toBe(true);
    const on = validateBatchRecords(records([validRow({ category_path: "Men > New > Stuff" })]), ctx({ createCategories: true }));
    expect(on.errors).toEqual([]);
    expect(on.products[0].categoriesToCreate).toEqual(["Men", "New", "Stuff"]);
  });

  it("errors on an unknown location and size chart", () => {
    const result = validateBatchRecords(
      records([validRow({ location: "Nowhere", size_chart_name: "Nope" })]),
      ctx(),
    );
    expect(result.errors.some((e) => e.column === "location")).toBe(true);
    expect(result.errors.some((e) => e.column === "size_chart_name")).toBe(true);
  });

  it("errors when image_alt count does not match image_urls, and on too many images", () => {
    const many = Array.from({ length: 21 }, (_, i) => `https://example.com/${i}.jpg`).join("|");
    const result = validateBatchRecords(
      records([validRow({ image_urls: many, image_alt: "one" })]),
      ctx(),
    );
    expect(result.errors.some((e) => e.column === "image_urls" && e.rule.includes("20"))).toBe(true);
    expect(result.errors.some((e) => e.column === "image_alt")).toBe(true);
  });

  it("errors on compare-at below price and on bad SEO lengths", () => {
    const result = validateBatchRecords(
      records([validRow({ compare_at_price: "100.00", seo_title: "x".repeat(71), seo_description: "y".repeat(161) })]),
      ctx(),
    );
    expect(result.errors.some((e) => e.column === "compare_at_price")).toBe(true);
    expect(result.errors.some((e) => e.column === "seo_title")).toBe(true);
    expect(result.errors.some((e) => e.column === "seo_description")).toBe(true);
  });

  it("flags a product whose rows disagree on a product-level field", () => {
    const result = validateBatchRecords(
      records([validRow(), validRow({ option1_value: "L", sku: "TEE-BLK-L", status: "active" })]),
      ctx(),
    );
    expect(result.errors.some((e) => e.column === "status" && e.rule.includes("same on every row"))).toBe(true);
  });
});

describe("template + error report", () => {
  it("builds a template CSV with the exact header and example rows", () => {
    const csv = buildBatchTemplateCsv();
    const lines = csv.trim().split("\n");
    expect(lines[0]).toBe(BATCH_HEADER.join(","));
    expect(lines.length).toBe(4); // header + 3 example rows
    expect(BATCH_COLUMNS.length).toBeGreaterThan(20);
    // The template itself must validate cleanly.
    const parsed = parseBatchText(Buffer.from(csv));
    expect(parsed.error).toBeUndefined();
    const { records: recs } = rowsToRecords(parsed.rows);
    const result = validateBatchRecords(recs, ctx({
      categoriesByPath: new Map([
        ["men > tops > t-shirts", "cat-1"],
        ["men > ethnic > kurtas", "cat-2"],
      ]),
      sizeChartsByName: new Map([["men's tops", "chart-1"]]),
    }));
    expect(result.errors).toEqual([]);
    expect(result.counts.totalProducts).toBe(2);
  });

  it("builds an error CSV with one extra error column", () => {
    const recs = records([validRow({ price: "abc" })]);
    const result = validateBatchRecords(recs, ctx());
    const csv = buildBatchErrorCsv(recs, result.errors, BATCH_HEADER);
    const lines = csv.trim().split("\n");
    expect(lines[0].endsWith(",error")).toBe(true);
    expect(lines[1]).toContain("price");
    expect(lines[1]).toContain("Fix:");
  });

  it("caps rows at the spec limit", () => {
    expect(BATCH_MAX_ROWS).toBe(5000);
  });
});
