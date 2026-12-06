/**
 * Image processing pipeline — spec §2.
 * Every uploaded image is validated by content sniffing (packages/core),
 * then sharp generates the four sizes (400/800/1200/2000 px wide) in WebP
 * and AVIF. Originals are kept; derived files are named by convention so
 * the storefront can build a srcset without a database lookup:
 *   <base>-400.webp, <base>-800.avif, ... (original keeps its own extension)
 */
import {
  detectImageType,
  imageDimensions,
  inspectImageFile,
  IMAGE_TARGET_WIDTHS,
  IMAGE_DERIVED_FORMATS,
  type ImageMime,
} from "@ecommerce/core/images";
import type { ImageStorage } from "./storage";

// NOTE: sharp is imported lazily inside processImage, not at module top
// level. The native binding fails to load when Next.js bundles this
// module into a server chunk at build time ("Failed to collect page
// data"); loading it dynamically at call time resolves it from
// node_modules, where it works. Uploads are the only caller.

export interface ProcessedImage {
  /** Storage key of the original file. */
  key: string;
  url: string;
  mime: ImageMime;
  width: number;
  height: number;
  bytes: number;
  /** Derived files: { width, format, key, url }. */
  derived: Array<{ width: number; format: "webp" | "avif"; key: string; url: string }>;
  /** Warning only — below 1200 px on the longest side (spec §6.1). */
  warning: string | null;
}

export interface ProcessImageInput {
  buffer: Buffer;
  filename: string;
  /** Images already on the product (max 20, spec §6.1). */
  existingCount: number;
  /** Storage prefix, e.g. `products/<productId>` or `tmp/<uploadId>`. */
  prefix: string;
  /**
   * Batch image upload (§6.2): the stored canonical file must be WebP.
   * The original is converted to WebP (quality 85, dimensions kept)
   * before storing; derived WebP/AVIF variants are generated from it.
   */
  canonicalWebp?: boolean;
}

/** Validate + resize + store one image. Throws an Error with a user-facing message. */
export async function processImage(
  input: ProcessImageInput,
  storage: ImageStorage
): Promise<ProcessedImage> {
  const inspected = inspectImageFile({ buffer: input.buffer, bytes: input.buffer.length, existingCount: input.existingCount });
  if ("error" in inspected) throw new Error(inspected.error);
  let { mime } = inspected;
  const { width, height } = inspected;

  const { default: sharp } = await import("sharp");

  let buffer = input.buffer;
  if (input.canonicalWebp && mime !== "image/webp") {
    buffer = await sharp(input.buffer).webp({ quality: 85 }).toBuffer();
    mime = "image/webp";
  }

  const ext = mime === "image/jpeg" ? "jpg" : mime === "image/png" ? "png" : mime === "image/webp" ? "webp" : "avif";
  const base = `${input.prefix}/${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  const originalKey = `${base}.${ext}`;
  const stored = await storage.put(originalKey, buffer, mime);

  const derived: ProcessedImage["derived"] = [];
  const pipeline = sharp(buffer);
  const meta = await pipeline.metadata();
  for (const w of IMAGE_TARGET_WIDTHS) {
    if (w >= (meta.width ?? width)) continue; // never upscale
    for (const format of IMAGE_DERIVED_FORMATS) {
      const buf = await sharp(buffer)
        .resize({ width: w, withoutEnlargement: true })
        .toFormat(format, { quality: 80 })
        .toBuffer();
      const key = `${base}-${w}.${format}`;
      const file = await storage.put(key, buf, `image/${format}`);
      derived.push({ width: w, format, key, url: file.url });
    }
  }

  return {
    key: stored.key,
    url: stored.url,
    mime,
    width,
    height,
    bytes: buffer.length,
    derived,
    warning: Math.max(width, height) < 1200
      ? "Image resolution is below 1200 px on the longest side; quality may suffer on large screens"
      : null,
  };
}

/** Build a srcset URL for a stored image at a given width/format (naming convention). */
export function derivedUrl(originalUrl: string, width: number, format: "webp" | "avif"): string {
  const dot = originalUrl.lastIndexOf(".");
  if (dot === -1) return originalUrl;
  return `${originalUrl.slice(0, dot)}-${width}.${format}`;
}

/** Re-check a buffer's type/dimensions without storing (used by tests and the API). */
export function probeImage(buffer: Buffer): { mime: ImageMime; width: number; height: number } | null {
  const mime = detectImageType(buffer);
  if (!mime) return null;
  const dims = imageDimensions(buffer, mime);
  if (!dims) return null;
  return { mime, ...dims };
}
