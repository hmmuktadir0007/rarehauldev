import { describe, expect, it } from "vitest";
import { handleize, uniqueHandle, validateHandle } from "../src/slug.js";

describe("handleize", () => {
  it("lowercases, hyphenates, strips diacritics", () => {
    expect(handleize("Classic Cotton Tee")).toBe("classic-cotton-tee");
    expect(handleize("  Men's  T-Shirt! (New) ")).toBe("men-s-t-shirt-new");
    expect(handleize("Café Kurta")).toBe("cafe-kurta");
  });
  it("caps at 120 characters", () => {
    expect(handleize("a ".repeat(100)).length).toBeLessThanOrEqual(120);
  });
  it("validateHandle enforces the slug rules", () => {
    expect(validateHandle("classic-cotton-tee")).toBeNull();
    expect(validateHandle("Classic")).toMatch(/lowercase/);
    expect(validateHandle("a--b")).toMatch(/lowercase/);
    expect(validateHandle("a".repeat(121))).toMatch(/at most 120/);
  });
  it("uniqueHandle appends -2, -3 when taken", () => {
    const existing = new Set(["classic-tee", "classic-tee-2"]);
    expect(uniqueHandle("Classic Tee", existing)).toBe("classic-tee-3");
    expect(uniqueHandle("New Product", existing)).toBe("new-product");
  });
});
