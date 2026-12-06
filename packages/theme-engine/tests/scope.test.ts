import { describe, it, expect } from "vitest";
import {
  buildProductScope,
  buildCollectionScope,
  buildCartScope,
  buildCustomerScope,
  buildGiftCardScope,
  buildRoutesScope,
} from "../src/scope";

const productInput = {
  id: "p1",
  handle: "classic-cotton-tee",
  title: "Classic Cotton Tee",
  description: "A tee.",
  productType: "Tops",
  vendor: "Rarehaul",
  tags: ["new", "cotton"],
  optionNames: ["Size", "Colour"],
  variants: [
    { id: "v1", sku: "TEE-S-BLK", pricePaisa: 125000, compareAtPaisa: 150000, onHand: 2, reserved: 0, optionValues: { Size: "S", Colour: "Black" }, imageUrl: "/img/tee-black.jpg", imageAlt: "Black tee" },
    { id: "v2", sku: "TEE-M-BLK", pricePaisa: 125000, compareAtPaisa: null, onHand: 0, reserved: 0, optionValues: { Size: "M", Colour: "Black" } },
    { id: "v3", sku: "TEE-S-WHT", pricePaisa: 135000, compareAtPaisa: null, onHand: 5, reserved: 1, optionValues: { Size: "S", Colour: "White" }, imageUrl: "/img/tee-white.jpg" },
  ],
  images: [
    { url: "/img/tee-black.jpg", altText: "Black tee" },
    { url: "/img/tee-white.jpg", altText: "White tee" },
  ],
  createdAt: "2026-12-01T00:00:00Z",
};

describe("scope builders (spec §3A.4)", () => {
  it("builds a product scope with variants, options and the first available variant", () => {
    const p = buildProductScope(productInput);
    expect(p.url).toBe("/products/classic-cotton-tee");
    expect(p.price).toBe(125000);
    expect(p.compare_at_price).toBe(150000);
    expect(p.available).toBe(true);
    expect(p.options).toEqual([
      { name: "Size", values: ["S", "M"] },
      { name: "Colour", values: ["Black", "White"] },
    ]);
    expect(p.selected_or_first_available_variant?.id).toBe("v1");
    const v2 = p.variants.find((v) => v.id === "v2");
    expect(v2?.available).toBe(false);
    expect(v2?.option1).toBe("M");
    expect(v2?.option2).toBe("Black");
    const v3 = p.variants.find((v) => v.id === "v3");
    expect(v3?.inventory_quantity).toBe(4); // 5 on hand - 1 reserved
    expect(p.featured_image?.url).toBe("/img/tee-black.jpg");
  });

  it("selects an explicit variant id when given", () => {
    const p = buildProductScope(productInput, "v3");
    expect(p.selected_or_first_available_variant?.id).toBe("v3");
  });

  it("builds a collection scope with sort options", () => {
    const p = buildProductScope(productInput);
    const c = buildCollectionScope({
      handle: "new",
      title: "New arrivals",
      products: [p],
    });
    expect(c.products_count).toBe(1);
    expect(c.url).toBe("/collections/new");
    expect((c.sort_options as Array<{ value: string }>).map((o) => o.value)).toContain("price-asc");
  });

  it("builds cart + customer + gift card scopes", () => {
    const cart = buildCartScope([
      { title: "Tee", quantity: 2, price: 125000, url: "/products/classic-cotton-tee" },
    ]);
    expect(cart.item_count).toBe(2);
    expect(cart.total_price).toBe(250000);
    const customer = buildCustomerScope({
      first_name: "Asha",
      last_name: "Rahman",
      email: "asha@example.com",
      orders: [{ name: "#1001", total_price: 250000 }],
    });
    expect((customer?.orders as Array<{ url: string }>)[0].url).toBe("/account/orders/1001");
    expect(buildCustomerScope(null)).toBeNull();
    const gift = buildGiftCardScope("ABC123", 50000, "2030-01-01T00:00:00Z");
    expect(gift.code).toBe("ABC123");
    expect(gift.expired).toBe(false);
    expect(buildRoutesScope().checkout_url).toBe("/checkout");
  });
});
