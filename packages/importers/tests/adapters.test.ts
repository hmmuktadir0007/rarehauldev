/**
 * Adapter registration + URL routing — spec §8.1/§8.2. The server must
 * never scrape Amazon or Shein: Amazon URLs route to the SP-API
 * adapter, Shein URLs route to NO adapter at all (manual import only).
 */
import { describe, it, expect } from "vitest";
import {
  adapterFor,
  adapterIds,
  createAdapter,
  sourceAdapters,
  ImportError,
} from "../src/index";

describe("adapter registration", () => {
  it("registers all five adapters", () => {
    expect(adapterIds()).toEqual(["amazon-spapi", "1688-open", "manual-paste", "manual-csv", "generic-page"]);
    expect(sourceAdapters).toHaveLength(5);
  });

  it("routes Amazon product URLs and bare ASINs to the SP-API adapter", () => {
    expect(adapterFor("https://www.amazon.com/dp/B0TEST1234")?.id).toBe("amazon-spapi");
    expect(adapterFor("https://www.amazon.co.uk/gp/product/B0TEST1234")?.id).toBe("amazon-spapi");
    expect(adapterFor("B0TEST1234")?.id).toBe("amazon-spapi");
  });

  it("routes 1688 item URLs to the 1688 open-platform adapter", () => {
    expect(adapterFor("https://detail.1688.com/offer/123456789.html")?.id).toBe("1688-open");
  });

  it("routes Shein URLs to NO adapter — the server must not scrape Shein", () => {
    expect(adapterFor("https://www.shein.com/product-123.html")).toBeNull();
    expect(adapterFor("https://shein.com/foo")).toBeNull();
  });

  it("routes other http(s) product pages to the generic-page adapter", () => {
    expect(adapterFor("https://example.com/products/tee")?.id).toBe("generic-page");
    expect(adapterFor("http://shop.example.co.uk/item/1")?.id).toBe("generic-page");
  });

  it("routes manual: refs to the paste adapter and .csv to the CSV adapter", () => {
    expect(adapterFor('manual:{"title": "Tee"}')?.id).toBe("manual-paste");
    expect(adapterFor("https://example.com/file.csv")?.id).toBe("manual-csv");
  });

  it("returns null for unhandled refs", () => {
    expect(adapterFor("not a url at all")).toBeNull();
    expect(adapterFor("ftp://example.com/file")).toBeNull();
  });

  it("createAdapter builds a credential-less Amazon adapter that refuses with AuthFailed", async () => {
    const adapter = createAdapter("amazon-spapi", {});
    expect(adapter?.id).toBe("amazon-spapi");
    let caught: unknown;
    try {
      await adapter?.fetchProduct("https://www.amazon.com/dp/B0TEST1234");
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(ImportError);
    expect((caught as ImportError).kind).toBe("AuthFailed");
    expect((caught as Error).message).toMatch(/not configured/);
  });

  it("createAdapter returns null for an unknown adapter id", () => {
    expect(createAdapter("no-such-adapter")).toBeNull();
  });
});
