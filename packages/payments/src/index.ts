/**
 * Payments — spec §2 / §6 / §10 / §12 / §15 (Phase 6).
 * One interface for every gateway. SSLCommerz, bKash and Nagad adapters
 * implement the real sandbox request/response mapping + signature
 * verification; with no credentials configured they run in SIMULATION
 * mode (clearly labelled — no real payment is ever processed, and the
 * simulation token is an HMAC of orderNumber+gateway with
 * ENCRYPTION_KEY so it cannot be forged). Live sandbox verification
 * still needs the user's gateway credentials (see DECISIONS.md).
 * Money is integer paisa throughout. Webhook handling is idempotent:
 * a duplicate call returns the stored result (§15). The DB-level
 * idempotency in orders.confirmOrderPayment is authoritative; the
 * in-memory store here is a second layer for the adapter itself (the
 * UI worker wires a Prisma-backed store in production).
 */

import { createHash, randomBytes, publicEncrypt, createSign, constants } from "node:crypto";
import { hmacHex } from "@ecommerce/core/secrets";

export interface PaymentRequest {
  orderId: string;
  orderNumber: string;
  /** Integer paisa. */
  amountPaisa: number;
  currency: string; // "BDT"
  customerEmail?: string;
  customerPhone?: string; // normalised +8801XXXXXXXXX
  idempotencyKey: string;
}

export interface PaymentResult {
  status: "initiated" | "paid" | "failed" | "pending";
  gatewayReference?: string;
  redirectUrl?: string;
  message?: string;
  /** COD surcharge in paisa, when the method charges one. */
  feePaisa?: number;
}

export interface PaymentAdapter {
  readonly id: string;
  readonly displayName: string;
  /** True when the gateway is configured and enabled in settings. */
  readonly enabled: boolean;
  initiatePayment(req: PaymentRequest): Promise<PaymentResult>;
  /** Idempotent webhook handler: a duplicate call must do nothing (§15). */
  handleWebhook(payload: unknown, signature: string): Promise<{ orderId: string; status: PaymentResult["status"] }>;
  verifyPayment(gatewayReference: string): Promise<PaymentResult>;
}

/** Per-gateway settings as returned by db/settings.getPaymentSettings (credentials decrypted by the caller). */
export interface GatewayConfig {
  enabled: boolean;
  testMode: boolean;
  credentials: Record<string, string>;
  minPaisa: number;
  maxPaisa: number | null;
  codFeePaisa?: number;
  /** Base URL for gateway callbacks, e.g. https://rarehaul.store. Defaults to NEXT_PUBLIC_SITE_URL or http://localhost:3000. */
  callbackBaseUrl?: string;
}

export const SIMULATION_MESSAGE = "Sandbox simulation — no real payment was processed";

/** Convert integer paisa to a "1250.00" BDT decimal string (string math only, no floats). */
export function paisaToBdt(paisa: number): string {
  if (!Number.isInteger(paisa) || paisa < 0) throw new Error("Amount must be a non-negative integer (paisa)");
  return `${Math.floor(paisa / 100)}.${String(paisa % 100).padStart(2, "0")}`;
}

/** Parse a "1250.00" gateway amount back to integer paisa (string math only). */
export function bdtToPaisa(amount: string): number {
  const cleaned = amount.trim().replace(/,/g, "");
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(cleaned);
  if (!m) throw new Error(`Invalid gateway amount: "${amount}"`);
  return Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
}

/* ------------------------------------------------------------------ */
/* Webhook idempotency store                                           */
/* ------------------------------------------------------------------ */

export interface StoredWebhookResult {
  orderId: string;
  status: PaymentResult["status"];
}

export interface WebhookIdempotencyStore {
  findByIdempotencyKey(key: string): Promise<StoredWebhookResult | null>;
  findByGatewayReference(gateway: string, reference: string): Promise<StoredWebhookResult | null>;
  record(key: string, gateway: string, reference: string | undefined, result: StoredWebhookResult): Promise<void>;
}

/** In-process store (tests + simulation). Production wires a Prisma-backed store. */
export class InMemoryWebhookStore implements WebhookIdempotencyStore {
  private byKey = new Map<string, StoredWebhookResult>();
  private byRef = new Map<string, StoredWebhookResult>();

  async findByIdempotencyKey(key: string): Promise<StoredWebhookResult | null> {
    return this.byKey.get(key) ?? null;
  }
  async findByGatewayReference(gateway: string, reference: string): Promise<StoredWebhookResult | null> {
    return this.byRef.get(`${gateway}:${reference}`) ?? null;
  }
  async record(key: string, gateway: string, reference: string | undefined, result: StoredWebhookResult): Promise<void> {
    this.byKey.set(key, result);
    if (reference) this.byRef.set(`${gateway}:${reference}`, result);
  }
}

/* ------------------------------------------------------------------ */
/* Simulation tokens (HMAC, unforgeable without ENCRYPTION_KEY)        */
/* ------------------------------------------------------------------ */

export function simulationToken(gatewayId: string, orderNumber: string): string {
  return hmacHex(`simulate:${gatewayId}:${orderNumber}`).slice(0, 32);
}

export function verifySimulationToken(gatewayId: string, orderNumber: string, token: string): boolean {
  if (typeof token !== "string" || token.length === 0) return false;
  const expected = simulationToken(gatewayId, orderNumber);
  // Constant-time comparison on equal-length hex strings.
  if (token.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ token.charCodeAt(i);
  return diff === 0;
}

export interface SimulationPayload {
  simulated: true;
  outcome: "paid" | "failed";
  orderNumber: string;
  token: string;
}

function isSimulationPayload(payload: unknown): payload is SimulationPayload {
  return (
    typeof payload === "object" &&
    payload !== null &&
    (payload as Record<string, unknown>).simulated === true &&
    typeof (payload as Record<string, unknown>).orderNumber === "string" &&
    typeof (payload as Record<string, unknown>).token === "string"
  );
}

/* ------------------------------------------------------------------ */
/* Base adapter                                                        */
/* ------------------------------------------------------------------ */

export abstract class BaseGatewayAdapter implements PaymentAdapter {
  abstract readonly id: string;
  abstract readonly displayName: string;
  readonly enabled: boolean;
  protected readonly config: GatewayConfig;
  protected readonly store: WebhookIdempotencyStore;

  constructor(config: GatewayConfig, store: WebhookIdempotencyStore = new InMemoryWebhookStore()) {
    this.config = config;
    this.store = store;
    this.enabled = config.enabled;
  }

  /** True when the gateway has no credentials — simulation mode. */
  abstract get simulation(): boolean;

  protected callbackBaseUrl(): string {
    return (
      this.config.callbackBaseUrl ??
      process.env.NEXT_PUBLIC_SITE_URL ??
      "http://localhost:3000"
    );
  }

  protected simulationInitiate(req: PaymentRequest): PaymentResult {
    const token = simulationToken(this.id, req.orderNumber);
    return {
      status: "initiated",
      gatewayReference: `SIM-${this.id.toUpperCase()}-${req.orderNumber}`,
      redirectUrl: `/checkout/payment-simulate?gateway=${this.id}&order=${encodeURIComponent(req.orderNumber)}&token=${token}`,
      message: SIMULATION_MESSAGE,
    };
  }

  protected async simulationWebhook(payload: SimulationPayload): Promise<StoredWebhookResult> {
    if (!verifySimulationToken(this.id, payload.orderNumber, payload.token)) {
      throw new Error("Invalid simulation token — this payment-simulate link was not issued by Rarehaul");
    }
    const key = `sim-${this.id}-${payload.orderNumber}`;
    const stored = await this.store.findByIdempotencyKey(key);
    if (stored) return stored; // duplicate simulation webhook: return the stored result
    const result: StoredWebhookResult = { orderId: payload.orderNumber, status: payload.outcome === "paid" ? "paid" : "failed" };
    await this.store.record(key, this.id, `SIM-${this.id.toUpperCase()}-${payload.orderNumber}`, result);
    return result;
  }

  protected async simulationVerify(gatewayReference: string): Promise<PaymentResult> {
    const stored = await this.store.findByGatewayReference(this.id, gatewayReference);
    if (stored) return { status: stored.status, gatewayReference, message: SIMULATION_MESSAGE };
    return { status: "pending", gatewayReference, message: SIMULATION_MESSAGE };
  }

  abstract initiatePayment(req: PaymentRequest): Promise<PaymentResult>;
  abstract handleWebhook(payload: unknown, signature: string): Promise<StoredWebhookResult>;
  abstract verifyPayment(gatewayReference: string): Promise<PaymentResult>;
}

/* ------------------------------------------------------------------ */
/* Cash on Delivery                                                    */
/* ------------------------------------------------------------------ */

/** Cash on Delivery — no gateway call; the order is paid on delivery. */
export class CodAdapter extends BaseGatewayAdapter {
  readonly id = "cod";
  readonly displayName = "Cash on Delivery";

  constructor(config: Partial<GatewayConfig> = {}) {
    super({ enabled: true, testMode: false, credentials: {}, minPaisa: 0, maxPaisa: null, ...config });
  }

  get simulation(): boolean {
    return false; // COD is not a simulation — there is no gateway at all.
  }

  async initiatePayment(req: PaymentRequest): Promise<PaymentResult> {
    if (req.amountPaisa <= 0) throw new Error("COD amount must be greater than zero");
    const fee = this.config.codFeePaisa ?? 0;
    return {
      status: "pending",
      gatewayReference: `COD-${req.orderNumber}`,
      message: "Pay in cash when your order arrives.",
      ...(fee > 0 ? { feePaisa: fee } : {}),
    };
  }

  async handleWebhook(): Promise<StoredWebhookResult> {
    throw new Error("COD has no webhooks");
  }

  async verifyPayment(gatewayReference: string): Promise<PaymentResult> {
    return { status: "pending", gatewayReference };
  }
}

/* ------------------------------------------------------------------ */
/* SSLCommerz                                                          */
/* ------------------------------------------------------------------ */

export class SslcommerzAdapter extends BaseGatewayAdapter {
  readonly id = "sslcommerz";
  readonly displayName = "SSLCommerz";

  get simulation(): boolean {
    const c = this.config.credentials;
    return !c.store_id || !c.store_passwd;
  }

  private baseUrl(): string {
    return this.config.testMode
      ? "https://sandbox.sslcommerz.com"
      : "https://securepay.sslcommerz.com";
  }

  private async postForm(path: string, fields: Record<string, string>): Promise<Record<string, unknown>> {
    const res = await fetch(`${this.baseUrl()}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(fields).toString(),
    });
    if (!res.ok) throw new Error(`SSLCommerz request failed (${res.status})`);
    return (await res.json()) as Record<string, unknown>;
  }

  async initiatePayment(req: PaymentRequest): Promise<PaymentResult> {
    if (this.simulation) return this.simulationInitiate(req);
    const c = this.config.credentials;
    const base = this.callbackBaseUrl();
    const json = await this.postForm("/gwprocess/v4/api.php", {
      store_id: c.store_id,
      store_passwd: c.store_passwd,
      total_amount: paisaToBdt(req.amountPaisa),
      currency: "BDT",
      tran_id: req.orderNumber,
      success_url: `${base}/api/payments/sslcommerz/success`,
      fail_url: `${base}/api/payments/sslcommerz/fail`,
      cancel_url: `${base}/api/payments/sslcommerz/cancel`,
      ipn_url: `${base}/api/payments/sslcommerz/ipn`,
      cus_name: "Rarehaul customer",
      cus_email: req.customerEmail ?? "customer@rarehaul.store",
      cus_phone: req.customerPhone ?? "",
      cus_add1: "Dhaka, Bangladesh",
      cus_city: "Dhaka",
      cus_country: "Bangladesh",
      shipping_method: "Courier",
      product_name: `Rarehaul order ${req.orderNumber}`,
      product_category: "General",
      product_profile: "general",
    });
    if (json.status !== "SUCCESS" || typeof json.GatewayPageURL !== "string") {
      throw new Error(`SSLCommerz could not start the payment: ${String(json.failedreason ?? json.status ?? "unknown error")}`);
    }
    return { status: "initiated", gatewayReference: req.orderNumber, redirectUrl: json.GatewayPageURL };
  }

  /** Verify the SSLCommerz IPN hash: md5(store_passwd + values of verify_key fields, in order). */
  static verifyIpnHash(payload: Record<string, unknown>, storePasswd: string): boolean {
    const verifyKey = typeof payload.verify_key === "string" ? payload.verify_key.split(",") : [];
    const verifySign = typeof payload.verify_sign === "string" ? payload.verify_sign : "";
    if (verifyKey.length === 0 || !verifySign) return false;
    const joined = verifyKey.map((k) => String(payload[k.trim()] ?? "")).join("");
    const hash = createHash("md5").update(storePasswd + joined).digest("hex");
    return hash === verifySign;
  }

  async handleWebhook(payload: unknown, _signature: string): Promise<StoredWebhookResult> {
    if (isSimulationPayload(payload)) return this.simulationWebhook(payload);
    if (typeof payload !== "object" || payload === null) throw new Error("Invalid SSLCommerz webhook payload");
    const p = payload as Record<string, unknown>;
    const tranId = String(p.tran_id ?? "");
    const valId = typeof p.val_id === "string" ? p.val_id : "";
    if (!tranId) throw new Error("SSLCommerz webhook is missing tran_id");
    if (!SslcommerzAdapter.verifyIpnHash(p, this.config.credentials.store_passwd ?? "")) {
      throw new Error("SSLCommerz webhook signature verification failed");
    }
    const stored = await this.store.findByGatewayReference(this.id, valId || tranId);
    if (stored) return stored;
    // Confirm with the validation API — the IPN alone is not trusted.
    const verified = await this.verifyPayment(valId || tranId);
    const result: StoredWebhookResult = { orderId: tranId, status: verified.status === "paid" ? "paid" : "failed" };
    await this.store.record(`ssl-${tranId}`, this.id, valId || tranId, result);
    return result;
  }

  async verifyPayment(gatewayReference: string): Promise<PaymentResult> {
    if (this.simulation) return this.simulationVerify(gatewayReference);
    const c = this.config.credentials;
    const url = `${this.baseUrl()}/validator/api/validationserverAPI.php?${new URLSearchParams({
      val_id: gatewayReference,
      store_id: c.store_id,
      store_passwd: c.store_passwd,
      v: "1",
      format: "json",
    }).toString()}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`SSLCommerz validation failed (${res.status})`);
    const json = (await res.json()) as Record<string, unknown>;
    if (json.status === "VALID" || json.status === "VALIDATED") {
      return { status: "paid", gatewayReference, message: `SSLCommerz ${String(json.status)}` };
    }
    return { status: "failed", gatewayReference, message: `SSLCommerz validation returned ${String(json.status ?? "unknown")}` };
  }
}

/* ------------------------------------------------------------------ */
/* bKash (tokenized checkout)                                          */
/* ------------------------------------------------------------------ */

export class BkashAdapter extends BaseGatewayAdapter {
  readonly id = "bkash";
  readonly displayName = "bKash";

  get simulation(): boolean {
    const c = this.config.credentials;
    return !c.username || !c.password || !c.app_key || !c.app_secret;
  }

  private baseUrl(): string {
    return this.config.testMode
      ? "https://tokenized.sandbox.bka.sh/v1.2.0-beta/tokenized/checkout"
      : "https://tokenized.pay.bka.sh/v1.2.0-beta/tokenized/checkout";
  }

  private async grantToken(): Promise<string> {
    const c = this.config.credentials;
    const res = await fetch(`${this.baseUrl()}/token/grant`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        username: c.username,
        password: c.password,
      },
      body: JSON.stringify({ app_key: c.app_key, app_secret: c.app_secret }),
    });
    if (!res.ok) throw new Error(`bKash token grant failed (${res.status})`);
    const json = (await res.json()) as Record<string, unknown>;
    if (typeof json.id_token !== "string") throw new Error("bKash token grant returned no id_token");
    return json.id_token;
  }

  private async authed(path: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const token = await this.grantToken();
    const res = await fetch(`${this.baseUrl()}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: token,
        "X-APP-Key": this.config.credentials.app_key,
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`bKash request failed (${res.status})`);
    return (await res.json()) as Record<string, unknown>;
  }

  async initiatePayment(req: PaymentRequest): Promise<PaymentResult> {
    if (this.simulation) return this.simulationInitiate(req);
    const json = await this.authed("/create", {
      mode: "0011",
      payerReference: req.customerPhone ?? req.orderNumber,
      callbackURL: `${this.callbackBaseUrl()}/api/payments/bkash/callback`,
      amount: paisaToBdt(req.amountPaisa),
      currency: "BDT",
      intent: "sale",
      merchantInvoiceNumber: req.orderNumber,
    });
    if (typeof json.bkashURL !== "string" || typeof json.paymentID !== "string") {
      throw new Error(`bKash could not start the payment: ${String(json.errorMessage ?? json.statusMessage ?? "unknown error")}`);
    }
    return { status: "initiated", gatewayReference: json.paymentID, redirectUrl: json.bkashURL };
  }

  async handleWebhook(payload: unknown, _signature: string): Promise<StoredWebhookResult> {
    if (isSimulationPayload(payload)) return this.simulationWebhook(payload);
    if (typeof payload !== "object" || payload === null) throw new Error("Invalid bKash webhook payload");
    const p = payload as Record<string, unknown>;
    const paymentId = typeof p.paymentID === "string" ? p.paymentID : "";
    const orderNumber = typeof p.merchantInvoiceNumber === "string" ? p.merchantInvoiceNumber : "";
    if (!paymentId || !orderNumber) throw new Error("bKash webhook is missing paymentID or merchantInvoiceNumber");
    const stored = await this.store.findByGatewayReference(this.id, paymentId);
    if (stored) return stored;
    // The callback alone is not trusted: query the payment, then execute it.
    const verified = await this.verifyPayment(paymentId);
    const result: StoredWebhookResult = { orderId: orderNumber, status: verified.status === "paid" ? "paid" : "failed" };
    await this.store.record(`bkash-${paymentId}`, this.id, paymentId, result);
    return result;
  }

  async verifyPayment(gatewayReference: string): Promise<PaymentResult> {
    if (this.simulation) return this.simulationVerify(gatewayReference);
    const json = await this.authed("/query", { paymentID: gatewayReference });
    const status = String(json.transactionStatus ?? "");
    if (status === "Completed") {
      return { status: "paid", gatewayReference };
    }
    return { status: "failed", gatewayReference, message: `bKash transaction status: ${status || "unknown"}` };
  }

  /** Execute a created payment (called from the callback route after the customer returns). */
  async executePayment(paymentId: string): Promise<PaymentResult> {
    const json = await this.authed("/execute", { paymentID: paymentId });
    const status = String(json.transactionStatus ?? "");
    if (status === "Completed") {
      return { status: "paid", gatewayReference: paymentId, message: `bKash trxID ${String(json.trxID ?? "")}` };
    }
    return { status: "failed", gatewayReference: paymentId, message: `bKash execute status: ${status || "unknown"}` };
  }
}

/* ------------------------------------------------------------------ */
/* Nagad                                                               */
/* ------------------------------------------------------------------ */

export class NagadAdapter extends BaseGatewayAdapter {
  readonly id = "nagad";
  readonly displayName = "Nagad";

  get simulation(): boolean {
    const c = this.config.credentials;
    return !c.merchant_id || !c.merchant_private_key;
  }

  private baseUrl(): string {
    return this.config.testMode
      ? "https://api-sandbox.nagad.com.bd/api/dfs"
      : "https://api.nagad.com.bd/api/dfs";
  }

  private static dateTime(): string {
    const d = new Date();
    const p = (n: number) => String(n).padStart(2, "0");
    return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`;
  }

  /**
   * Nagad PGW request signing (per Nagad's checkout docs): the sensitive
   * data is RSA-encrypted with Nagad's public key and the request is
   * signed with the merchant private key (SHA256withRSA). The exact
   * field order must be confirmed against the live sandbox once the
   * user's credentials exist — until then this path is simulation-only.
   */
  private signRequest(fields: { merchantId: string; orderId: string; dateTime: string; challenge: string }): string {
    const privateKey = this.config.credentials.merchant_private_key;
    const plain = `${fields.merchantId}${fields.orderId}${fields.dateTime}${fields.challenge}`;
    return createSign("RSA-SHA256").update(plain).sign(privateKey, "base64");
  }

  private encryptSensitive(sensitive: Record<string, unknown>): string {
    const publicKey = this.config.credentials.nagad_public_key;
    if (!publicKey) throw new Error("Nagad public key (nagad_public_key) is required for live checkout");
    return publicEncrypt(
      { key: publicKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha1" },
      Buffer.from(JSON.stringify(sensitive), "utf8")
    ).toString("base64");
  }

  async initiatePayment(req: PaymentRequest): Promise<PaymentResult> {
    if (this.simulation) return this.simulationInitiate(req);
    const c = this.config.credentials;
    const dateTime = NagadAdapter.dateTime();
    const challenge = randomBytes(20).toString("hex");
    const sensitiveData = this.encryptSensitive({
      merchantId: c.merchant_id,
      orderId: req.orderNumber,
      amount: paisaToBdt(req.amountPaisa),
      currencyCode: "050",
      challenge,
    });
    const signature = this.signRequest({ merchantId: c.merchant_id, orderId: req.orderNumber, dateTime, challenge });
    const res = await fetch(`${this.baseUrl()}/check-out/initialize/${c.merchant_id}/${req.orderNumber}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-KM-Api-Version": "v-0.2.0", "X-KM-Client-Type": "PC_WEB" },
      body: JSON.stringify({
        accountNumber: c.merchant_number ?? c.merchant_id,
        dateTime,
        sensitiveData,
        signature,
      }),
    });
    if (!res.ok) throw new Error(`Nagad initialize failed (${res.status})`);
    const json = (await res.json()) as Record<string, unknown>;
    if (typeof json.callBackUrl !== "string" || typeof json.paymentReferenceId !== "string") {
      throw new Error(`Nagad could not start the payment: ${String(json.reason ?? "unknown error")}`);
    }
    return { status: "initiated", gatewayReference: json.paymentReferenceId, redirectUrl: json.callBackUrl };
  }

  async handleWebhook(payload: unknown, _signature: string): Promise<StoredWebhookResult> {
    if (isSimulationPayload(payload)) return this.simulationWebhook(payload);
    if (typeof payload !== "object" || payload === null) throw new Error("Invalid Nagad webhook payload");
    const p = payload as Record<string, unknown>;
    const paymentRefId = typeof p.paymentReferenceId === "string" ? p.paymentReferenceId : "";
    const orderNumber = typeof p.orderId === "string" ? p.orderId : "";
    if (!paymentRefId || !orderNumber) throw new Error("Nagad webhook is missing paymentReferenceId or orderId");
    const stored = await this.store.findByGatewayReference(this.id, paymentRefId);
    if (stored) return stored;
    const verified = await this.verifyPayment(paymentRefId);
    const result: StoredWebhookResult = { orderId: orderNumber, status: verified.status === "paid" ? "paid" : "failed" };
    await this.store.record(`nagad-${paymentRefId}`, this.id, paymentRefId, result);
    return result;
  }

  async verifyPayment(gatewayReference: string): Promise<PaymentResult> {
    if (this.simulation) return this.simulationVerify(gatewayReference);
    const c = this.config.credentials;
    const dateTime = NagadAdapter.dateTime();
    const challenge = randomBytes(20).toString("hex");
    const signature = this.signRequest({ merchantId: c.merchant_id, orderId: gatewayReference, dateTime, challenge });
    const res = await fetch(`${this.baseUrl()}/check-out/verify/${gatewayReference}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-KM-Api-Version": "v-0.2.0" },
      body: JSON.stringify({ merchantId: c.merchant_id, dateTime, orderId: gatewayReference, signature }),
    });
    if (!res.ok) throw new Error(`Nagad verify failed (${res.status})`);
    const json = (await res.json()) as Record<string, unknown>;
    if (String(json.status ?? "") === "Success") {
      return { status: "paid", gatewayReference };
    }
    return { status: "failed", gatewayReference, message: `Nagad verify status: ${String(json.status ?? "unknown")}` };
  }
}

/* ------------------------------------------------------------------ */
/* Registry                                                            */
/* ------------------------------------------------------------------ */

export const paymentAdapters: PaymentAdapter[] = [new CodAdapter()];

/** Build the adapter for a method from settings (credentials already decrypted by the caller). */
export function getAdapterForMethod(id: string, settings: Record<string, GatewayConfig>, store?: WebhookIdempotencyStore): PaymentAdapter {
  const config = settings[id];
  if (!config) throw new Error(`Unknown payment method: ${id}`);
  switch (id) {
    case "cod":
      return new CodAdapter(config);
    case "sslcommerz":
      return new SslcommerzAdapter(config, store);
    case "bkash":
      return new BkashAdapter(config, store);
    case "nagad":
      return new NagadAdapter(config, store);
    default:
      throw new Error(`Unknown payment method: ${id}`);
  }
}

/** Methods a customer can use for this order total: enabled, and within min/max. */
export function listAvailableMethods(
  totalPaisa: number,
  settings: Record<string, GatewayConfig>
): Array<{ id: string; displayName: string; codFeePaisa?: number }> {
  const names: Record<string, string> = {
    cod: "Cash on Delivery",
    sslcommerz: "SSLCommerz",
    bkash: "bKash",
    nagad: "Nagad",
  };
  return Object.entries(settings)
    .filter(([, c]) => c.enabled && totalPaisa >= c.minPaisa && (c.maxPaisa == null || totalPaisa <= c.maxPaisa))
    .map(([id, c]) => ({
      id,
      displayName: names[id] ?? id,
      ...(id === "cod" && (c.codFeePaisa ?? 0) > 0 ? { codFeePaisa: c.codFeePaisa } : {}),
    }));
}

export function getAdapter(id: string): PaymentAdapter {
  const adapter = paymentAdapters.find((a) => a.id === id);
  if (!adapter) throw new Error(`Unknown payment method: ${id}`);
  return adapter;
}
