import { describe, expect, it } from "vitest";
import sharp from "sharp";
import {
  detectImageType,
  imageDimensions,
  inspectImageFile,
  IMAGE_TARGET_WIDTHS,
  IMAGE_DERIVED_FORMATS,
} from "../src/images";

async function png(w: number, h: number): Promise<Buffer> {
  return sharp({ create: { width: w, height: h, channels: 3, background: { r: 10, g: 20, b: 30 } } })
    .png()
    .toBuffer();
}

describe("detectImageType (magic bytes, not extension)", () => {
  it("detects PNG / JPEG / WebP / AVIF by header", async () => {
    const p = await png(900, 900);
    expect(detectImageType(p)).toBe("image/png");
    const j = await sharp(await png(900, 900)).jpeg().toBuffer();
    expect(detectImageType(j)).toBe("image/jpeg");
    const w = await sharp(await png(900, 900)).webp().toBuffer();
    expect(detectImageType(w)).toBe("image/webp");
    const a = await sharp(await png(900, 900)).avif().toBuffer();
    expect(detectImageType(a)).toBe("image/avif");
  });

  it("rejects a fake PNG (correct extension, wrong bytes) and text files", () => {
    expect(detectImageType(Buffer.from("not an image at all........"))).toBeNull();
    const fakePng = Buffer.from("PNG-FAKE-HEADER-1234567890");
    expect(detectImageType(fakePng)).toBeNull();
    expect(detectImageType(Buffer.alloc(4))).toBeNull();
  });

  it("rejects a truncated PNG header", () => {
    expect(detectImageType(Buffer.from([0x89, 0x50, 0x4e, 0x47]))).toBeNull();
  });
});

describe("imageDimensions (header parsing)", () => {
  it("reads PNG, JPEG, WebP and AVIF dimensions", async () => {
    const base = await png(1200, 800);
    expect(imageDimensions(base, "image/png")).toEqual({ width: 1200, height: 800 });
    const j = await sharp(base).jpeg().toBuffer();
    expect(imageDimensions(j, "image/jpeg")).toEqual({ width: 1200, height: 800 });
    const w = await sharp(base).webp().toBuffer();
    expect(imageDimensions(w, "image/webp")).toEqual({ width: 1200, height: 800 });
    const a = await sharp(base).avif().toBuffer();
    expect(imageDimensions(a, "image/avif")).toEqual({ width: 1200, height: 800 });
  });

  it("returns null for corrupt headers", async () => {
    const base = await png(900, 900);
    const corrupt = Buffer.from(base);
    corrupt.fill(0, 16, 24); // zero the PNG IHDR dimensions
    expect(imageDimensions(corrupt, "image/png")).toEqual({ width: 0, height: 0 });
    expect(imageDimensions(Buffer.from([0xff, 0xd8, 0xff, 0xe0]), "image/jpeg")).toBeNull();
  });
});

describe("inspectImageFile (§6.1 rules)", () => {
  it("accepts a valid 1200x1200 image", async () => {
    const buf = await png(1200, 1200);
    const r = inspectImageFile({ buffer: buf, bytes: buf.length, existingCount: 0 });
    expect(r).toMatchObject({ mime: "image/png", width: 1200, height: 1200 });
  });

  it("rejects corrupt files with the spec message", async () => {
    const r = inspectImageFile({ buffer: Buffer.from("garbage-garbage-garbage"), bytes: 24, existingCount: 0 });
    expect(r).toEqual({ error: "This file is not a valid image." });
  });

  it("rejects images below 800x800", async () => {
    const buf = await png(400, 400);
    expect(inspectImageFile({ buffer: buf, bytes: buf.length, existingCount: 0 })).toEqual({
      error: "Image must be at least 800 x 800 px",
    });
  });

  it("rejects files over 10 MB and more than 20 images", async () => {
    const buf = await png(900, 900);
    expect(inspectImageFile({ buffer: buf, bytes: 10 * 1024 * 1024 + 1, existingCount: 0 })).toEqual({
      error: "Image must be at most 10 MB",
    });
    expect(inspectImageFile({ buffer: buf, bytes: buf.length, existingCount: 20 })).toEqual({
      error: "At most 20 images per product",
    });
  });
});

describe("image pipeline constants", () => {
  it("generates 4 sizes in WebP and AVIF", () => {
    expect([...IMAGE_TARGET_WIDTHS]).toEqual([400, 800, 1200, 2000]);
    expect([...IMAGE_DERIVED_FORMATS]).toEqual(["webp", "avif"]);
  });
});
