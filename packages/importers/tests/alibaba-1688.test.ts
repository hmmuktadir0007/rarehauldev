/**
 * 1688 open-platform adapter — spec §8.1/§8.2. Credential-gated
 * refusal, the request signer (cross-checked against an independent
 * MD5 computation), and the response mapper with a canned response.
 * No live network calls.
 *
 * Signing-caveat: the scheme follows the published 1688 docs but has
 * not been verified against the live sandbox (no credentials exist
 * yet) — see the adapter header.
 */
import { describe, it, expect } from "vitest";
import { createHash } from "node:crypto";
import {
  Alibaba1688Adapter,
  map1688Product,
  sign1688Params,
} from "../src/alibaba-1688";
import { ImportError } from "../src/types";

describe("Alibaba1688Adapter credential gating", () => {
  it("refuses without credentials, with a clear message", async () => {
    const adapter = new Alibaba1688Adapter(null);
    let caught: unknown;
    try {
      await adapter.fetchProduct("https://detail.1688.com/offer/123456789.html");
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(ImportError);
    expect((caught as ImportError).kind).toBe("AuthFailed");
    expect((caught as Error).message).toBe(
      "1688 open-platform credentials are not configured — add them in Settings → Import sources.",
    );
  });

  it("refuses when the access token is missing", async () => {
    const adapter = new Alibaba1688Adapter({ appKey: "key", appSecret: "secret" });
    let caught: unknown;
    try {
      await adapter.fetchProduct("https://detail.1688.com/offer/123456789.html");
    } catch (e) {
      caught = e;
    }
    expect((caught as ImportError).kind).toBe("AuthFailed");
    expect((caught as Error).message).toMatch(/access token is missing/);
  });

  it("canHandle accepts 1688 URLs only", () => {
    const adapter = new Alibaba1688Adapter(null);
    expect(adapter.canHandle("https://detail.1688.com/offer/123456789.html")).toBe(true);
    expect(adapter.canHandle("https://www.1688.com/")).toBe(true);
    expect(adapter.canHandle("https://example.com/offer/123456789.html")).toBe(false);
  });
});

describe("sign1688Params", () => {
  it("signs sorted key+value pairs wrapped in the app secret (MD5, uppercase)", () => {
    const params = { b: "2", a: "1", access_token: "tok" };
    const signed = sign1688Params(params, "SECRET");
    const expected = createHash("md5")
      .update("SECRET" + "a1" + "access_tokentok" + "b2" + "SECRET", "utf-8")
      .digest("hex")
      .toUpperCase();
    expect(signed).toBe(expected);
    expect(signed).toMatch(/^[0-9A-F]{32}$/);
  });

  it("never signs the sign parameter itself", () => {
    const base = sign1688Params({ a: "1" }, "SECRET");
    expect(sign1688Params({ a: "1", sign: "whatever" }, "SECRET")).toBe(base);
    expect(sign1688Params({ a: "1", _aop_signature: "whatever" }, "SECRET")).toBe(base);
  });

  it("is deterministic", () => {
    expect(sign1688Params({ a: "1" }, "S")).toBe(sign1688Params({ a: "1" }, "S"));
    expect(sign1688Params({ a: "1" }, "S")).not.toBe(sign1688Params({ a: "2" }, "S"));
  });
});

describe("map1688Product", () => {
  const canned = {
    result: {
      productID: "123456789",
      subject: "Men Cotton T-Shirt",
      description: "<p>Soft cotton tee.</p>",
      image: { images: [{ imageURI: "https://example.com/1.jpg" }, { imageURI: "https://example.com/2.jpg" }] },
      skuInfos: [
        {
          skuId: "SKU-1",
          price: "12.50",
          amountOnSale: 100,
          specAttributes: [
            { attributeName: "Size", attributeValue: "M" },
            { attributeName: "Colour", attributeValue: "Black" },
          ],
        },
        {
          skuId: "SKU-2",
          price: "12.50",
          amountOnSale: 50,
          specAttributes: [
            { attributeName: "Size", attributeValue: "L" },
            { attributeName: "Colour", attributeValue: "Black" },
          ],
        },
      ],
    },
  };

  it("maps title, images, SKUs, prices (CNY) and stock", () => {
    const raw = map1688Product(canned);
    expect(raw.title).toBe("Men Cotton T-Shirt");
    expect(raw.sourceSku).toBe("123456789");
    expect(raw.sourceUrl).toBe("https://detail.1688.com/offer/123456789.html");
    expect(raw.images).toHaveLength(2);
    expect(raw.variants).toHaveLength(2);
    expect(raw.variants[0]).toEqual({
      sku: "SKU-1",
      optionValues: { Size: "M", Colour: "Black" },
      pricePaisa: 1250,
      sourcePrice: 1250,
      sourceCurrency: "CNY",
      stock: 100,
    });
    expect(raw.variants[1].stock).toBe(50);
    expect(raw.rightsConfirmed).toBe(false);
  });

  it("falls back to a single variant from the product price", () => {
    const raw = map1688Product({
      result: { productID: "999", subject: "Plain Item", price: "5.00", image: { images: [] } },
    });
    expect(raw.variants).toHaveLength(1);
    expect(raw.variants[0].sourcePrice).toBe(500);
    expect(raw.variants[0].sourceCurrency).toBe("CNY");
  });

  it("fails clearly without a subject or productID", () => {
    expect(() => map1688Product({ result: { productID: "1" } })).toThrow(/no product subject/);
    expect(() => map1688Product({ result: { subject: "X" } })).toThrow(/no productID/);
  });
});

describe("Alibaba1688Adapter live flow (stubbed fetch)", () => {
  it("posts a signed request to the gateway and maps the response", async () => {
    const calls: Array<{ url: string; body: string }> = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      calls.push({ url, body: String(init?.body ?? "") });
      return new Response(
        JSON.stringify({
          result: { productID: "123456789", subject: "Stubbed 1688 Tee", price: "9.99", image: { images: [] } },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof fetch;
    const adapter = new Alibaba1688Adapter(
      { appKey: "APPKEY", appSecret: "APPSECRET", accessToken: "token-123" },
      { fetchImpl, now: () => 1700000000000 },
    );
    const raw = await adapter.fetchProduct("https://detail.1688.com/offer/123456789.html");
    expect(raw.title).toBe("Stubbed 1688 Tee");
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(
      "https://gw.open.1688.com/openapi/param2/1/com.alibaba.product/alibaba.product.get/APPKEY",
    );
    const body = new URLSearchParams(calls[0].body);
    expect(body.get("productID")).toBe("123456789");
    expect(body.get("access_token")).toBe("token-123");
    expect(body.get("_aop_signature")).toBe(
      sign1688Params(
        { access_token: "token-123", productID: "123456789", _aop_timestamp: "1700000000000" },
        "APPSECRET",
      ),
    );
  });
});
