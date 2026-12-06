/**
 * Batch image upload matching — Phase 5 addition. File-name stems match
 * variant SKUs first (case-insensitive), then product handles; anything
 * else is unmatched with a reason.
 */
import { describe, it, expect } from "vitest";
import { imageFileStem, matchBatchImageFiles } from "../src/batch";

const SKUS = new Map([
  ["tee-blk-m", { variantId: "var-1", productId: "prod-1", productTitle: "Classic Cotton Tee", sku: "TEE-BLK-M" }],
  ["tee-blk-l", { variantId: "var-2", productId: "prod-1", productTitle: "Classic Cotton Tee", sku: "TEE-BLK-L" }],
]);
const HANDLES = new Map([
  ["classic-cotton-tee", { productId: "prod-1", title: "Classic Cotton Tee", handle: "classic-cotton-tee" }],
  ["linen-kurta", { productId: "prod-2", title: "Linen Kurta", handle: "linen-kurta" }],
]);

describe("imageFileStem", () => {
  it("strips the extension and path", () => {
    expect(imageFileStem("TEE-BLK-M.png")).toBe("TEE-BLK-M");
    expect(imageFileStem("uploads/tee.blk.m.jpg")).toBe("tee.blk.m");
    expect(imageFileStem("noext")).toBe("noext");
  });
});

describe("matchBatchImageFiles", () => {
  it("matches a variant SKU exactly, case-insensitively", () => {
    const [m] = matchBatchImageFiles(["tee-blk-m.PNG"], SKUS, HANDLES);
    expect(m.match).toEqual({ type: "variant", sku: "TEE-BLK-M", variantId: "var-1", productId: "prod-1", productTitle: "Classic Cotton Tee" });
    expect(m.reason).toBeNull();
  });

  it("matches the user's example: TYM-WZX-043.jpg attaches to SKU TYM-WZX-043", () => {
    // User-confirmed 2026-12-06: "item ID" means the variant SKU shown on
    // the product (e.g. "SKU: TYM-WZX-043"). A file named after that SKU
    // attaches to that variant, whatever the case of the file name.
    const skus = new Map([["tym-wzx-043", { variantId: "var-9", productId: "prod-9", productTitle: "Tymino Dress", sku: "TYM-WZX-043" }]]);
    const [upper, lower] = matchBatchImageFiles(["TYM-WZX-043.jpg", "tym-wzx-043.png"], skus, HANDLES);
    expect(upper.match).toEqual({ type: "variant", sku: "TYM-WZX-043", variantId: "var-9", productId: "prod-9", productTitle: "Tymino Dress" });
    expect(lower.match?.type).toBe("variant");
    expect(lower.match?.sku).toBe("TYM-WZX-043");
  });

  it("falls back to the product handle when no SKU matches", () => {
    const [m] = matchBatchImageFiles(["Classic-Cotton-Tee.jpg"], SKUS, HANDLES);
    expect(m.match?.type).toBe("product");
    expect(m.match?.productId).toBe("prod-1");
  });

  it("prefers the SKU when a stem matches both a SKU and a handle", () => {
    const handles = new Map([["tee-blk-m", { productId: "prod-9", title: "Other", handle: "tee-blk-m" }]]);
    const [m] = matchBatchImageFiles(["TEE-BLK-M.jpg"], SKUS, handles);
    expect(m.match?.type).toBe("variant");
  });

  it("reports unmatched files with the reason", () => {
    const [m] = matchBatchImageFiles(["random-photo.jpg"], SKUS, HANDLES);
    expect(m.match).toBeNull();
    expect(m.reason).toContain("random-photo");
  });

  it("matches several files to the same SKU", () => {
    const out = matchBatchImageFiles(["TEE-BLK-M-1.jpg", "TEE-BLK-M-2.jpg"], SKUS, HANDLES);
    // Stems differ (suffixes) — only exact stems match, so these are unmatched.
    expect(out.every((m) => m.match === null)).toBe(true);
    const exact = matchBatchImageFiles(["TEE-BLK-M.jpg", "TEE-BLK-M.png"], SKUS, HANDLES);
    expect(exact.every((m) => m.match?.type === "variant")).toBe(true);
  });
});
