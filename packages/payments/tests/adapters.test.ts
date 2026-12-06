/**
 * Payment adapter tests — spec §10, §15 (Phase 6).
 * Simulation mode per gateway, webhook idempotency, forged-token
 * rejection, COD fee, method availability by order total.
 * Uses a throwaway test ENCRYPTION_KEY; no real gateway is ever called
 * (every adapter here has no credentials, so all run in simulation).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import {
  CodAdapter,
  SslcommerzAdapter,
  BkashAdapter,
  NagadAdapter,
  InMemoryWebhookStore,
  simulationToken,
  verifySimulationToken,
  getAdapterForMethod,
  listAvailableMethods,
  paisaToBdt,
  bdtToPaisa,
  SIMULATION_MESSAGE,
  type GatewayConfig,
  type PaymentRequest,
} from "../src/index";

const TEST_KEY = Buffer.alloc(32, 7).toString("hex"); // test-only
const ORIGINAL_KEY = process.env.ENCRYPTION_KEY;

const noCreds = (over: Partial<GatewayConfig> = {}): GatewayConfig => ({
  enabled: true,
  testMode: true,
  credentials: {},
  minPaisa: 0,
  maxPaisa: null,
  ...over,
});

const req = (orderNumber = "ORD-10001", amountPaisa = 125000): PaymentRequest => ({
  orderId: "order-1",
  orderNumber,
  amountPaisa,
  currency: "BDT",
  customerEmail: "a@example.com",
  customerPhone: "+8801712345678",
  idempotencyKey: `key-${orderNumber}`,
});

describe("payments adapters", () => {
  beforeAll(() => {
    process.env.ENCRYPTION_KEY = TEST_KEY;
  });
  afterAll(() => {
    if (ORIGINAL_KEY === undefined) delete process.env.ENCRYPTION_KEY;
    else process.env.ENCRYPTION_KEY = ORIGINAL_KEY;
  });

  it("money helpers use string math only", () => {
    expect(paisaToBdt(125000)).toBe("1250.00");
    expect(paisaToBdt(7000)).toBe("70.00");
    expect(paisaToBdt(105)).toBe("1.05");
    expect(bdtToPaisa("1250.00")).toBe(125000);
    expect(bdtToPaisa("1,250.50")).toBe(125050);
    expect(() => paisaToBdt(1.5)).toThrow();
    expect(() => bdtToPaisa("abc")).toThrow();
  });

  it("simulation tokens are HMACs that verify only for the right gateway + order", () => {
    const token = simulationToken("bkash", "ORD-10001");
    expect(verifySimulationToken("bkash", "ORD-10001", token)).toBe(true);
    expect(verifySimulationToken("bkash", "ORD-10002", token)).toBe(false);
    expect(verifySimulationToken("nagad", "ORD-10001", token)).toBe(false);
    expect(verifySimulationToken("bkash", "ORD-10001", "deadbeef")).toBe(false);
    expect(verifySimulationToken("bkash", "ORD-10001", "")).toBe(false);
  });

  it.each([
    ["sslcommerz", () => new SslcommerzAdapter(noCreds())],
    ["bkash", () => new BkashAdapter(noCreds())],
    ["nagad", () => new NagadAdapter(noCreds())],
  ])("%s runs in simulation with no credentials and labels it honestly", async (id, make) => {
    const adapter = make();
    expect(adapter.simulation).toBe(true);
    const result = await adapter.initiatePayment(req());
    expect(result.status).toBe("initiated");
    expect(result.redirectUrl).toContain("/checkout/payment-simulate");
    expect(result.redirectUrl).toContain(`gateway=${id}`);
    expect(result.redirectUrl).toContain("order=ORD-10001");
    expect(result.message).toBe(SIMULATION_MESSAGE);
  });

  it("simulation webhook pays, fails, rejects forged tokens, and is idempotent", async () => {
    const store = new InMemoryWebhookStore();
    const adapter = new BkashAdapter(noCreds(), store);
    const paid = await adapter.handleWebhook(
      { simulated: true, outcome: "paid", orderNumber: "ORD-10001", token: simulationToken("bkash", "ORD-10001") },
      ""
    );
    expect(paid).toEqual({ orderId: "ORD-10001", status: "paid" });
    // Duplicate webhook: same stored result, no second sale.
    const again = await adapter.handleWebhook(
      { simulated: true, outcome: "paid", orderNumber: "ORD-10001", token: simulationToken("bkash", "ORD-10001") },
      ""
    );
    expect(again).toEqual({ orderId: "ORD-10001", status: "paid" });
    // A forged token is rejected outright.
    await expect(
      adapter.handleWebhook({ simulated: true, outcome: "paid", orderNumber: "ORD-10002", token: "forged" }, "")
    ).rejects.toThrow(/Invalid simulation token/);
    // A failed outcome is recorded as failed.
    const failed = await adapter.handleWebhook(
      { simulated: true, outcome: "failed", orderNumber: "ORD-10003", token: simulationToken("bkash", "ORD-10003") },
      ""
    );
    expect(failed.status).toBe("failed");
    // verifyPayment in simulation reflects the stored transaction.
    expect((await adapter.verifyPayment("SIM-BKASH-ORD-10001")).status).toBe("paid");
    expect((await adapter.verifyPayment("SIM-BKASH-ORD-99999")).status).toBe("pending");
  });

  it("SSLCommerz IPN hash verification follows the documented algorithm", async () => {
    const { createHash } = await import("node:crypto");
    const storePasswd = "test-passwd";
    const payload: Record<string, unknown> = {
      tran_id: "ORD-10001",
      amount: "1250.00",
      status: "VALID",
      verify_key: "tran_id,amount,status",
    };
    payload.verify_sign = createHash("md5").update(storePasswd + "ORD-100011250.00VALID").digest("hex");
    expect(SslcommerzAdapter.verifyIpnHash(payload, storePasswd)).toBe(true);
    expect(SslcommerzAdapter.verifyIpnHash({ ...payload, amount: "9999.00" }, storePasswd)).toBe(false);
    expect(SslcommerzAdapter.verifyIpnHash(payload, "wrong-passwd")).toBe(false);
  });

  it("COD needs no gateway, returns pending, and carries the configured fee", async () => {
    const cod = new CodAdapter();
    expect(cod.enabled).toBe(true);
    const result = await cod.initiatePayment(req());
    expect(result.status).toBe("pending");
    expect(result.gatewayReference).toBe("COD-ORD-10001");
    expect(result.feePaisa).toBeUndefined();
    const withFee = new CodAdapter({ codFeePaisa: 5000 });
    expect((await withFee.initiatePayment(req())).feePaisa).toBe(5000);
    await expect(cod.initiatePayment({ ...req(), amountPaisa: 0 })).rejects.toThrow(/greater than zero/);
    await expect(cod.handleWebhook({}, "")).rejects.toThrow(/no webhooks/);
    expect((await cod.verifyPayment("COD-ORD-10001")).status).toBe("pending");
  });

  it("getAdapterForMethod builds each adapter and rejects unknown methods", () => {
    const settings: Record<string, GatewayConfig> = {
      cod: noCreds(),
      sslcommerz: noCreds(),
      bkash: noCreds(),
      nagad: noCreds(),
    };
    expect(getAdapterForMethod("sslcommerz", settings).id).toBe("sslcommerz");
    expect(getAdapterForMethod("bkash", settings).id).toBe("bkash");
    expect(getAdapterForMethod("nagad", settings).id).toBe("nagad");
    expect(getAdapterForMethod("cod", settings).id).toBe("cod");
    expect(() => getAdapterForMethod("stripe", settings)).toThrow(/Unknown payment method/);
    expect(() => getAdapterForMethod("bkash", {})).toThrow(/Unknown payment method/);
  });

  it("listAvailableMethods respects enabled + min/max order totals", () => {
    const settings: Record<string, GatewayConfig> = {
      cod: noCreds({ codFeePaisa: 5000 }),
      sslcommerz: noCreds({ minPaisa: 100000 }),
      bkash: noCreds({ enabled: false }),
      nagad: noCreds({ maxPaisa: 50000 }),
    };
    // ৳600: COD + SSLCommerz (min ৳1,000? no — 60000 < 100000, so no); Nagad max ৳500 → no.
    expect(listAvailableMethods(60000, settings).map((m) => m.id)).toEqual(["cod"]);
    expect(listAvailableMethods(60000, settings)[0].codFeePaisa).toBe(5000);
    // ৳1,500: COD + SSLCommerz; Nagad max ৳500 → no.
    expect(listAvailableMethods(150000, settings).map((m) => m.id)).toEqual(["cod", "sslcommerz"]);
    // ৳400: COD + Nagad; SSLCommerz min ৳1,000 → no.
    expect(listAvailableMethods(40000, settings).map((m) => m.id)).toEqual(["cod", "nagad"]);
  });
});
