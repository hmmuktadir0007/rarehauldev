import { describe, expect, it } from "vitest";
import {
  imageResolutionWarning, normalizeTags, productInputSchema, validateImageUpload,
  validatePublishable, validateTags, variantInputSchema,
} from "../src/validation.js";

describe("product validation (spec §6.1)", () => {
  const valid = {
    title: "Classic Cotton Tee", handle: "classic-cotton-tee", status: "draft" as const,
  };
  it("accepts a valid product", () => { expect(productInputSchema.safeParse(valid).success).toBe(true); });
  it("title must be 3-150 chars", () => {
    expect(productInputSchema.safeParse({ ...valid, title: "ab" }).success).toBe(false);
    expect(productInputSchema.safeParse({ ...valid, title: "a".repeat(151) }).success).toBe(false);
  });
  it("SEO fields have live counters' limits", () => {
    expect(productInputSchema.safeParse({ ...valid, seoTitle: "x".repeat(71) }).success).toBe(false);
    expect(productInputSchema.safeParse({ ...valid, seoDescription: "x".repeat(161) }).success).toBe(false);
  });
  it("tags are normalised lowercase, deduped, capped", () => {
    expect(normalizeTags([" Sale ", "SALE", "New", ""])).toEqual(["sale", "new"]);
    expect(validateTags(Array.from({ length: 51 }, (_, i) => `t${i}`))).toMatch(/At most 50/);
    expect(validateTags(["x".repeat(41)])).toMatch(/longer than 40/);
  });
});

describe("variant validation", () => {
  const valid = {
    sku: "TEE-M-BLACK", pricePaisa: 125000, weightGrams: 180, stock: 10,
    optionValues: { Size: "M", Colour: "Black" },
  };
  it("accepts a valid variant", () => { expect(variantInputSchema.safeParse(valid).success).toBe(true); });
  it("every variant needs SKU, price, weight", () => {
    expect(variantInputSchema.safeParse({ ...valid, sku: "bad sku!" }).success).toBe(false);
    expect(variantInputSchema.safeParse({ ...valid, pricePaisa: 0 }).success).toBe(false);
    expect(variantInputSchema.safeParse({ ...valid, weightGrams: 0 }).success).toBe(false);
    expect(variantInputSchema.safeParse({ ...valid, weightGrams: 50001 }).success).toBe(false);
    expect(variantInputSchema.safeParse({ ...valid, stock: -1 }).success).toBe(false);
    expect(variantInputSchema.safeParse({ ...valid, stock: 1000001 }).success).toBe(false);
  });
  it("compare-at below price is rejected", () => {
    expect(variantInputSchema.safeParse({ ...valid, compareAtPaisa: 100000 }).success).toBe(false);
    expect(variantInputSchema.safeParse({ ...valid, compareAtPaisa: 150000 }).success).toBe(true);
  });
  it("per-variant dimensions are optional, 0.1–300 cm (Phase 8)", () => {
    expect(variantInputSchema.safeParse({ ...valid, lengthCm: 30, widthCm: 22.5, heightCm: 2 }).success).toBe(true);
    expect(variantInputSchema.safeParse({ ...valid, lengthCm: null }).success).toBe(true);
    expect(variantInputSchema.safeParse({ ...valid, lengthCm: 0 }).success).toBe(false);
    expect(variantInputSchema.safeParse({ ...valid, widthCm: 301 }).success).toBe(false);
    expect(variantInputSchema.safeParse({ ...valid, heightCm: -5 }).success).toBe(false);
  });
});

describe("publishable check", () => {
  it("blocks publish without images or active variants, with named reasons", () => {
    const errs = validatePublishable({ imageCount: 0, variants: [{ status: "archived", sku: "X-1", pricePaisa: 100, weightGrams: 10 }] });
    expect(errs.length).toBe(2);
    expect(errs[0]).toMatch(/At least one image/);
    expect(errs[1]).toMatch(/At least one variant must be Active/);
  });
  it("passes a well-formed product", () => {
    expect(validatePublishable({ imageCount: 1, variants: [{ status: "active", sku: "X-1", pricePaisa: 100, weightGrams: 10 }] })).toEqual([]);
  });
});

describe("image upload validation", () => {
  const base = { contentType: "image/jpeg", bytes: 1000, width: 1200, height: 1200, existingCount: 0 };
  it("accepts JPG/PNG/WebP/AVIF, rejects the rest", () => {
    expect(validateImageUpload(base)).toBeNull();
    expect(validateImageUpload({ ...base, contentType: "image/gif" })).toMatch(/not a valid image/);
    expect(validateImageUpload({ ...base, contentType: "application/pdf" })).toMatch(/not a valid image/);
  });
  it("enforces 10 MB, 20 images, 800x800 minimum", () => {
    expect(validateImageUpload({ ...base, bytes: 11 * 1024 * 1024 })).toMatch(/at most 10 MB/);
    expect(validateImageUpload({ ...base, existingCount: 20 })).toMatch(/At most 20 images/);
    expect(validateImageUpload({ ...base, width: 799, height: 900 })).toMatch(/800 x 800/);
  });
  it("warns below 1200 px on the longest side", () => {
    expect(imageResolutionWarning(1000, 1000)).toMatch(/below 1200 px/);
    expect(imageResolutionWarning(1200, 900)).toBeNull();
  });
});
