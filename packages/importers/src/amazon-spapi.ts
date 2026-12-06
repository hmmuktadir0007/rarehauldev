/**
 * Amazon SP-API adapter ("amazon-spapi", Phase 7) — spec §8.1/§8.2.
 * Uses the official Selling Partner API with the store's own
 * credentials. The server NEVER scrapes Amazon pages.
 *
 * Flow: LWA token exchange (refresh token → access token), then a
 * SigV4-signed GET to the Catalog Items endpoint
 * (/catalog/2022-04-01/items/{asin}?marketplaceIds=...&includedData=
 * summaries,images,attributes,identifiers).
 *
 * Without stored credentials fetchProduct throws AuthFailed with a
 * clear message. The Catalog Items endpoint returns NO price, so
 * variants carry sourcePrice null and the review queue asks the admin
 * to enter prices (capabilities.price is false, honestly).
 *
 * The SigV4 signer is a pure function (signAwsRequest) unit-tested
 * with fixed inputs; no live network calls happen in tests.
 */
import { createHash, createHmac } from "node:crypto";
import { ImportError, type RawProduct, type SourceAdapter } from "./types";
import { extractAsin, isAmazonRef } from "./hosts";

export interface AmazonCredentials {
  refreshToken: string;
  clientId: string;
  clientSecret: string;
  /** SP-API IAM access key (signing). */
  accessKeyId?: string;
  /** SP-API IAM secret key (signing). */
  secretAccessKey?: string;
  /** AWS region, e.g. us-east-1 (default). */
  region?: string;
  /** Marketplace id, e.g. ATVPDKIKX0DER = amazon.com (default). */
  marketplaceId?: string;
}

const LWA_TOKEN_URL = "https://api.amazon.com/auth/o2/token";
const DEFAULT_MARKETPLACE_ID = "ATVPDKIKX0DER"; // amazon.com
const DEFAULT_REGION = "us-east-1";

function spApiHost(region: string): string {
  if (region.startsWith("eu-")) return "sellingpartnerapi-eu.amazon.com";
  if (region.startsWith("ap-") || region.startsWith("cn-")) return "sellingpartnerapi-fe.amazon.com";
  return "sellingpartnerapi-na.amazon.com";
}

/** Accept camelCase or snake_case credential keys (both are stored). */
export function parseAmazonCredentials(record: Record<string, unknown>): AmazonCredentials | null {
  const pick = (...keys: string[]): string | undefined => {
    for (const k of keys) {
      const v = record[k];
      if (typeof v === "string" && v.trim() !== "") return v.trim();
    }
    return undefined;
  };
  const refreshToken = pick("refreshToken", "refresh_token");
  const clientId = pick("clientId", "client_id");
  const clientSecret = pick("clientSecret", "client_secret");
  if (!refreshToken || !clientId || !clientSecret) return null;
  return {
    refreshToken,
    clientId,
    clientSecret,
    accessKeyId: pick("accessKeyId", "access_key_id"),
    secretAccessKey: pick("secretAccessKey", "secret_access_key"),
    region: pick("region"),
    marketplaceId: pick("marketplaceId", "marketplace_id"),
  };
}

/* ------------------------------------------------------------------ */
/* AWS Signature Version 4 (pure)                                      */
/* ------------------------------------------------------------------ */

export interface SigV4Input {
  method: string;
  host: string;
  path: string;
  query: Record<string, string>;
  headers: Record<string, string>;
  body?: string;
  accessKey: string;
  secretKey: string;
  region: string;
  service: string;
  /** e.g. "20150830T123600Z". */
  amzDate: string;
}

function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf-8").digest("hex");
}

function hmac(key: Buffer | string, text: string): Buffer {
  return createHmac("sha256", key).update(text, "utf-8").digest();
}

function encodeUriComponentStrict(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

export function buildCanonicalRequest(input: SigV4Input): {
  canonicalRequest: string;
  signedHeaders: string;
  payloadHash: string;
} {
  const canonicalUri = input.path
    .split("/")
    .map((seg) => encodeUriComponentStrict(seg))
    .join("/");
  const canonicalQuery = Object.keys(input.query)
    .sort()
    .map((k) => `${encodeUriComponentStrict(k)}=${encodeUriComponentStrict(input.query[k])}`)
    .join("&");
  const headerNames = Object.keys(input.headers)
    .map((k) => k.toLowerCase())
    .sort();
  const headerMap = new Map(Object.entries(input.headers).map(([k, v]) => [k.toLowerCase(), v.trim()]));
  const canonicalHeaders = headerNames.map((n) => `${n}:${headerMap.get(n) ?? ""}\n`).join("");
  const signedHeaders = headerNames.join(";");
  const payloadHash = sha256Hex(input.body ?? "");
  const canonicalRequest = [
    input.method.toUpperCase(),
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");
  return { canonicalRequest, signedHeaders, payloadHash };
}

/**
 * Sign a request with AWS Signature Version 4. Returns the headers to
 * send (including Authorization + x-amz-date) plus the intermediate
 * values, so tests can pin the canonical request and the signature.
 */
export function signAwsRequest(input: SigV4Input): {
  headers: Record<string, string>;
  canonicalRequest: string;
  stringToSign: string;
  signature: string;
} {
  const dateStamp = input.amzDate.slice(0, 8);
  const scope = `${dateStamp}/${input.region}/${input.service}/aws4_request`;
  const { canonicalRequest, signedHeaders } = buildCanonicalRequest(input);
  const stringToSign = ["AWS4-HMAC-SHA256", input.amzDate, scope, sha256Hex(canonicalRequest)].join("\n");
  const kDate = hmac(`AWS4${input.secretKey}`, dateStamp);
  const kRegion = hmac(kDate, input.region);
  const kService = hmac(kRegion, input.service);
  const kSigning = hmac(kService, "aws4_request");
  const signature = hmac(kSigning, stringToSign).toString("hex");
  const authorization =
    `AWS4-HMAC-SHA256 Credential=${input.accessKey}/${scope}, ` +
    `SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return {
    headers: { ...input.headers, "x-amz-date": input.amzDate, Authorization: authorization },
    canonicalRequest,
    stringToSign,
    signature,
  };
}

/* ------------------------------------------------------------------ */
/* Catalog Items response mapping (pure)                               */
/* ------------------------------------------------------------------ */

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

function attributeValues(attributes: Record<string, unknown>, ...names: string[]): string[] {
  for (const name of names) {
    const key = Object.keys(attributes).find((k) => k.toLowerCase() === name.toLowerCase());
    if (!key) continue;
    const list = attributes[key];
    if (!Array.isArray(list)) continue;
    const values = list
      .map((entry) => {
        const r = asRecord(entry);
        return r ? asString(r.value) : undefined;
      })
      .filter((v): v is string => Boolean(v));
    if (values.length > 0) return values;
  }
  return [];
}

/**
 * Map an SP-API Catalog Items 2022-04-01 response to a RawProduct.
 * The endpoint returns no price, so every variant has sourcePrice null
 * and the review queue asks the admin to enter prices.
 */
export function mapAmazonCatalogItem(json: unknown, asin: string): RawProduct {
  const root = asRecord(json) ?? {};
  const summaries = Array.isArray(root.summaries) ? root.summaries : [];
  const summary = asRecord(summaries[0]) ?? {};
  const title = asString(summary.itemName);
  if (!title) {
    throw new ImportError("ParseFailed", "The Amazon catalog response has no item name for this ASIN.");
  }
  const attributes = asRecord(root.attributes) ?? {};
  const description =
    attributeValues(attributes, "product_description", "bullet_point").join("\n") || "";
  const images: RawProduct["images"] = [];
  const imageSets = Array.isArray(root.images) ? root.images : [];
  const imageEntries: unknown[] = [];
  for (const set of imageSets) {
    const setRecord = asRecord(set);
    const inner = setRecord ? setRecord.images : undefined;
    if (Array.isArray(inner)) imageEntries.push(...inner);
    else {
      const innerRecord = asRecord(inner);
      if (innerRecord) imageEntries.push(...Object.values(innerRecord));
    }
  }
  for (const img of imageEntries) {
    const imgRecord = asRecord(img);
    const link = imgRecord ? asString(imgRecord.link) : undefined;
    if (link && /^https?:\/\//.test(link)) images.push({ url: link, altText: title });
    if (images.length >= 20) break;
  }
  // Identifiers → source SKU (prefer the ASIN itself).
  let sourceSku = asin;
  const identifierSets = Array.isArray(root.identifiers) ? root.identifiers : [];
  const identifierEntries: unknown[] = [];
  for (const set of identifierSets) {
    const setRecord = asRecord(set);
    const inner = setRecord ? setRecord.identifiers : undefined;
    if (Array.isArray(inner)) identifierEntries.push(...inner);
    else {
      const innerRecord = asRecord(inner);
      if (innerRecord) identifierEntries.push(...Object.values(innerRecord).flat());
    }
  }
  for (const entry of identifierEntries) {
    const entryRecord = asRecord(entry);
    const type = entryRecord ? asString(entryRecord.identifierType) : undefined;
    const value = entryRecord ? asString(entryRecord.identifier) : undefined;
    if (type === "ASIN" && value) sourceSku = value;
  }
  // Variants from size/colour attributes when present (cartesian grid,
  // capped like the catalogue limit); otherwise a single variant.
  const sizes = attributeValues(attributes, "size");
  const colours = attributeValues(attributes, "color", "colour");
  const combos: Array<Record<string, string>> = [];
  if (sizes.length > 0 || colours.length > 0) {
    const sizeList = sizes.length > 0 ? sizes : [""];
    const colourList = colours.length > 0 ? colours : [""];
    for (const size of sizeList) {
      for (const colour of colourList) {
        if (combos.length >= 100) break;
        const optionValues: Record<string, string> = {};
        if (size) optionValues.Size = size;
        if (colour) optionValues.Colour = colour;
        combos.push(optionValues);
      }
    }
  } else {
    combos.push({});
  }
  const variants = combos.map((optionValues, i) => ({
    sku: combos.length > 1 ? `${asin}-${i + 1}` : asin,
    optionValues,
    pricePaisa: 0,
    sourcePrice: null,
    sourceCurrency: "",
    stock: undefined,
  }));
  return {
    sourceUrl: `https://www.amazon.com/dp/${asin}`,
    sourceSku,
    title,
    description,
    images: images.slice(0, 20),
    variants,
    rightsConfirmed: false,
  };
}

/* ------------------------------------------------------------------ */
/* Adapter                                                             */
/* ------------------------------------------------------------------ */

export interface AmazonSpApiAdapterDeps {
  fetchImpl?: typeof fetch;
  now?: () => Date;
}

export class AmazonSpApiAdapter implements SourceAdapter {
  readonly id = "amazon-spapi";
  /** price: false — the Catalog Items endpoint returns no price. */
  readonly capabilities = { variants: true, images: true, stock: false, price: false };

  private readonly fetchImpl: typeof fetch;
  private readonly now: () => Date;

  constructor(
    private readonly credentials: AmazonCredentials | null = null,
    deps: AmazonSpApiAdapterDeps = {},
  ) {
    this.fetchImpl = deps.fetchImpl ?? fetch;
    this.now = deps.now ?? (() => new Date());
  }

  canHandle(ref: string): boolean {
    return isAmazonRef(ref);
  }

  private async exchangeLwaToken(): Promise<string> {
    const creds = this.credentials as AmazonCredentials;
    const body = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: creds.refreshToken,
      client_id: creds.clientId,
      client_secret: creds.clientSecret,
    });
    let response: Response;
    try {
      response = await this.fetchImpl(LWA_TOKEN_URL, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: body.toString(),
      });
    } catch (e) {
      throw new ImportError(
        "NetworkError",
        `Could not reach Amazon's login service: ${e instanceof Error ? e.message : "network error"}`,
      );
    }
    if (!response.ok) {
      throw new ImportError(
        "AuthFailed",
        "Amazon rejected the stored SP-API credentials — check the refresh token, client ID and client secret in Settings → Import sources.",
      );
    }
    const data = (await response.json()) as Record<string, unknown>;
    const token = asString(data.access_token);
    if (!token) {
      throw new ImportError("AuthFailed", "Amazon's login service returned no access token.");
    }
    return token;
  }

  async fetchProduct(ref: string): Promise<RawProduct> {
    if (!this.credentials) {
      throw new ImportError(
        "AuthFailed",
        "Amazon SP-API credentials are not configured — add them in Settings → Import sources.",
      );
    }
    if (!this.credentials.accessKeyId || !this.credentials.secretAccessKey) {
      throw new ImportError(
        "AuthFailed",
        "Amazon SP-API signing keys (access key ID + secret access key) are not configured — add them in Settings → Import sources.",
      );
    }
    const asin = extractAsin(ref);
    if (!asin) {
      throw new ImportError("ParseFailed", `Could not find an ASIN in "${ref}".`);
    }
    const region = this.credentials.region ?? DEFAULT_REGION;
    const marketplaceId = this.credentials.marketplaceId ?? DEFAULT_MARKETPLACE_ID;
    const host = spApiHost(region);
    const accessToken = await this.exchangeLwaToken();
    const path = `/catalog/2022-04-01/items/${asin}`;
    const query = {
      marketplaceIds: marketplaceId,
      includedData: "summaries,images,attributes,identifiers",
    };
    const amzDate = this.now().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
    const { headers } = signAwsRequest({
      method: "GET",
      host,
      path,
      query,
      headers: { host, "x-amz-access-token": accessToken },
      body: "",
      accessKey: this.credentials.accessKeyId,
      secretKey: this.credentials.secretAccessKey,
      region,
      service: "execute-api",
      amzDate,
    });
    let response: Response;
    try {
      const queryString = new URLSearchParams(query).toString();
      response = await this.fetchImpl(`https://${host}${path}?${queryString}`, {
        method: "GET",
        headers,
      });
    } catch (e) {
      throw new ImportError(
        "NetworkError",
        `Could not reach the Amazon SP-API: ${e instanceof Error ? e.message : "network error"}`,
      );
    }
    if (response.status === 401 || response.status === 403) {
      throw new ImportError(
        "AuthFailed",
        "Amazon rejected the SP-API request (401/403) — the stored credentials may lack Catalog Items access.",
      );
    }
    if (response.status === 404) {
      throw new ImportError("NotFound", `No Amazon catalog item found for ASIN ${asin}.`);
    }
    if (response.status === 429) {
      throw new ImportError("RateLimited", "Amazon is rate-limiting SP-API requests — try again later.");
    }
    if (!response.ok) {
      throw new ImportError("NetworkError", `Amazon SP-API returned HTTP ${response.status} for ASIN ${asin}.`);
    }
    const json = (await response.json()) as unknown;
    return mapAmazonCatalogItem(json, asin);
  }
}
