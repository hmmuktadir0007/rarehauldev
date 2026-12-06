import { describe, expect, it } from "vitest";
import {
  matchesCollectionRules,
  normalizeCollectionRules,
  validateCollectionRules,
  type RuleProduct,
} from "../src/collections";

const saleTee: RuleProduct = {
  tags: ["sale", "new"],
  minPricePaisa: 150000,
  hasCompareAt: true,
  category: "men",
  brand: "Rarehaul",
  productType: "T-Shirt",
  gender: "men",
  status: "active",
};

const fullPriceKurta: RuleProduct = {
  tags: ["new"],
  minPricePaisa: 250000,
  hasCompareAt: false,
  category: "women",
  brand: "Rarehaul",
  productType: "Kurta",
  gender: "women",
  status: "active",
};

describe("legacy flat rules (seed format)", () => {
  it("tag equals sale", () => {
    expect(matchesCollectionRules(saleTee, { tag: "sale" })).toBe(true);
    expect(matchesCollectionRules(fullPriceKurta, { tag: "sale" })).toBe(false);
  });

  it("compare_at_present", () => {
    expect(matchesCollectionRules(saleTee, { compare_at_present: true })).toBe(true);
    expect(matchesCollectionRules(fullPriceKurta, { compare_at_present: true })).toBe(false);
  });

  it("normalises legacy rules to structured form", () => {
    expect(normalizeCollectionRules({ tag: "sale" })).toEqual({
      all: [{ field: "tag", op: "equals", value: "sale" }],
    });
    expect(normalizeCollectionRules({ price_lt: 200000 })).toEqual({
      all: [{ field: "price", op: "lt", value: 200000 }],
    });
  });
});

describe("structured rules (spec §5.1 example: tag sale AND price < 2000)", () => {
  it("ANDs all conditions", () => {
    const rules = {
      all: [
        { field: "tag" as const, op: "equals" as const, value: "sale" },
        { field: "price" as const, op: "lt" as const, value: 200000 },
      ],
    };
    expect(matchesCollectionRules(saleTee, rules)).toBe(true);
    expect(matchesCollectionRules(fullPriceKurta, rules)).toBe(false);
    // Price over the limit fails even with the tag.
    const expensiveSale = { ...saleTee, minPricePaisa: 250000 };
    expect(matchesCollectionRules(expensiveSale, rules)).toBe(false);
  });

  it("ORs any conditions", () => {
    const rules = {
      any: [
        { field: "tag" as const, op: "equals" as const, value: "sale" },
        { field: "category" as const, op: "equals" as const, value: "women" },
      ],
    };
    expect(matchesCollectionRules(saleTee, rules)).toBe(true);
    expect(matchesCollectionRules(fullPriceKurta, rules)).toBe(true);
    expect(matchesCollectionRules({ ...fullPriceKurta, category: "kids" }, rules)).toBe(false);
  });

  it("empty rules match nothing", () => {
    expect(matchesCollectionRules(saleTee, {})).toBe(false);
    expect(matchesCollectionRules(saleTee, null)).toBe(false);
  });
});

describe("validateCollectionRules", () => {
  it("accepts valid rules and rejects bad ones", () => {
    expect(validateCollectionRules({ tag: "sale" })).toBeNull();
    expect(validateCollectionRules({ all: [{ field: "price", op: "lt", value: 200000 }] })).toBeNull();
    expect(validateCollectionRules({})).toBe("An automated collection needs at least one rule");
    expect(validateCollectionRules({ all: [{ field: "nope", op: "equals", value: "x" }] })).toMatch(/Unknown rule field/);
    expect(validateCollectionRules({ all: [{ field: "price", op: "contains", value: 5 }] })).toMatch(/not allowed/);
    expect(validateCollectionRules({ all: [{ field: "price", op: "lt", value: -5 }] })).toMatch(/integer paisa/);
  });
});
