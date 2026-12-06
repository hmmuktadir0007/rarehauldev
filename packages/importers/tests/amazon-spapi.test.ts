/**
 * Amazon SP-API adapter — spec §8.1/§8.2. Credential-gated refusal,
 * the SigV4 signer with fixed inputs (canonical request pinned to the
 * AWS-documented example; the signature cross-checked against an
 * independent HMAC chain), and the catalog-response mapper with a
 * canned response. No live network calls.
 */
import { describe, it, expect } from "vitest";
import { createHmac } from "node:crypto";
import {
  AmazonSpApiAdapter,
  mapAmazonCatalogItem,
  signAwsRequest,
  buildCanonicalRequest,
} from "../src/amazon-spapi";
import { ImportError } from "../src/types";

describe("AmazonSpApiAdapter credential gating", () => {
  it("refuses without credentials, with a clear message", async () => {
    const adapter = new AmazonSpApiAdapter(null);
    let caught: unknown;
    try {
      await adapter.fetchProduct("https://www.amazon.com/dp/B0TEST1234");
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(ImportError);
    expect((caught as ImportError).kind).toBe("AuthFailed");
    expect((caught as Error).message).toBe(
      "Amazon SP-API credentials are not configured — add them in Settings → Import sources.",
    );
  });

  it("refuses without signing keys even when LWA credentials exist", async () => {
    const adapter = new AmazonSpApiAdapter({
      refreshToken: "rt",
      clientId: "cid",
      clientSecret: "csecret",
    });
    let caught: unknown;
    try {
      await adapter.fetchProduct("B0TEST1234");
    } catch (e) {
      caught = e;
    }
    expect((caught as ImportError).kind).toBe("AuthFailed");
    expect((caught as Error).message).toMatch(/signing keys/);
  });

  it("canHandle accepts Amazon URLs and bare ASINs only", () => {
    const adapter = new AmazonSpApiAdapter(null);
    expect(adapter.canHandle("https://www.amazon.com/dp/B0TEST1234")).toBe(true);
    expect(adapter.canHandle("B0TEST1234")).toBe(true);
    expect(adapter.canHandle("https://example.com/dp/B0TEST1234")).toBe(false);
    expect(adapter.canHandle("not-an-asin")).toBe(false);
  });
});

describe("SigV4 signer", () => {
  const input = {
    method: "GET",
    host: "host.foo.com",
    path: "/",
    query: { Param1: "value1" },
    headers: { host: "host.foo.com", "x-amz-date": "20150830T123600Z" },
    body: "",
    accessKey: "AKIDEXAMPLE",
    secretKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
    region: "us-east-1",
    service: "host",
    amzDate: "20150830T123600Z",
  };

  it("builds the AWS-documented canonical request for get-vanilla-query", () => {
    const { canonicalRequest } = buildCanonicalRequest(input);
    expect(canonicalRequest).toBe(
      [
        "GET",
        "/",
        "Param1=value1",
        "host:host.foo.com",
        "x-amz-date:20150830T123600Z",
        "",
        "host;x-amz-date",
        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      ].join("\n"),
    );
  });

  it("sorts query parameters in the canonical request", () => {
    const { canonicalRequest } = buildCanonicalRequest({
      ...input,
      query: { b: "2", a: "1" },
    });
    expect(canonicalRequest.split("\n")[2]).toBe("a=1&b=2");
  });

  it("produces a signature matching an independent HMAC chain", () => {
    const { signature, stringToSign } = signAwsRequest(input);
    expect(signature).toMatch(/^[0-9a-f]{64}$/);
    expect(stringToSign.split("\n").slice(0, 3)).toEqual([
      "AWS4-HMAC-SHA256",
      "20150830T123600Z",
      "20150830/us-east-1/host/aws4_request",
    ]);
    // Independent chain, written straight from the AWS spec.
    const hmac = (key: Buffer | string, data: string) =>
      createHmac("sha256", key).update(data, "utf-8").digest();
    const kDate = hmac(`AWS4${input.secretKey}`, "20150830");
    const kRegion = hmac(kDate, "us-east-1");
    const kService = hmac(kRegion, "host");
    const kSigning = hmac(kService, "aws4_request");
    const expected = hmac(kSigning, stringToSign).toString("hex");
    expect(signature).toBe(expected);
  });

  it("is deterministic and changes with the key", () => {
    const a = signAwsRequest(input).signature;
    const b = signAwsRequest(input).signature;
    const c = signAwsRequest({ ...input, secretKey: "different-secret-key" }).signature;
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });

  it("sets the Authorization header in the documented form", () => {
    const { headers } = signAwsRequest(input);
    expect(headers.Authorization).toMatch(
      /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/20150830\/us-east-1\/host\/aws4_request, SignedHeaders=host;x-amz-date, Signature=[0-9a-f]{64}$/,
    );
    expect(headers["x-amz-date"]).toBe("20150830T123600Z");
  });
});

describe("mapAmazonCatalogItem", () => {
  const canned = {
    summaries: [{ itemName: "Classic Cotton Tee", brand: "Rarehaul" }],
    images: [
      { images: [{ link: "https://example.com/a.jpg", height: 500, width: 500 }] },
      { images: [{ link: "https://example.com/b.jpg", height: 500, width: 500 }] },
    ],
    attributes: {
      size: [{ value: "M" }, { value: "L" }],
      color: [{ value: "Black" }],
      bullet_point: [{ value: "Soft combed cotton" }],
    },
    identifiers: [
      { identifiers: [{ identifier: "B0TEST1234", identifierType: "ASIN" }] },
    ],
  };

  it("maps title, images, identifiers and size/colour variants", () => {
    const raw = mapAmazonCatalogItem(canned, "B0TEST1234");
    expect(raw.title).toBe("Classic Cotton Tee");
    expect(raw.sourceSku).toBe("B0TEST1234");
    expect(raw.sourceUrl).toBe("https://www.amazon.com/dp/B0TEST1234");
    expect(raw.images).toHaveLength(2);
    expect(raw.description).toBe("Soft combed cotton");
    expect(raw.variants).toHaveLength(2);
    expect(raw.variants[0].optionValues).toEqual({ Size: "M", Colour: "Black" });
    expect(raw.variants[1].optionValues).toEqual({ Size: "L", Colour: "Black" });
    // The Catalog Items endpoint returns no price.
    expect(raw.variants[0].sourcePrice).toBeNull();
    expect(raw.variants[0].sourceCurrency).toBe("");
    expect(raw.rightsConfirmed).toBe(false);
  });

  it("falls back to a single variant when no size/colour attributes exist", () => {
    const raw = mapAmazonCatalogItem(
      { summaries: [{ itemName: "Plain Mug" }], identifiers: [] },
      "B0MUG00001",
    );
    expect(raw.variants).toHaveLength(1);
    expect(raw.variants[0].sku).toBe("B0MUG00001");
    expect(raw.variants[0].optionValues).toEqual({});
  });

  it("fails clearly when the catalog response has no item name", () => {
    expect(() => mapAmazonCatalogItem({ summaries: [] }, "B0TEST1234")).toThrow(/no item name/);
  });
});

describe("AmazonSpApiAdapter live flow (stubbed fetch)", () => {
  it("exchanges the LWA token, signs the catalog call and maps the response", async () => {
    const calls: string[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      calls.push(url);
      if (url === "https://api.amazon.com/auth/o2/token") {
        return new Response(JSON.stringify({ access_token: "Atza|token" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      const headers = (init?.headers ?? {}) as Record<string, string>;
      expect(headers.Authorization).toMatch(/^AWS4-HMAC-SHA256 /);
      expect(headers["x-amz-access-token"]).toBe("Atza|token");
      expect(url).toContain("/catalog/2022-04-01/items/B0TEST1234");
      expect(url).toContain("marketplaceIds=ATVPDKIKX0DER");
      return new Response(
        JSON.stringify({ summaries: [{ itemName: "Stubbed Tee" }], images: [], attributes: {}, identifiers: [] }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof fetch;
    const adapter = new AmazonSpApiAdapter(
      {
        refreshToken: "rt",
        clientId: "cid",
        clientSecret: "csecret",
        accessKeyId: "AKIDEXAMPLE",
        secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
      },
      { fetchImpl, now: () => new Date("2026-12-06T10:00:00Z") },
    );
    const raw = await adapter.fetchProduct("B0TEST1234");
    expect(raw.title).toBe("Stubbed Tee");
    expect(calls).toHaveLength(2);
  });

  it("turns an LWA rejection into AuthFailed", async () => {
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 })) as unknown as typeof fetch;
    const adapter = new AmazonSpApiAdapter(
      {
        refreshToken: "bad",
        clientId: "cid",
        clientSecret: "csecret",
        accessKeyId: "AKIDEXAMPLE",
        secretAccessKey: "secret",
      },
      { fetchImpl },
    );
    let caught: unknown;
    try {
      await adapter.fetchProduct("B0TEST1234");
    } catch (e) {
      caught = e;
    }
    expect((caught as ImportError).kind).toBe("AuthFailed");
  });
});
