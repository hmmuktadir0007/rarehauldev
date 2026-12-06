/**
 * Payments — spec §2 / §6 (Phase 6). One interface for every gateway;
 * SSLCommerz, bKash, Nagad and Stripe adapters are added in Phase 6.
 * Phase 1 ships the interface + the Cash on Delivery adapter (no credentials).
 * Money is integer paisa throughout.
 */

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

/** Cash on Delivery — no gateway call; the order is paid on delivery. */
export class CodAdapter implements PaymentAdapter {
  readonly id = "cod";
  readonly displayName = "Cash on Delivery";
  readonly enabled = true;

  async initiatePayment(req: PaymentRequest): Promise<PaymentResult> {
    if (req.amountPaisa <= 0) throw new Error("COD amount must be greater than zero");
    return { status: "pending", gatewayReference: `COD-${req.orderNumber}`, message: "Pay in cash when your order arrives." };
  }

  async handleWebhook(): Promise<{ orderId: string; status: PaymentResult["status"] }> {
    throw new Error("COD has no webhooks");
  }

  async verifyPayment(gatewayReference: string): Promise<PaymentResult> {
    return { status: "pending", gatewayReference };
  }
}

export const paymentAdapters: PaymentAdapter[] = [new CodAdapter()];

export function getAdapter(id: string): PaymentAdapter {
  const adapter = paymentAdapters.find((a) => a.id === id);
  if (!adapter) throw new Error(`Unknown payment method: ${id}`);
  return adapter;
}
