import { describe, expect, it } from "vitest";
import {
  findDuplicateKeys, generateNewCombinations, generateVariantGrid, suggestSku,
  validateAxes, variantKey, VariantLimitError,
} from "../src/variants.js";

const axes = [
  { name: "Size", values: ["S", "M", "L"] },
  { name: "Colour", values: ["Black", "White"] },
];

describe("generateVariantGrid (spec §5.2)", () => {
  it("generates the full cartesian product", () => {
    const grid = generateVariantGrid(axes, "TEE");
    expect(grid).toHaveLength(6);
    expect(grid.map((g) => g.variantKey)).toContain("S|Black");
    expect(grid.map((g) => g.variantKey)).toContain("L|White");
  });
  it("generates 40 variants for the 3-axis seed product (5x4x2)", () => {
    const grid = generateVariantGrid([
      { name: "Size", values: ["XS", "S", "M", "L", "XL"] },
      { name: "Colour", values: ["Black", "White", "Navy", "Red"] },
      { name: "Material", values: ["Cotton", "Linen"] },
    ], "KURTA");
    expect(grid).toHaveLength(40);
  });
  it("enforces the 250-variant limit with a clear error", () => {
    expect(() =>
      generateVariantGrid([
        { name: "Size", values: Array.from({ length: 20 }, (_, i) => `S${i}`) },
        { name: "Colour", values: Array.from({ length: 20 }, (_, i) => `C${i}`) },
      ], "X", 250)
    ).toThrow(VariantLimitError);
    expect(() =>
      generateVariantGrid([
        { name: "Size", values: Array.from({ length: 20 }, (_, i) => `S${i}`) },
        { name: "Colour", values: Array.from({ length: 20 }, (_, i) => `C${i}`) },
      ], "X", 250)
    ).toThrow(/400 variants/);
  });
  it("rejects >3 axes and duplicate values (case-insensitive)", () => {
    expect(validateAxes([
      { name: "A", values: ["1"] }, { name: "B", values: ["1"] },
      { name: "C", values: ["1"] }, { name: "D", values: ["1"] },
    ])).toMatch(/Maximum 3/);
    expect(validateAxes([{ name: "Size", values: ["M", " m ", "L"] }])).toMatch(/Duplicate value/);
    expect(validateAxes([{ name: "Size", values: ["S"] }, { name: "size", values: ["M"] }])).toMatch(/Duplicate option axis/);
    expect(validateAxes(axes)).toBeNull();
  });
  it("suggests SKUs as {PRODUCT_CODE}-{SIZE}-{COLOUR}", () => {
    expect(suggestSku("TEE", { Size: "M", Colour: "Black" }, ["Size", "Colour"])).toBe("TEE-M-BLACK");
    expect(suggestSku("tee-01", { Size: "XL", Colour: "Navy Blue" }, ["Size", "Colour"])).toBe("TEE-01-XL-NAVY-BLUE");
  });
  it("variantKey is axis-ordered and stable", () => {
    expect(variantKey({ Colour: "Black", Size: "M" }, ["Size", "Colour"])).toBe("M|Black");
  });
  it("findDuplicateKeys flags repeats", () => {
    const grid = generateVariantGrid(axes, "TEE");
    expect(findDuplicateKeys([...grid, grid[0]])).toEqual(["S|Black"]);
    expect(findDuplicateKeys(grid)).toEqual([]);
  });
  it("generateNewCombinations only adds the new value's rows", () => {
    const existing = new Set(generateVariantGrid(axes, "TEE").map((g) => g.variantKey));
    const extended = [
      { name: "Size", values: ["S", "M", "L", "XL"] },
      { name: "Colour", values: ["Black", "White"] },
    ];
    const added = generateNewCombinations(extended, "Size", ["XL"], existing, "TEE");
    expect(added).toHaveLength(2);
    expect(added.map((a) => a.variantKey)).toEqual(["XL|Black", "XL|White"]);
  });
});
