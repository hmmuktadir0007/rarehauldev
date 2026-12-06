/**
 * Tests for the client-safe source-import helpers (Phase 7, spec §8):
 * adapter auto-detection mirrors the server registry order, ref
 * parsing, BDT formatting and the duplicate-choice labels.
 */
import { describe, expect, it } from "vitest";
import {
  adapterLabel,
  adapterMeta,
  detectAdapterForRef,
  formatBdt,
  formatBdtShort,
  onDuplicateLabel,
  parseRefs,
  refsOverLimit,
} from "../source-import-ui";

describe("detectAdapterForRef", () => {
  it("detects Amazon hosts and bare ASINs as amazon-spapi", () => {
    expect(detectAdapterForRef("https://www.amazon.com/dp/B0EXAMPLE1")).toBe("amazon-spapi");
    expect(detectAdapterForRef("https://amazon.co.uk/dp/B0EXAMPLE1")).toBe("amazon-spapi");
    expect(detectAdapterForRef("B0EXAMPLE12".slice(0, 10))).toBe("amazon-spapi");
  });

  it("detects 1688 hosts and bare offer ids as 1688-open", () => {
    expect(detectAdapterForRef("https://detail.1688.com/offer/123456789.html")).toBe("1688-open");
    expect(detectAdapterForRef("123456789")).toBe("1688-open");
  });

  it("detects manual: refs and pasted JSON as manual-paste", () => {
    expect(detectAdapterForRef('manual:{"title": "Tee"}')).toBe("manual-paste");
    expect(detectAdapterForRef('{"title": "Tee", "variants": []}')).toBe("manual-paste");
  });

  it("detects .csv URLs as manual-csv, other http(s) URLs as generic-page", () => {
    expect(detectAdapterForRef("https://example.com/products.csv")).toBe("manual-csv");
    expect(detectAdapterForRef("https://example.com/products/tee")).toBe("generic-page");
    expect(detectAdapterForRef("http://127.0.0.1:4123/product")).toBe("generic-page");
  });

  it("detects shein.com as generic-page (the server refuses it with Unsupported)", () => {
    expect(detectAdapterForRef("https://www.shein.com/product-x.html")).toBe("generic-page");
  });

  it("falls back to manual-paste for bare text", () => {
    expect(detectAdapterForRef("some pasted csv text")).toBe("manual-paste");
  });
});

describe("adapterMeta", () => {
  it("marks Amazon and 1688 as not live, manual-paste and generic-page as live", () => {
    expect(adapterMeta("amazon-spapi")?.live).toBe(false);
    expect(adapterMeta("1688-open")?.live).toBe(false);
    expect(adapterMeta("manual-paste")?.live).toBe(true);
    expect(adapterMeta("generic-page")?.live).toBe(true);
    expect(adapterMeta("nope")).toBeNull();
  });

  it("labels unknown ids with the id itself", () => {
    expect(adapterLabel("generic-page")).toBe("Generic page");
    expect(adapterLabel("unknown-adapter")).toBe("unknown-adapter");
  });
});

describe("parseRefs", () => {
  it("splits lines, trims, drops blanks, keeps order", () => {
    expect(parseRefs("  https://a.example/x\n\nhttps://b.example/y\r\n  ")).toEqual([
      "https://a.example/x",
      "https://b.example/y",
    ]);
  });

  it("flags more than 100 refs", () => {
    expect(refsOverLimit(Array.from({ length: 100 }, (_, i) => `ref-${i}`))).toBe(false);
    expect(refsOverLimit(Array.from({ length: 101 }, (_, i) => `ref-${i}`))).toBe(true);
  });
});

describe("formatBdt", () => {
  it("formats integer paisa with the taka sign and grouping", () => {
    expect(formatBdt(125900)).toBe("৳1,259.00");
    expect(formatBdt(0)).toBe("৳0.00");
    expect(formatBdt(50)).toBe("৳0.50");
    expect(formatBdt(null)).toBe("—");
    expect(formatBdtShort(125900)).toBe("৳1,259");
    expect(formatBdtShort(null)).toBe("—");
  });
});

describe("onDuplicateLabel", () => {
  it("labels all three duplicate choices", () => {
    expect(onDuplicateLabel("prices")).toBe("Update prices and stock only");
    expect(onDuplicateLabel("everything")).toBe("Update everything");
    expect(onDuplicateLabel("skip")).toBe("Skip duplicates");
  });
});
