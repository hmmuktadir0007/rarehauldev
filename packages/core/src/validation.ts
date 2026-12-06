/**
 * Product / catalogue validation — spec §6.1. Enforced on the server;
 * the admin UI mirrors these messages. Uses Zod for schema validation.
 */
import { z } from "zod";
import { validateBarcode, validateSku } from "./sku";
import { validateCompareAt, validatePrice } from "./pricing";
import { validateHandle } from "./slug";

export const MAX_TAGS = 50;
export const MAX_TAG_LENGTH = 40;
export const MAX_TITLE_LENGTH = 150;
export const MIN_TITLE_LENGTH = 3;
export const MAX_DESCRIPTION_LENGTH = 10000;
export const MAX_IMAGES_PER_PRODUCT = 20;
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB
export const ACCEPTED_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp", "image/avif"] as const;
export const MAX_STOCK = 1_000_000;
export const MAX_WEIGHT_GRAMS = 50_000;

/** Tags: normalised to lowercase, trimmed, deduped. */
export function normalizeTags(tags: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const tag of tags) {
    const t = tag.trim().toLowerCase();
    if (!t || seen.has(t)) continue;
    seen.add(t);
    out.push(t);
  }
  return out;
}

export function validateTags(tags: string[]): string | null {
  if (tags.length > MAX_TAGS) return `At most ${MAX_TAGS} tags allowed`;
  for (const tag of tags) {
    if (tag.trim().length > MAX_TAG_LENGTH) return `Tag "${tag}" is longer than ${MAX_TAG_LENGTH} characters`;
  }
  return null;
}

export const productTitleSchema = z
  .string()
  .trim()
  .min(MIN_TITLE_LENGTH, `Title must be at least ${MIN_TITLE_LENGTH} characters`)
  .max(MAX_TITLE_LENGTH, `Title must be at most ${MAX_TITLE_LENGTH} characters`);

export const productInputSchema = z.object({
  title: productTitleSchema,
  description: z.string().max(MAX_DESCRIPTION_LENGTH).optional().default(""),
  handle: z.string().refine((h) => validateHandle(h) === null, { message: "Invalid handle" }),
  status: z.enum(["draft", "active", "archived"]),
  brand: z.string().max(100).optional(),
  vendor: z.string().max(100).optional(),
  categoryId: z.string().uuid().optional(),
  productType: z.string().max(100).optional(),
  tags: z.array(z.string()).max(MAX_TAGS).default([]),
  gender: z.enum(["men", "women", "unisex", "kids"]).optional(),
  seoTitle: z.string().max(70, "SEO title must be at most 70 characters").optional(),
  seoDescription: z.string().max(160, "SEO description must be at most 160 characters").optional(),
  sizeChartId: z.string().uuid().optional(),
});

export type ProductInput = z.infer<typeof productInputSchema>;

export const variantInputSchema = z
  .object({
    sku: z.string().refine((s) => validateSku(s) === null, { message: "Invalid SKU" }),
    pricePaisa: z.number().int().refine((p) => validatePrice(p) === null, { message: "Invalid price" }),
    compareAtPaisa: z.number().int().nullable().optional(),
    barcode: z
      .string()
      .nullable()
      .optional()
      .refine((b) => validateBarcode(b ?? undefined) === null, { message: "Invalid barcode" }),
    weightGrams: z.number().int().min(1).max(MAX_WEIGHT_GRAMS),
    /** Per-variant dimensions in cm (Phase 8, §5.1): optional, 0.1–300 cm. */
    lengthCm: z.number().min(0.1).max(300).nullable().optional(),
    widthCm: z.number().min(0.1).max(300).nullable().optional(),
    heightCm: z.number().min(0.1).max(300).nullable().optional(),
    stock: z.number().int().min(0).max(MAX_STOCK),
    optionValues: z.record(z.string(), z.string()),
    status: z.enum(["active", "archived"]).default("active"),
  })
  .refine(
    (v) => validateCompareAt(v.pricePaisa, v.compareAtPaisa ?? null) === null,
    { message: "Compare-at price must be greater than or equal to the price", path: ["compareAtPaisa"] }
  );

export type VariantInput = z.infer<typeof variantInputSchema>;

/** Cross-field product publish check (spec §6.1): images + >=1 active variant. */
export function validatePublishable(input: {
  imageCount: number;
  variants: Array<{ status: string; sku: string; pricePaisa: number; weightGrams: number }>;
}): string[] {
  const errors: string[] = [];
  if (input.imageCount < 1) errors.push("At least one image is required before the product can be set to Active");
  if (!input.variants.some((v) => v.status === "active")) {
    errors.push("At least one variant must be Active to publish");
  }
  for (const v of input.variants) {
    if (validateSku(v.sku) !== null) errors.push(`Variant ${v.sku || "(no SKU)"}: ${validateSku(v.sku)}`);
    if (validatePrice(v.pricePaisa) !== null) errors.push(`Variant ${v.sku}: ${validatePrice(v.pricePaisa)}`);
    if (!Number.isInteger(v.weightGrams) || v.weightGrams < 1 || v.weightGrams > MAX_WEIGHT_GRAMS) {
      errors.push(`Variant ${v.sku}: weight must be between 1 and ${MAX_WEIGHT_GRAMS} grams`);
    }
  }
  return errors;
}

/** Image upload validation (content type is sniffed server-side in Phase 2). */
export function validateImageUpload(input: {
  contentType: string;
  bytes: number;
  width: number;
  height: number;
  existingCount: number;
}): string | null {
  if (!ACCEPTED_IMAGE_TYPES.includes(input.contentType as (typeof ACCEPTED_IMAGE_TYPES)[number])) {
    return "This file is not a valid image.";
  }
  if (input.bytes > MAX_IMAGE_BYTES) return "Image must be at most 10 MB";
  if (input.existingCount >= MAX_IMAGES_PER_PRODUCT) return `At most ${MAX_IMAGES_PER_PRODUCT} images per product`;
  if (input.width < 800 || input.height < 800) return "Image must be at least 800 x 800 px";
  return null;
}

/** Warning (not error) when the longest side is below 1200 px. */
export function imageResolutionWarning(width: number, height: number): string | null {
  if (Math.max(width, height) < 1200) {
    return "Image resolution is below 1200 px on the longest side; quality may suffer on large screens";
  }
  return null;
}
