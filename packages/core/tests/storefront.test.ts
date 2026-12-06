import { describe, expect, it } from "vitest";
import {
  bagLineTotal, bagSubtotal, clampBagQuantity, deliveryChargePaisa,
  filterFacets, filterProducts, findVariant, recentlyViewedAdd,
  searchMatch, searchProductsList, searchScore, sortProducts,
  validateCouponFormat, variantAvailability,
} from "../src/storefront.js";
import type { StorefrontProduct, StorefrontVariant } from "../src/storefront.js";

function v(partial: Partial<StorefrontVariant> & { id: string }): StorefrontVariant {
  return {
    sku: `SKU-${partial.id}`,
    optionValues: {},
    pricePaisa: 100000,
    compareAtPaisa: null,
    stock: 1,
    ...partial,
  };
}

function p(partial: Partial<StorefrontProduct> & { id: string }): StorefrontProduct {
  return {
    handle: partial.id,
    title: `Product ${partial.id}`,
    description: "",
    status: "active",
    brand: "Rarehaul",
    category: "tops",
    productType: "T-shirt",
    tags: [],
    gender: "Unisex",
    variants: [],
    publishedAt: "2026-12-01T00:00:00Z",
    ...partial,
  };
}

const tee = p({
  id: "tee",
  handle: "cotton-tee",
  title: "Cotton Crew Tee",
  description: "Soft cotton tee for everyday wear",
  brand: "Rarehaul",
  category: "tops",
  gender: "Unisex",
  tags: ["bestseller", "new"],
  publishedAt: "2026-12-01T00:00:00Z",
  variants: [
    v({ id: "tee-s-black", sku: "TEE-S-BLK", optionValues: { Size: "S", Colour: "Black" }, pricePaisa: 150000, compareAtPaisa: 200000, stock: 5 }),
    v({ id: "tee-m-black", sku: "TEE-M-BLK", optionValues: { Size: "M", Colour: "Black" }, pricePaisa: 160000, stock: 0 }),
    v({ id: "tee-m-white", sku: "TEE-M-WHT", optionValues: { Size: "M", Colour: "White" }, pricePaisa: 160000, stock: 3 }),
    v({ id: "tee-l-white", sku: "TEE-L-WHT", optionValues: { Size: "L", Colour: "White" }, pricePaisa: 180000, stock: 2 }),
  ],
});

const kurta = p({
  id: "kurta",
  handle: "silk-kurta",
  title: "Silk Kurta",
  description: "Festive silk kurta",
  brand: "Togor",
  category: "ethnic",
  productType: "Kurta",
  gender: "Men",
  tags: ["festive"],
  publishedAt: "2026-11-15T00:00:00Z",
  variants: [
    v({ id: "kurta-m-navy", sku: "KUR-M-NVY", optionValues: { Size: "M", Colour: "Navy" }, pricePaisa: 250000, stock: 4 }),
    v({ id: "kurta-l-navy", sku: "KUR-L-NVY", optionValues: { Size: "L", Colour: "Navy" }, pricePaisa: 260000, stock: 0 }),
  ],
});

const frock = p({
  id: "frock",
  handle: "kids-frock",
  title: "Kids Party Frock",
  description: "Sparkly party frock",
  status: "draft",
  brand: "Tymino",
  category: "kids",
  productType: "Frock",
  gender: "Girls",
  tags: ["bestseller"],
  publishedAt: "2026-12-05T00:00:00Z",
  variants: [
    v({ id: "frock-s-pink", sku: "FRK-S-PNK", optionValues: { Size: "S", Colour: "Pink" }, pricePaisa: 120000, stock: 10 }),
  ],
});

const all = [tee, kurta, frock];
const handles = (ps: StorefrontProduct[]) => ps.map((x) => x.handle);

describe("filterProducts", () => {
  it("empty filters return all products", () => {
    expect(filterProducts(all, {})).toEqual(all);
    expect(filterProducts(all)).toEqual(all);
  });
  it("ignores empty arrays", () => {
    expect(handles(filterProducts(all, { sizes: [], tags: [] }))).toEqual(handles(all));
  });
  it("filters by size (any variant)", () => {
    expect(handles(filterProducts(all, { sizes: ["S"] }))).toEqual(["cotton-tee", "kids-frock"]);
    expect(handles(filterProducts(all, { sizes: ["L"] }))).toEqual(["cotton-tee", "silk-kurta"]);
    expect(handles(filterProducts(all, { sizes: ["XL"] }))).toEqual([]);
  });
  it("filters by colour, case-insensitively", () => {
    expect(handles(filterProducts(all, { colours: ["black"] }))).toEqual(["cotton-tee"]);
    expect(handles(filterProducts(all, { colours: ["Navy", "Pink"] }))).toEqual(["silk-kurta", "kids-frock"]);
  });
  it("filters by price range on some variant price", () => {
    expect(handles(filterProducts(all, { minPricePaisa: 200000 }))).toEqual(["silk-kurta"]);
    expect(handles(filterProducts(all, { maxPricePaisa: 130000 }))).toEqual(["kids-frock"]);
    expect(handles(filterProducts(all, { minPricePaisa: 155000, maxPricePaisa: 165000 }))).toEqual(["cotton-tee"]);
  });
  it("swaps min > max and clamps negative prices to 0", () => {
    expect(handles(filterProducts(all, { minPricePaisa: 200000, maxPricePaisa: 100000 })))
      .toEqual(["cotton-tee", "kids-frock"]);
    expect(handles(filterProducts(all, { minPricePaisa: -5000, maxPricePaisa: 130000 })))
      .toEqual(["kids-frock"]);
  });
  it("filters by gender, category and brand", () => {
    expect(handles(filterProducts(all, { genders: ["Men"] }))).toEqual(["silk-kurta"]);
    expect(handles(filterProducts(all, { categories: ["tops", "kids"] }))).toEqual(["cotton-tee", "kids-frock"]);
    expect(handles(filterProducts(all, { brands: ["togor"] }))).toEqual(["silk-kurta"]);
  });
  it("inStockOnly requires an in-stock variant (and applies inside size filter)", () => {
    // Kurta's only L variant is out of stock, so L + inStockOnly drops it.
    expect(handles(filterProducts(all, { sizes: ["L"], inStockOnly: true }))).toEqual(["cotton-tee"]);
    expect(handles(filterProducts(all, { inStockOnly: true }))).toEqual(handles(all));
    const soldOut = p({ id: "gone", variants: [v({ id: "gone-1", stock: 0 })] });
    expect(filterProducts([soldOut], { inStockOnly: true })).toEqual([]);
  });
  it("onSaleOnly needs a variant with compareAt above price", () => {
    expect(handles(filterProducts(all, { onSaleOnly: true }))).toEqual(["cotton-tee"]);
  });
  it("filters by tags (any tag)", () => {
    expect(handles(filterProducts(all, { tags: ["bestseller"] }))).toEqual(["cotton-tee", "kids-frock"]);
    expect(handles(filterProducts(all, { tags: ["festive", "new"] }))).toEqual(["cotton-tee", "silk-kurta"]);
  });
  it("a variant with no Size axis does not match a size filter", () => {
    const noAxis = p({ id: "noaxis", variants: [v({ id: "noaxis-1", optionValues: {} })] });
    expect(filterProducts([noAxis], { sizes: ["S"] })).toEqual([]);
  });
  it("combines groups with AND", () => {
    expect(handles(filterProducts(all, { sizes: ["M"], colours: ["White"] }))).toEqual(["cotton-tee"]);
    expect(handles(filterProducts(all, { sizes: ["M"], brands: ["Togor"] }))).toEqual(["silk-kurta"]);
    expect(handles(filterProducts(all, { sizes: ["S"], categories: ["ethnic"] }))).toEqual([]);
  });
});

describe("filterFacets", () => {
  it("counts products, not variants, and sorts by count desc then value asc", () => {
    const facets = filterFacets(all);
    expect(facets.sizes).toEqual([
      { value: "L", count: 2 },
      { value: "M", count: 2 },
      { value: "S", count: 2 },
    ]);
    // Black appears on 1 product despite 2 black variants; White on 1.
    expect(facets.colours).toEqual([
      { value: "Black", count: 1 },
      { value: "Navy", count: 1 },
      { value: "Pink", count: 1 },
      { value: "White", count: 1 },
    ]);
    expect(facets.brands).toEqual([
      { value: "Rarehaul", count: 1 },
      { value: "Togor", count: 1 },
      { value: "Tymino", count: 1 },
    ]);
    expect(facets.tags).toEqual([
      { value: "bestseller", count: 2 },
      { value: "festive", count: 1 },
      { value: "new", count: 1 },
    ]);
    expect(facets.genders).toEqual([
      { value: "Girls", count: 1 },
      { value: "Men", count: 1 },
      { value: "Unisex", count: 1 },
    ]);
    expect(facets.categories).toEqual([
      { value: "ethnic", count: 1 },
      { value: "kids", count: 1 },
      { value: "tops", count: 1 },
    ]);
  });
  it("only includes values present in the given products", () => {
    const facets = filterFacets([kurta]);
    expect(facets.sizes).toEqual([{ value: "L", count: 1 }, { value: "M", count: 1 }]);
    expect(facets.colours).toEqual([{ value: "Navy", count: 1 }]);
    expect(facets.tags).toEqual([{ value: "festive", count: 1 }]);
    expect(facets.brands).toEqual([{ value: "Togor", count: 1 }]);
  });
  it("returns empty facets for no products", () => {
    expect(filterFacets([])).toEqual({
      sizes: [], colours: [], brands: [], genders: [], categories: [], tags: [],
    });
  });
});

describe("sortProducts", () => {
  it("featured keeps input order", () => {
    expect(handles(sortProducts([kurta, tee, frock], "featured"))).toEqual(["silk-kurta", "cotton-tee", "kids-frock"]);
  });
  it("newest is publishedAt desc", () => {
    expect(handles(sortProducts(all, "newest"))).toEqual(["kids-frock", "cotton-tee", "silk-kurta"]);
  });
  it("price-asc and price-desc use the minimum variant price", () => {
    expect(handles(sortProducts(all, "price-asc"))).toEqual(["kids-frock", "cotton-tee", "silk-kurta"]);
    expect(handles(sortProducts(all, "price-desc"))).toEqual(["silk-kurta", "cotton-tee", "kids-frock"]);
  });
  it("best-selling puts bestseller-tagged products first, then featured order", () => {
    expect(handles(sortProducts([kurta, tee, frock], "best-selling"))).toEqual(["cotton-tee", "kids-frock", "silk-kurta"]);
  });
  it("name sorts by title", () => {
    expect(handles(sortProducts(all, "name"))).toEqual(["cotton-tee", "kids-frock", "silk-kurta"]);
  });
  it("never mutates the input array", () => {
    const input = [kurta, tee, frock];
    const before = [...input];
    sortProducts(input, "price-asc");
    sortProducts(input, "name");
    expect(input).toEqual(before);
  });
  it("products with no variants sort last for price sorts", () => {
    const empty = p({ id: "empty", handle: "empty", title: "Empty" });
    expect(handles(sortProducts([empty, tee], "price-asc"))).toEqual(["cotton-tee", "empty"]);
    expect(handles(sortProducts([empty, tee], "price-desc"))).toEqual(["cotton-tee", "empty"]);
  });
});

describe("search", () => {
  it("searchMatch matches title, tag, SKU and option value (case-insensitive)", () => {
    expect(searchMatch("cotton", tee)).toBe(true);
    expect(searchMatch("COTTON", tee)).toBe(true);
    expect(searchMatch("bestseller", tee)).toBe(true);
    expect(searchMatch("TEE-M-BLK", tee)).toBe(true);
    expect(searchMatch("navy", kurta)).toBe(true);
    expect(searchMatch("kurta", kurta)).toBe(true); // productType / handle
    expect(searchMatch("silk", tee)).toBe(false);
  });
  it("searchMatch rejects queries under 2 chars after trim", () => {
    expect(searchMatch(" ", tee)).toBe(false);
    expect(searchMatch("c", tee)).toBe(false);
    expect(searchMatch("  co  ", tee)).toBe(true);
  });
  it("searchScore weights title starts-with over contains, SKU exact over contains", () => {
    expect(searchScore("cotton", tee)).toBeGreaterThan(searchScore("crew", tee));
    expect(searchScore("cotton", tee)).toBe(10 + 2 + 3); // title starts-with + description + handle
    expect(searchScore("TEE-S-BLK", tee)).toBe(9);
    expect(searchScore("TEE-S", tee)).toBe(7);
    expect(searchScore("bestseller", tee)).toBe(6);
    expect(searchScore("seller", tee)).toBe(4);
    expect(searchScore("black", tee)).toBe(4); // option value contains
    expect(searchScore("rarehaul", tee)).toBe(3); // brand contains
    expect(searchScore("c", tee)).toBe(0);
  });
  it("searchProductsList sorts by score desc and keeps active products only", () => {
    // "frock" matches the draft frock's title strongly, but drafts are excluded.
    expect(handles(searchProductsList("frock", all))).toEqual([]);
    expect(handles(searchProductsList("cotton", all))).toEqual(["cotton-tee"]);
    // "bestseller" tags both tee and frock; only the active tee survives.
    expect(handles(searchProductsList("bestseller", all))).toEqual(["cotton-tee"]);
    expect(searchProductsList("zz", all)).toEqual([]);
    expect(searchProductsList("x", all)).toEqual([]);
  });
  it("searchProductsList orders higher scores first", () => {
    const plain = p({ id: "plain", handle: "plain-tee", title: "Plain Tee", description: "cotton blend", variants: [v({ id: "plain-1", sku: "PLN-1" })] });
    // "cotton" scores 15 on tee (title starts-with + description + handle) vs 2 on plain (description only).
    expect(handles(searchProductsList("cotton", [plain, tee]))).toEqual(["cotton-tee", "plain-tee"]);
  });
});

describe("validateCouponFormat", () => {
  it("accepts 4–20 letters/digits, trimming and uppercasing first", () => {
    expect(validateCouponFormat("SAVE10")).toEqual({ ok: true });
    expect(validateCouponFormat("  ab12  ")).toEqual({ ok: true });
    expect(validateCouponFormat("A".repeat(20))).toEqual({ ok: true });
    expect(validateCouponFormat("abcd")).toEqual({ ok: true });
  });
  it("rejects too short, too long, and non-alphanumeric codes", () => {
    const err = { ok: false, error: "Coupon codes are 4–20 letters or numbers." };
    expect(validateCouponFormat("ABC")).toEqual(err);
    expect(validateCouponFormat("A".repeat(21))).toEqual(err);
    expect(validateCouponFormat("SAVE-10")).toEqual(err);
    expect(validateCouponFormat("SAVE 10")).toEqual(err);
    expect(validateCouponFormat("")).toEqual(err);
    expect(validateCouponFormat("   ")).toEqual(err);
  });
});

describe("bag helpers", () => {
  const byId = new Map([
    ["tee-s-black", { pricePaisa: 150000 }],
    ["tee-m-white", { pricePaisa: 160000 }],
  ]);
  it("bagLineTotal is price × quantity", () => {
    expect(bagLineTotal({ variantId: "tee-s-black", quantity: 3 }, { pricePaisa: 150000 })).toBe(450000);
  });
  it("bagSubtotal sums found lines and skips missing variants", () => {
    expect(bagSubtotal([
      { variantId: "tee-s-black", quantity: 2 },
      { variantId: "missing", quantity: 5 },
      { variantId: "tee-m-white", quantity: 1 },
    ], byId)).toEqual({ count: 3, subtotalPaisa: 460000 });
    expect(bagSubtotal([], byId)).toEqual({ count: 0, subtotalPaisa: 0 });
  });
  it("clampBagQuantity honours stock, maxPerItem and zero stock", () => {
    expect(clampBagQuantity(3, 5)).toBe(3);
    expect(clampBagQuantity(99, 5)).toBe(5); // over stock
    expect(clampBagQuantity(99, 50)).toBe(10); // over default max 10
    expect(clampBagQuantity(2, 50, 1)).toBe(1); // custom max
    expect(clampBagQuantity(5, 0)).toBe(0); // zero stock
    expect(clampBagQuantity(5, -2)).toBe(0); // negative stock
    expect(clampBagQuantity(0, 5)).toBe(1); // min 1 when stock > 0
    expect(clampBagQuantity(-3, 5)).toBe(1);
  });
  it("deliveryChargePaisa is free at/above the threshold and 0 for empty bags", () => {
    expect(deliveryChargePaisa(100000)).toBe(7000);
    expect(deliveryChargePaisa(199999)).toBe(7000);
    expect(deliveryChargePaisa(200000)).toBe(0);
    expect(deliveryChargePaisa(500000)).toBe(0);
    expect(deliveryChargePaisa(0)).toBe(0);
    expect(deliveryChargePaisa(-100)).toBe(0);
    expect(deliveryChargePaisa(100000, 12000, 300000)).toBe(12000);
    expect(deliveryChargePaisa(300000, 12000, 300000)).toBe(0);
  });
});

describe("findVariant / variantAvailability", () => {
  it("findVariant matches all given axes and returns undefined on no match", () => {
    expect(findVariant(tee, { Size: "M", Colour: "White" })?.id).toBe("tee-m-white");
    expect(findVariant(tee, { Size: "M" })?.id).toBe("tee-m-black"); // first M
    expect(findVariant(tee, { size: "m", colour: "white" })?.id).toBe("tee-m-white"); // case-insensitive
    expect(findVariant(tee, { Size: "XL" })).toBeUndefined();
    expect(findVariant(tee, { Size: "M", Colour: "Pink" })).toBeUndefined();
  });
  it("variantAvailability reports exists and inStock per axis value", () => {
    expect(variantAvailability(tee, "Size", "S")).toEqual({ exists: true, inStock: true });
    expect(variantAvailability(kurta, "Size", "L")).toEqual({ exists: true, inStock: false });
    expect(variantAvailability(tee, "Colour", "Navy")).toEqual({ exists: false, inStock: false });
    expect(variantAvailability(tee, "Colour", "black")).toEqual({ exists: true, inStock: true });
  });
});

describe("recentlyViewedAdd", () => {
  it("puts the handle first, de-duplicates and caps at max", () => {
    expect(recentlyViewedAdd(["a", "b", "c"], "d")).toEqual(["d", "a", "b", "c"]);
    expect(recentlyViewedAdd(["a", "b", "c"], "b")).toEqual(["b", "a", "c"]);
    expect(recentlyViewedAdd(["a", "b", "c"], "d", 3)).toEqual(["d", "a", "b"]);
    expect(recentlyViewedAdd(["a", "b", "c", "d", "e", "f", "g", "h"], "i")).toHaveLength(8);
    expect(recentlyViewedAdd(["a", "b", "c", "d", "e", "f", "g", "h"], "i")[0]).toBe("i");
  });
  it("is pure and does not mutate the input", () => {
    const list = ["a", "b"];
    const next = recentlyViewedAdd(list, "c");
    expect(list).toEqual(["a", "b"]);
    expect(next).toEqual(["c", "a", "b"]);
    expect(next).not.toBe(list);
  });
});
