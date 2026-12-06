/**
 * Generic-page adapter — spec §8.1: robots.txt gating, rate limiting,
 * JSON-LD mapping, blocked detection (403 / CAPTCHA / login redirect /
 * paywall), 24h response caching, and the no-scrape rule for
 * Amazon/1688/Shein.
 */
import { describe, it, expect } from "vitest";
import { GenericPageAdapter } from "../src/generic-page";
import { ImportError } from "../src/types";

const PRODUCT_HTML = `
<html><head>
<script type="application/ld+json">
{
  "@context": "https://schema.org",
  "@type": "Product",
  "name": "Example Tee",
  "description": "A soft tee.",
  "sku": "EX-TEE-1",
  "image": ["https://example.com/tee-1.jpg", "https://example.com/tee-2.jpg"],
  "offers": {
    "@type": "Offer",
    "price": "12.50",
    "priceCurrency": "USD",
    "sku": "EX-TEE-1-M",
    "availability": "https://schema.org/InStock"
  }
}
</script>
</head><body>Example Tee</body></html>`;

interface StubResponse {
  ok: boolean;
  status: number;
  url: string;
  text: () => Promise<string>;
  json: () => Promise<unknown>;
}

function stubResponse(status: number, body: string, url = ""): StubResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    url,
    text: async () => body,
    json: async () => JSON.parse(body),
  };
}

interface FetchCall {
  url: string;
  init: RequestInit | undefined;
}

/**
 * Build a stub fetch: `routes` maps a URL prefix to a response (or a
 * function of the call count). Every call is recorded. `now` is a
 * fake clock the adapter shares; `sleep` advances it.
 */
function setup(routes: Record<string, StubResponse | ((call: number) => StubResponse) | Error>) {
  const calls: FetchCall[] = [];
  const counts = new Map<string, number>();
  let now = 0;
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const key = Object.keys(routes).find((prefix) => url.startsWith(prefix));
    if (!key) throw new Error(`Unexpected fetch: ${url}`);
    const count = (counts.get(key) ?? 0) + 1;
    counts.set(key, count);
    const route = routes[key];
    if (route instanceof Error) throw route;
    const res = typeof route === "function" ? route(count) : route;
    return res as unknown as Response;
  }) as unknown as typeof fetch;
  const adapter = new GenericPageAdapter({
    fetchImpl,
    crawlerContact: "hello@rarehaul.store",
    now: () => now,
    sleep: async (ms) => {
      now += ms;
    },
  });
  return { adapter, calls, advance: (ms: number) => { now += ms; }, now: () => now };
}

const PAGE_URL = "https://example.com/products/tee";

describe("GenericPageAdapter.canHandle", () => {
  const adapter = new GenericPageAdapter();
  it("handles generic http(s) product pages", () => {
    expect(adapter.canHandle(PAGE_URL)).toBe(true);
  });
  it("refuses Amazon, 1688 and Shein hosts", () => {
    expect(adapter.canHandle("https://www.amazon.com/dp/B0TEST1234")).toBe(false);
    expect(adapter.canHandle("https://detail.1688.com/offer/123.html")).toBe(false);
    expect(adapter.canHandle("https://www.shein.com/x.html")).toBe(false);
  });
  it("uses the crawler user-agent with the contact email", () => {
    const withContact = new GenericPageAdapter({ crawlerContact: "hello@rarehaul.store" });
    expect(withContact.userAgent).toBe("RarehaulBot/1.0 (+hello@rarehaul.store)");
    expect(new GenericPageAdapter().userAgent).toBe("RarehaulBot/1.0");
  });
});

describe("GenericPageAdapter.fetchProduct — happy path", () => {
  it("maps JSON-LD Product data to a RawProduct", async () => {
    const { adapter, calls } = setup({
      "https://example.com/robots.txt": stubResponse(404, "Not Found"),
      [PAGE_URL]: stubResponse(200, PRODUCT_HTML, PAGE_URL),
    });
    const raw = await adapter.fetchProduct(PAGE_URL);
    expect(raw.title).toBe("Example Tee");
    expect(raw.description).toBe("A soft tee.");
    expect(raw.sourceSku).toBe("EX-TEE-1");
    expect(raw.sourceUrl).toBe(PAGE_URL);
    expect(raw.images).toHaveLength(2);
    expect(raw.variants).toEqual([
      { sku: "EX-TEE-1-M", optionValues: {}, pricePaisa: 1250, sourcePrice: 1250, sourceCurrency: "USD", stock: undefined },
    ]);
    expect(raw.rightsConfirmed).toBe(false);
    // The crawler user-agent was sent on both requests.
    expect(calls.every((c) => (c.init?.headers as Record<string, string>)["User-Agent"] === "RarehaulBot/1.0 (+hello@rarehaul.store)")).toBe(true);
  });

  it("maps several offers to one variant each (disambiguated by Offer)", async () => {
    const html = `
<html><head>
<script type="application/ld+json">
{
  "@context": "https://schema.org",
  "@type": "Product",
  "name": "Example Tee",
  "description": "A soft tee.",
  "sku": "EX-TEE-1",
  "image": ["https://example.com/tee-1.jpg"],
  "offers": [
    { "@type": "Offer", "price": "10.00", "priceCurrency": "USD", "sku": "EX-A" },
    { "@type": "Offer", "price": "11.00", "priceCurrency": "USD", "sku": "EX-B" }
  ]
}
</script>
</head><body>Example Tee</body></html>`;
    const { adapter } = setup({
      "https://example.com/robots.txt": stubResponse(404, "Not Found"),
      [PAGE_URL]: stubResponse(200, html, PAGE_URL),
    });
    const raw = await adapter.fetchProduct(PAGE_URL);
    expect(raw.variants).toHaveLength(2);
    expect(raw.variants[0].optionValues).toEqual({ Offer: "EX-A" });
    expect(raw.variants[0].sourcePrice).toBe(1000);
    expect(raw.variants[1].optionValues).toEqual({ Offer: "EX-B" });
    expect(raw.variants[1].sourcePrice).toBe(1100);
  });

  it("fails clearly when the page has no JSON-LD Product data", async () => {
    const { adapter } = setup({
      "https://example.com/robots.txt": stubResponse(404, "Not Found"),
      [PAGE_URL]: stubResponse(200, "<html><body>No structured data here</body></html>", PAGE_URL),
    });
    let caught: unknown;
    try {
      await adapter.fetchProduct(PAGE_URL);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(ImportError);
    expect((caught as ImportError).kind).toBe("ParseFailed");
    expect((caught as Error).message).toMatch(/JSON-LD/);
  });
});

describe("GenericPageAdapter.fetchProduct — robots.txt", () => {
  it("refuses a path disallowed for our user-agent", async () => {
    const { adapter } = setup({
      "https://example.com/robots.txt": stubResponse(200, "User-agent: *\nDisallow: /products/\n"),
      [PAGE_URL]: stubResponse(200, PRODUCT_HTML, PAGE_URL),
    });
    let caught: unknown;
    try {
      await adapter.fetchProduct(PAGE_URL);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(ImportError);
    expect((caught as ImportError).kind).toBe("Blocked");
    expect((caught as Error).message).toMatch(/robots\.txt/);
  });

  it("allows the fetch when robots.txt has no rules for us", async () => {
    const { adapter } = setup({
      "https://example.com/robots.txt": stubResponse(200, "User-agent: Googlebot\nDisallow: /\n"),
      [PAGE_URL]: stubResponse(200, PRODUCT_HTML, PAGE_URL),
    });
    expect((await adapter.fetchProduct(PAGE_URL)).title).toBe("Example Tee");
  });

  it("treats a robots.txt network failure as a NetworkError", async () => {
    const { adapter } = setup({
      "https://example.com/robots.txt": new Error("ECONNREFUSED"),
      [PAGE_URL]: stubResponse(200, PRODUCT_HTML, PAGE_URL),
    });
    let caught: unknown;
    try {
      await adapter.fetchProduct(PAGE_URL);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(ImportError);
    expect((caught as ImportError).kind).toBe("NetworkError");
  });
});

describe("GenericPageAdapter.fetchProduct — blocked detection", () => {
  it("marks 403 as Blocked", async () => {
    const { adapter } = setup({
      "https://example.com/robots.txt": stubResponse(404, "Not Found"),
      [PAGE_URL]: stubResponse(403, "Forbidden", PAGE_URL),
    });
    let caught: unknown;
    try {
      await adapter.fetchProduct(PAGE_URL);
    } catch (e) {
      caught = e;
    }
    expect((caught as ImportError).kind).toBe("Blocked");
  });

  it("marks a 404 page as NotFound", async () => {
    const { adapter } = setup({
      "https://example.com/robots.txt": stubResponse(404, "Not Found"),
      [PAGE_URL]: stubResponse(404, "Not Found", PAGE_URL),
    });
    let caught: unknown;
    try {
      await adapter.fetchProduct(PAGE_URL);
    } catch (e) {
      caught = e;
    }
    expect((caught as ImportError).kind).toBe("NotFound");
  });

  it("marks a CAPTCHA page as Blocked", async () => {
    const { adapter } = setup({
      "https://example.com/robots.txt": stubResponse(404, "Not Found"),
      [PAGE_URL]: stubResponse(200, "<html><body>Please complete the captcha to continue</body></html>", PAGE_URL),
    });
    let caught: unknown;
    try {
      await adapter.fetchProduct(PAGE_URL);
    } catch (e) {
      caught = e;
    }
    expect((caught as ImportError).kind).toBe("Blocked");
    expect((caught as Error).message).toMatch(/CAPTCHA/);
  });

  it("marks a redirect to a login page as Blocked and never follows it", async () => {
    const { adapter } = setup({
      "https://example.com/robots.txt": stubResponse(404, "Not Found"),
      [PAGE_URL]: stubResponse(200, PRODUCT_HTML, "https://example.com/login?next=/products/tee"),
    });
    let caught: unknown;
    try {
      await adapter.fetchProduct(PAGE_URL);
    } catch (e) {
      caught = e;
    }
    expect((caught as ImportError).kind).toBe("Blocked");
    expect((caught as Error).message).toMatch(/login/);
  });

  it("marks a 402 paywall as Blocked", async () => {
    const { adapter } = setup({
      "https://example.com/robots.txt": stubResponse(404, "Not Found"),
      [PAGE_URL]: stubResponse(402, "Payment Required", PAGE_URL),
    });
    let caught: unknown;
    try {
      await adapter.fetchProduct(PAGE_URL);
    } catch (e) {
      caught = e;
    }
    expect((caught as ImportError).kind).toBe("Blocked");
    expect((caught as Error).message).toMatch(/paywall/);
  });

  it("retries 429 three times with backoff, then reports RateLimited", async () => {
    const { adapter, calls } = setup({
      "https://example.com/robots.txt": stubResponse(404, "Not Found"),
      [PAGE_URL]: () => stubResponse(429, "Too Many Requests", PAGE_URL),
    });
    let caught: unknown;
    try {
      await adapter.fetchProduct(PAGE_URL);
    } catch (e) {
      caught = e;
    }
    expect((caught as ImportError).kind).toBe("RateLimited");
    expect(calls.filter((c) => c.url === PAGE_URL)).toHaveLength(4); // 1 try + 3 retries
  });

  it("recovers when a 429 clears on retry", async () => {
    const { adapter, calls } = setup({
      "https://example.com/robots.txt": stubResponse(404, "Not Found"),
      [PAGE_URL]: (count) =>
        count < 2 ? stubResponse(429, "Too Many Requests", PAGE_URL) : stubResponse(200, PRODUCT_HTML, PAGE_URL),
    });
    expect((await adapter.fetchProduct(PAGE_URL)).title).toBe("Example Tee");
    expect(calls.filter((c) => c.url === PAGE_URL)).toHaveLength(2);
  });
});

describe("GenericPageAdapter.fetchProduct — no-scrape + cache", () => {
  it("refuses Shein/Amazon URLs with an Unsupported message", async () => {
    const adapter = new GenericPageAdapter();
    for (const url of ["https://www.shein.com/x.html", "https://www.amazon.com/dp/B0TEST1234"]) {
      let caught: unknown;
      try {
        await adapter.fetchProduct(url);
      } catch (e) {
        caught = e;
      }
      expect((caught as ImportError).kind).toBe("Unsupported");
    }
  });

  it("caches a fetched page for 24h and refetches after expiry", async () => {
    const { adapter, calls, advance } = setup({
      "https://example.com/robots.txt": stubResponse(404, "Not Found"),
      [PAGE_URL]: stubResponse(200, PRODUCT_HTML, PAGE_URL),
    });
    await adapter.fetchProduct(PAGE_URL);
    await adapter.fetchProduct(PAGE_URL);
    expect(calls.filter((c) => c.url === PAGE_URL)).toHaveLength(1);
    advance(24 * 60 * 60 * 1000 + 1);
    await adapter.fetchProduct(PAGE_URL);
    expect(calls.filter((c) => c.url === PAGE_URL)).toHaveLength(2);
  });
});
