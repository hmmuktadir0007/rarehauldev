/**
 * Attribute mapping helper — spec §8.5. Unmapped values are flagged,
 * never guessed. Adapter-specific rows beat "global" rows.
 */
import { describe, it, expect } from "vitest";
import { applyAttributeMappings } from "../src/mapping";

const MAPPINGS = [
  { adapterId: "global", sourceAttribute: "Colour", sourceValue: "Black", storeValue: "Black" },
  { adapterId: "global", sourceAttribute: "Colour", sourceValue: "Navy Blue", storeValue: "Navy" },
  { adapterId: "1688-open", sourceAttribute: "Colour", sourceValue: "Navy Blue", storeValue: "Midnight Navy" },
  { adapterId: "global", sourceAttribute: "Size", sourceValue: "M", storeValue: "M" },
];

describe("applyAttributeMappings", () => {
  it("maps values through the dictionary", () => {
    const { mapped, unmapped } = applyAttributeMappings(
      "generic-page",
      { Colour: "Navy Blue", Size: "M" },
      MAPPINGS,
    );
    expect(mapped).toEqual({ Colour: "Navy", Size: "M" });
    expect(unmapped).toEqual([]);
  });

  it("prefers the adapter-specific row over the global row", () => {
    const { mapped } = applyAttributeMappings("1688-open", { Colour: "Navy Blue" }, MAPPINGS);
    expect(mapped.Colour).toBe("Midnight Navy");
  });

  it("flags unmapped values and keeps the source value (never guesses)", () => {
    const { mapped, unmapped } = applyAttributeMappings(
      "generic-page",
      { Colour: "Hot Pink", Size: "XL" },
      MAPPINGS,
    );
    expect(mapped).toEqual({ Colour: "Hot Pink", Size: "XL" });
    expect(unmapped).toEqual([
      { attribute: "Colour", value: "Hot Pink" },
      { attribute: "Size", value: "XL" },
    ]);
  });

  it("matches case-insensitively", () => {
    const { mapped, unmapped } = applyAttributeMappings(
      "generic-page",
      { colour: "navy blue" },
      MAPPINGS,
    );
    expect(mapped).toEqual({ colour: "Navy" });
    expect(unmapped).toEqual([]);
  });

  it("returns empty results for empty input", () => {
    expect(applyAttributeMappings("generic-page", {}, MAPPINGS)).toEqual({ mapped: {}, unmapped: [] });
  });
});
