/**
 * LocalDiskStorage path regression test (Phase 5 verification catch).
 * Files must live under `<root>/uploads/<key>` and be served as
 * `/uploads/<key>`: before the fix, `put` wrote to `<root>/<key>` while
 * the URL claimed `/uploads/<key>`, so every uploaded image 404d.
 * Pure unit test — no database needed.
 */
import { describe, it, expect } from "vitest";
import { mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalDiskStorage } from "../src/storage";

describe("LocalDiskStorage paths", () => {
  it("writes under root/uploads and returns the matching /uploads URL", async () => {
    const root = await mkdtemp(join(tmpdir(), "rarehaul-storage-"));
    const store = new LocalDiskStorage(join(root, "public"));
    const stored = await store.put("products/abc/test.webp", Buffer.from("fake-webp"), "image/webp");
    expect(stored.url).toBe("/uploads/products/abc/test.webp");
    expect(stored.key).toBe("products/abc/test.webp");
    const onDisk = await readFile(join(root, "public", "uploads", "products", "abc", "test.webp"), "utf-8");
    expect(onDisk).toBe("fake-webp");
    await expect(stat(join(root, "public", "products", "abc", "test.webp"))).rejects.toThrow();
    expect(await store.get("products/abc/test.webp")).toEqual(Buffer.from("fake-webp"));
    expect(store.publicUrl("products/abc/test.webp")).toBe("/uploads/products/abc/test.webp");
    await store.delete("products/abc/test.webp");
    await expect(stat(join(root, "public", "uploads", "products", "abc", "test.webp"))).rejects.toThrow();
  });
});
