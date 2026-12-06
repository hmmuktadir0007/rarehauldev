/**
 * 1688 open-platform adapter ("1688-open", Phase 7) — spec §8.1/§8.2.
 * Uses the Alibaba.com / 1688 open platform with the store's own
 * credentials. The server NEVER scrapes 1688 pages.
 *
 * Request: POST to the 1688 API gateway
 * (gw.open.1688.com/openapi/param2/1/com.alibaba.product/
 * alibaba.product.get/{appKey}) with the item id; parameters are
 * signed with the app secret (see sign1688Params).
 *
 * Signing + endpoint caveat (same honesty rule as the Nagad adapter
 * in Phase 6): the scheme below follows the 1688 open-platform
 * documentation as published, but it has NOT been verified against
 * the live sandbox — no credentials exist yet. Confirm it against the
 * live sandbox once the store's credentials are added; until then the
 * adapter refuses without credentials and the mapper + signer are
 * covered by unit tests with canned responses.
 *
 * Without stored credentials fetchProduct throws AuthFailed with a
 * clear message.
 */
import { createHash } from "node:crypto";
import { ImportError, type RawProduct, type SourceAdapter } from "./types";
import { is1688Ref } from "./hosts";

export interface Alibaba1688Credentials {
  appKey: string;
  appSecret: string;
  /** OAuth access token for the 1688 open platform (may be empty until connected). */
  accessToken?: string;
}

const GATEWAY = "https://gw.open.1688.com/openapi/param2/1/com.alibaba.product/alibaba.product.get";

/** Accept camelCase or snake_case credential keys (both are stored). */
export function parse1688Credentials(record: Record<string, unknown>): Alibaba1688Credentials | null {
  const pick = (...keys: string[]): string | undefined => {
    for (const k of keys) {
      const v = record[k];
      if (typeof v === "string" && v.trim() !== "") return v.trim();
    }
    return undefined;
  };
  const appKey = pick("appKey", "app_key");
  const appSecret = pick("appSecret", "app_secret");
  if (!appKey || !appSecret) return null;
  return { appKey, appSecret, accessToken: pick("accessToken", "access_token") };
}

/**
 * 1688 open-platform request signing (per their published scheme):
 * sort the parameters by key, concatenate key+value pairs, and take
 * MD5(appSecret + concatenated + appSecret) as uppercase hex.
 * The `sign` parameter itself is never part of the input.
 */
export function sign1688Params(params: Record<string, string>, appSecret: string): string {
  const concatenated = Object.keys(params)
    .filter((k) => k !== "sign" && k !== "_aop_signature")
    .sort()
    .map((k) => `${k}${params[k]}`)
    .join("");
  return createHash("md5").update(`${appSecret}${concatenated}${appSecret}`, "utf-8").digest("hex").toUpperCase();
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

function priceToMinorUnits(price: unknown): number | null {
  if (typeof price === "number" && Number.isFinite(price) && price >= 0) return Math.round(price * 100);
  if (typeof price === "string") {
    const cleaned = price.trim().replace(/,/g, "");
    if (/^\d+(\.\d{1,2})?$/.test(cleaned)) {
      const [whole, frac = ""] = cleaned.split(".");
      return Number(whole) * 100 + Number(frac.padEnd(2, "0"));
    }
  }
  return null;
}

/**
 * Map a 1688 `alibaba.product.get` response to a RawProduct. Exported
 * for tests. Prices are CNY (the 1688 open platform reports CNY).
 */
export function map1688Product(json: unknown): RawProduct {
  const root = asRecord(json) ?? {};
  const result = asRecord(root.result) ?? asRecord(root) ?? {};
  const title = asString(result.subject);
  if (!title) {
    throw new ImportError("ParseFailed", "The 1688 response has no product subject (title).");
  }
  const description = asString(result.description) ?? "";
  const images: RawProduct["images"] = [];
  const imageNode = asRecord(result.image);
  const imageList = imageNode ? imageNode.images : undefined;
  if (Array.isArray(imageList)) {
    for (const img of imageList) {
      const url = asString(asRecord(img)?.imageURI) ?? asString(asRecord(img)?.url);
      if (url && /^https?:\/\//.test(url)) images.push({ url, altText: title });
      if (images.length >= 20) break;
    }
  }
  const productId = asString(result.productID) ?? asString(result.productId) ?? "";
  if (!productId) {
    throw new ImportError("ParseFailed", "The 1688 response has no productID.");
  }
  const skuInfos = Array.isArray(result.skuInfos) ? result.skuInfos : [];
  let variants: RawProduct["variants"];
  if (skuInfos.length === 0) {
    const sourcePrice = priceToMinorUnits(result.price) ?? priceToMinorUnits(asRecord(result.priceRange)?.price);
    variants = [
      {
        sku: productId,
        optionValues: {},
        pricePaisa: sourcePrice ?? 0,
        sourcePrice,
        sourceCurrency: "CNY",
        stock: undefined,
      },
    ];
  } else {
    variants = skuInfos.map((entry, i) => {
      const skuRecord = asRecord(entry) ?? {};
      const optionValues: Record<string, string> = {};
      const specAttrs = skuRecord.specAttributes ?? skuRecord.attributes;
      if (Array.isArray(specAttrs)) {
        for (const attr of specAttrs) {
          const attrRecord = asRecord(attr) ?? {};
          const name = asString(attrRecord.attributeName);
          const value = asString(attrRecord.attributeValue);
          if (name && value) optionValues[name] = value;
        }
      }
      const sourcePrice = priceToMinorUnits(skuRecord.price);
      const sku = asString(skuRecord.skuId) ?? `${productId}-${i + 1}`;
      const stock =
        typeof skuRecord.amountOnSale === "number" && Number.isInteger(skuRecord.amountOnSale) && skuRecord.amountOnSale >= 0
          ? skuRecord.amountOnSale
          : undefined;
      return {
        sku,
        optionValues,
        pricePaisa: sourcePrice ?? 0,
        sourcePrice,
        sourceCurrency: "CNY",
        stock,
      };
    });
  }
  return {
    sourceUrl: `https://detail.1688.com/offer/${productId}.html`,
    sourceSku: productId,
    title,
    description,
    images: images.slice(0, 20),
    variants,
    rightsConfirmed: false,
  };
}

/** Extract the numeric offer id from a 1688 item/detail URL. */
export function extract1688OfferId(ref: string): string | null {
  try {
    const url = new URL(ref.trim());
    const match = url.pathname.match(/(\d{6,})\.html$/);
    if (match) return match[1];
    const offerId = url.searchParams.get("offerId") ?? url.searchParams.get("id");
    if (offerId && /^\d+$/.test(offerId)) return offerId;
  } catch {
    return null;
  }
  return null;
}

export interface Alibaba1688AdapterDeps {
  fetchImpl?: typeof fetch;
  now?: () => number;
}

export class Alibaba1688Adapter implements SourceAdapter {
  readonly id = "1688-open";
  readonly capabilities = { variants: true, images: true, stock: true, price: true };

  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;

  constructor(
    private readonly credentials: Alibaba1688Credentials | null = null,
    deps: Alibaba1688AdapterDeps = {},
  ) {
    this.fetchImpl = deps.fetchImpl ?? fetch;
    this.now = deps.now ?? (() => Date.now());
  }

  canHandle(ref: string): boolean {
    return is1688Ref(ref);
  }

  async fetchProduct(ref: string): Promise<RawProduct> {
    if (!this.credentials) {
      throw new ImportError(
        "AuthFailed",
        "1688 open-platform credentials are not configured — add them in Settings → Import sources.",
      );
    }
    if (!this.credentials.accessToken) {
      throw new ImportError(
        "AuthFailed",
        "1688 open-platform access token is missing — connect the 1688 app in Settings → Import sources.",
      );
    }
    const offerId = extract1688OfferId(ref);
    if (!offerId) {
      throw new ImportError("ParseFailed", `Could not find a 1688 offer id in "${ref}".`);
    }
    const params: Record<string, string> = {
      access_token: this.credentials.accessToken,
      productID: offerId,
      _aop_timestamp: String(this.now()),
    };
    params._aop_signature = sign1688Params(params, this.credentials.appSecret);
    let response: Response;
    try {
      response = await this.fetchImpl(`${GATEWAY}/${this.credentials.appKey}`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(params).toString(),
      });
    } catch (e) {
      throw new ImportError(
        "NetworkError",
        `Could not reach the 1688 open platform: ${e instanceof Error ? e.message : "network error"}`,
      );
    }
    if (response.status === 401 || response.status === 403) {
      throw new ImportError(
        "AuthFailed",
        "1688 rejected the stored credentials (401/403) — check the app key, secret and access token in Settings → Import sources.",
      );
    }
    if (response.status === 404) {
      throw new ImportError("NotFound", `No 1688 product found for offer ${offerId}.`);
    }
    if (response.status === 429) {
      throw new ImportError("RateLimited", "1688 is rate-limiting requests — try again later.");
    }
    if (!response.ok) {
      throw new ImportError("NetworkError", `1688 open platform returned HTTP ${response.status} for offer ${offerId}.`);
    }
    const json = (await response.json()) as unknown;
    return map1688Product(json);
  }
}
