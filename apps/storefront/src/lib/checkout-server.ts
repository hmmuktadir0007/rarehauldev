/**
 * Checkout server helpers (Phase 6, spec §3.6/§10/§12).
 * Server-only: builds payment-adapter configs from settings (stored
 * credentials decrypted, env vars as the local-dev fallback), loads the
 * data the checkout page needs, and resolves who may see an order
 * (owning customer, guest with order number + email, or staff).
 */
import { prisma } from "@ecommerce/db/client";
import {
  getCheckoutSettings,
  getDecryptedGatewayCredentials,
  getPaymentSettings,
  getShippingSettings,
  getTaxSettings,
  type GatewaySettingsView,
} from "@ecommerce/db/settings";
import { getOrderByNumber, type OrderView } from "@ecommerce/db/orders";
import type { GatewayConfig } from "@ecommerce/payments";
import { getCustomerById } from "./customers";

/** Env-var fallback credentials for local development (DB settings win). */
const ENV_CREDENTIALS: Record<string, Record<string, string>> = {
  sslcommerz: {
    store_id: process.env.SSLCOMMERZ_STORE_ID ?? "",
    store_passwd: process.env.SSLCOMMERZ_STORE_PASSWORD ?? "",
  },
  bkash: {
    username: process.env.BKASH_USERNAME ?? "",
    password: process.env.BKASH_PASSWORD ?? "",
    app_key: process.env.BKASH_APP_KEY ?? "",
    app_secret: process.env.BKASH_APP_SECRET ?? "",
  },
  nagad: {
    merchant_id: process.env.NAGAD_MERCHANT_ID ?? "",
    merchant_number: process.env.NAGAD_MERCHANT_NUMBER ?? "",
    merchant_private_key: process.env.NAGAD_MERCHANT_PRIVATE_KEY ?? "",
    nagad_public_key: process.env.NAGAD_PUBLIC_KEY ?? "",
  },
};

function nonEmpty(record: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(record).filter(([, v]) => v !== ""));
}

/**
 * Full adapter configs for every gateway: enabled/testMode/min/max/COD
 * fee from settings, credentials from the encrypted store, falling back
 * to env vars when nothing is stored (local dev only).
 */
export async function getGatewayConfigs(): Promise<Record<string, GatewayConfig>> {
  const settings = await getPaymentSettings();
  const out: Record<string, GatewayConfig> = {};
  for (const [id, view] of Object.entries(settings) as Array<[string, GatewaySettingsView]>) {
    let credentials: Record<string, string> = {};
    try {
      credentials = await getDecryptedGatewayCredentials(id);
    } catch {
      credentials = {};
    }
    if (Object.keys(credentials).length === 0) {
      credentials = nonEmpty(ENV_CREDENTIALS[id] ?? {});
    }
    out[id] = {
      enabled: view.enabled,
      testMode: view.testMode,
      credentials,
      minPaisa: view.minPaisa,
      maxPaisa: view.maxPaisa,
      codFeePaisa: view.codFeePaisa,
    };
  }
  return out;
}

/** Everything the checkout page needs, loaded server-side in one place.
 *  Gateway credentials are NEVER included: the client only learns
 *  whether each gateway is in simulation mode (no credentials stored). */
export async function getCheckoutPageData() {
  const [checkout, shipping, tax, payment, gateways] = await Promise.all([
    getCheckoutSettings(),
    getShippingSettings(),
    getTaxSettings(),
    getPaymentSettings(),
    getGatewayConfigs(),
  ]);
  const gatewayModes: Record<string, { simulation: boolean }> = {};
  for (const [id, config] of Object.entries(gateways)) {
    gatewayModes[id] = { simulation: Object.keys(config.credentials).length === 0 && id !== "cod" };
  }
  return { checkout, shipping, tax, payment, gatewayModes };
}

export type CheckoutPageData = Awaited<ReturnType<typeof getCheckoutPageData>>;

/** Prefill for a signed-in customer: name/email/phone + saved addresses. */
export async function getCustomerCheckoutPrefill(customerId: string) {
  const customer = await getCustomerById(customerId);
  if (!customer) return null;
  const { listAddresses } = await import("./customers");
  return {
    email: customer.email,
    firstName: customer.firstName,
    lastName: customer.lastName,
    phone: customer.phone,
    // CustomerAddress stores the street line as `addressLine`; the
    // checkout form calls it addressLine1 (the backend schema name).
    addresses: listAddresses(customer).map((a) => ({ ...a, addressLine1: a.addressLine })),
  };
}

/**
 * Guest order lookup (spec §3.7): an order number + the email it was
 * placed with. Returns the order only when both match — the email is
 * the only secret a guest has, so a wrong email is a plain "not found".
 */
export async function getGuestOrder(
  orderNumber: string,
  email: string
): Promise<OrderView | null> {
  const order = await getOrderByNumber(orderNumber.trim().toUpperCase());
  if (!order) return null;
  const ownerEmail = order.customer?.email?.toLowerCase();
  if (!ownerEmail || ownerEmail !== email.trim().toLowerCase()) return null;
  return order;
}

/** Staff-or-owner check for the invoice/packing-slip/label PDF routes. */
export async function canAccessOrderPdf(
  order: OrderView,
  session: import("next-auth").Session | null
): Promise<boolean> {
  const user = session?.user as unknown as
    | { id?: string; email?: string | null; accountType?: string; role?: string }
    | undefined;
  if (!user) return false;
  // Staff sessions carry accountType "staff"; customer sessions carry
  // accountType "customer" (their role field is the literal "Customer").
  if (user.accountType === "staff") return true;
  if (!order.customerId) return false;
  const customer = await prisma.customer.findUnique({
    where: { id: order.customerId },
    select: { email: true },
  });
  return customer?.email?.toLowerCase() === user.email?.toLowerCase();
}
