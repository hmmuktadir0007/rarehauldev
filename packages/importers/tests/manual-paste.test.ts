/**
 * Manual-paste adapter — spec §8.2: pasted JSON is validated as a
 * RawProduct-shaped object; anything else is parsed as CSV rows with
 * the Phase 5 core batch parser. No fetching, no scraping.
 */
import { describe, it, expect } from "vitest";
import { ManualPasteAdapter } from "../src/manual-paste";
import { ImportError } from "../src/types";

const adapter = new ManualPasteAdapter();

describe("ManualPasteAdapter.canHandle", () => {
  it("handles manual: refs and pasted JSON with a title", () => {
    expect(adapter.canHandle('manual:{"title": "Tee"}')).toBe(true);
    expect(adapter.canHandle('{"title": "Tee"}')).toBe(true);
  });

  it("does not handle plain URLs", () => {
    expect(adapter.canHandle("https://example.com/products/tee")).toBe(false);
  });
});

describe("ManualPasteAdapter JSON", () => {
  it("parses a RawProduct-shaped object, prices as source minor units", async () => {
    const raw = await adapter.fetchProduct(
      "manual:" +
        JSON.stringify({
          title: "Pasted Tee",
          description: "Soft cotton tee.",
          sourceSku: "PASTE-001",
          images: [{ url: "https://example.com/tee.jpg", altText: "Tee" }],
          variants: [
            { sku: "PASTE-001-M", optionValues: { Size: "M" }, price: 12.5, sourceCurrency: "USD", stock: 4 },
            { sku: "PASTE-001-L", optionValues: { Size: "L" }, price: 12.5, sourceCurrency: "USD", stock: 2 },
          ],
        }),
    );
    expect(raw.title).toBe("Pasted Tee");
    expect(raw.sourceSku).toBe("PASTE-001");
    expect(raw.rightsConfirmed).toBe(false);
    expect(raw.variants).toHaveLength(2);
    expect(raw.variants[0]).toEqual({
      sku: "PASTE-001-M",
      optionValues: { Size: "M" },
      pricePaisa: 1250,
      sourcePrice: 1250,
      sourceCurrency: "USD",
      stock: 4,
    });
    expect(raw.images).toEqual([{ url: "https://example.com/tee.jpg", altText: "Tee" }]);
  });

  it("defaults a title-only paste to one variant with unknown price", async () => {
    const raw = await adapter.fetchProduct('manual:{"title": "Just a title"}');
    expect(raw.variants).toHaveLength(1);
    expect(raw.variants[0].sourcePrice).toBeNull();
    expect(raw.variants[0].pricePaisa).toBe(0);
  });

  it("rejects JSON without a title", async () => {
    let caught: unknown;
    try {
      await adapter.fetchProduct('manual:{"description": "no title"}');
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(ImportError);
    expect((caught as ImportError).kind).toBe("ParseFailed");
  });

  it("rejects malformed JSON with a clear message", async () => {
    let caught: unknown;
    try {
      await adapter.fetchProduct('manual:{"title": ');
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(ImportError);
    expect((caught as ImportError).kind).toBe("ParseFailed");
  });

  it("rejects a non-http image URL", async () => {
    let caught: unknown;
    try {
      await adapter.fetchProduct('manual:{"title": "Tee", "images": [{"url": "ftp://example.com/a.jpg"}]}');
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(ImportError);
    expect((caught as ImportError).kind).toBe("ParseFailed");
  });

  it("rejects empty pasted content", async () => {
    let caught: unknown;
    try {
      await adapter.fetchProduct("manual:   ");
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(ImportError);
    expect((caught as ImportError).kind).toBe("ParseFailed");
  });
});

describe("ManualPasteAdapter CSV", () => {
  const HEADER =
    "product_handle,title,description,status,brand,category_path,tags,option1_name,option2_name,option3_name,option1_value,option2_value,option3_value,sku,price,compare_at_price,stock,location,barcode,weight_grams,image_urls,image_alt,size_chart_name,seo_title,seo_description";
  const row = (values: Record<string, string>) =>
    HEADER.split(",")
      .map((c) => values[c] ?? "")
      .join(",");

  it("maps the first product group from pasted CSV rows", async () => {
    const csv = [
      HEADER,
      row({ product_handle: "paste-tee", title: "Paste Tee", status: "draft", option1_name: "Size", option1_value: "M", sku: "PASTE-TEE-M", price: "1250.00", stock: "10", weight_grams: "180" }),
      row({ product_handle: "paste-tee", option1_name: "Size", option1_value: "L", sku: "PASTE-TEE-L", price: "1250.00", stock: "8", weight_grams: "180" }),
    ].join("\n");
    const raw = await adapter.fetchProduct(`manual:${csv}`);
    expect(raw.title).toBe("Paste Tee");
    expect(raw.sourceSku).toBe("PASTE-TEE-M");
    expect(raw.variants).toHaveLength(2);
    expect(raw.variants[0].sourcePrice).toBe(125000);
    expect(raw.variants[0].sourceCurrency).toBe("BDT");
    expect(raw.variants[1].stock).toBe(8);
  });

  it("rejects CSV missing a required column", async () => {
    const csv = "product_handle,title\npaste-tee,Paste Tee\n";
    let caught: unknown;
    try {
      await adapter.fetchProduct(`manual:${csv}`);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(ImportError);
    expect((caught as ImportError).kind).toBe("ParseFailed");
  });

  it("rejects CSV rows with an invalid price", async () => {
    const csv = [
      HEADER,
      row({ product_handle: "paste-tee", title: "Paste Tee", option1_name: "Size", option1_value: "M", sku: "PASTE-TEE-M", price: "free", weight_grams: "180" }),
    ].join("\n");
    let caught: unknown;
    try {
      await adapter.fetchProduct(`manual:${csv}`);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(ImportError);
    expect((caught as ImportError).kind).toBe("ParseFailed");
    expect((caught as Error).message).toMatch(/row 2/);
  });
});
