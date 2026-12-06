"use server";
/**
 * Admin settings actions — Phase 6 editable sections only (spec §13):
 * Payments, Shipping, Taxes, Checkout, Notifications. Phase 8 owns
 * the full settings panel; nothing outside these five sections is
 * editable here. Every save is validated (zod in the service) and
 * audit-logged by the service; credentials are encrypted on save and
 * never returned in full afterwards.
 */
import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
  createShippingRate,
  getNotificationSettings,
  setPaymentGateway,
  setSetting,
  setShippingZoneActive,
  updateShippingRate,
} from "@ecommerce/db/settings";
import { actor, type ActionResult } from "./admin-actions";

function toResult(e: unknown): ActionResult {
  return { ok: false, errors: [e instanceof Error ? e.message : "Something went wrong. Please try again."] };
}

function revalidateSettings() {
  revalidatePath("/admin/settings");
}

/* ------------------------------------------------------------------ */
/* Payments                                                            */
/* ------------------------------------------------------------------ */

const GATEWAY_IDS = ["sslcommerz", "bkash", "nagad", "cod"] as const;

const gatewaySchema = z.object({
  enabled: z.boolean().optional(),
  testMode: z.boolean().optional(),
  minPaisa: z.number().int().min(0).optional(),
  maxPaisa: z.number().int().min(0).nullable().optional(),
  codFeePaisa: z.number().int().min(0).optional(),
  credentials: z.record(z.string(), z.string().max(2000)).optional(),
});

/**
 * Save one gateway. `settings.payments` is Owner-only (Admin does not
 * hold it) — credentials must never pass through a lesser role.
 * Empty credential values clear that credential.
 */
export async function savePaymentGatewayAction(
  gatewayId: string,
  patch: unknown
): Promise<ActionResult> {
  const gate = await actor("settings.payments");
  if ("error" in gate) return gate.error;
  if (!(GATEWAY_IDS as readonly string[]).includes(gatewayId)) {
    return { ok: false, errors: [`Unknown payment gateway: "${gatewayId}"`] };
  }
  const parsed = gatewaySchema.safeParse(patch);
  if (!parsed.success) {
    return { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) };
  }
  try {
    await setPaymentGateway(gatewayId, parsed.data, gate.actor);
    revalidateSettings();
    return { ok: true, message: "Payment settings saved" };
  } catch (e) {
    return toResult(e);
  }
}

/* ------------------------------------------------------------------ */
/* Shipping                                                            */
/* ------------------------------------------------------------------ */

const ratePatchSchema = z.object({
  kind: z.enum(["flat", "weight", "price", "free_above"]).optional(),
  flatPaisa: z.number().int().min(0).nullable().optional(),
  perKgPaisa: z.number().int().min(0).nullable().optional(),
  freeAbovePaisa: z.number().int().min(0).nullable().optional(),
  estimatedDaysMin: z.number().int().min(0).max(60).optional(),
  estimatedDaysMax: z.number().int().min(0).max(60).optional(),
  isActive: z.boolean().optional(),
});

export async function saveShippingRateAction(rateId: string, patch: unknown): Promise<ActionResult> {
  const gate = await actor("settings.edit");
  if ("error" in gate) return gate.error;
  const parsed = ratePatchSchema.safeParse(patch);
  if (!parsed.success) {
    return { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) };
  }
  try {
    await updateShippingRate(rateId, parsed.data, gate.actor);
    revalidateSettings();
    return { ok: true, message: "Shipping rate saved" };
  } catch (e) {
    return toResult(e);
  }
}

const newRateSchema = z.object({
  zoneId: z.string().min(1),
  method: z.enum(["standard", "express", "pickup"]),
  kind: z.enum(["flat", "weight", "price", "free_above"]),
  flatPaisa: z.number().int().min(0).nullable().optional(),
  perKgPaisa: z.number().int().min(0).nullable().optional(),
  freeAbovePaisa: z.number().int().min(0).nullable().optional(),
  estimatedDaysMin: z.number().int().min(0).max(60),
  estimatedDaysMax: z.number().int().min(0).max(60),
});

export async function createShippingRateAction(input: unknown): Promise<ActionResult> {
  const gate = await actor("settings.edit");
  if ("error" in gate) return gate.error;
  const parsed = newRateSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) };
  }
  try {
    await createShippingRate(parsed.data.zoneId, parsed.data, gate.actor);
    revalidateSettings();
    return { ok: true, message: "Shipping rate added" };
  } catch (e) {
    return toResult(e);
  }
}

export async function setShippingZoneActiveAction(zoneId: string, isActive: boolean): Promise<ActionResult> {
  const gate = await actor("settings.edit");
  if ("error" in gate) return gate.error;
  try {
    await setShippingZoneActive(zoneId, isActive, gate.actor);
    revalidateSettings();
    return { ok: true, message: isActive ? "Zone activated" : "Zone deactivated" };
  } catch (e) {
    return toResult(e);
  }
}

/* ------------------------------------------------------------------ */
/* Taxes                                                               */
/* ------------------------------------------------------------------ */

const taxSchema = z.object({
  vatRateBps: z.number().int().min(0).max(10000),
  priceIncludesTax: z.boolean(),
});

export async function saveTaxSettingsAction(input: unknown): Promise<ActionResult> {
  const gate = await actor("settings.edit");
  if ("error" in gate) return gate.error;
  const parsed = taxSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) };
  }
  try {
    await setSetting("tax", parsed.data, gate.actor);
    revalidateSettings();
    return { ok: true, message: "Tax settings saved" };
  } catch (e) {
    return toResult(e);
  }
}

/* ------------------------------------------------------------------ */
/* Checkout                                                            */
/* ------------------------------------------------------------------ */

const checkoutSchema = z.object({
  guestCheckout: z.boolean(),
  phoneRequired: z.boolean(),
  orderNoteEnabled: z.boolean(),
  minOrderPaisa: z.number().int().min(0).max(100_000_000),
  maxQtyPerItem: z.number().int().min(1).max(100),
  reservationMinutes: z.number().int().min(1).max(120),
  restockOnRefund: z.boolean(),
});

export async function saveCheckoutSettingsAction(input: unknown): Promise<ActionResult> {
  const gate = await actor("settings.edit");
  if ("error" in gate) return gate.error;
  const parsed = checkoutSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) };
  }
  try {
    await setSetting("checkout", parsed.data, gate.actor);
    revalidateSettings();
    return { ok: true, message: "Checkout settings saved" };
  } catch (e) {
    return toResult(e);
  }
}

/* ------------------------------------------------------------------ */
/* Notifications                                                       */
/* ------------------------------------------------------------------ */

const notificationSettingsSchema = z.object({
  senderName: z.string().max(100),
  senderEmail: z.string().max(200),
  adminAlertRecipients: z.array(z.string().email("Each alert recipient must be a valid email address")).max(10),
});

export async function saveNotificationSettingsAction(input: unknown): Promise<ActionResult> {
  const gate = await actor("settings.edit");
  if ("error" in gate) return gate.error;
  const parsed = notificationSettingsSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) };
  }
  try {
    await setSetting("notifications", parsed.data, gate.actor);
    revalidateSettings();
    return { ok: true, message: "Notification settings saved" };
  } catch (e) {
    return toResult(e);
  }
}

export type { ActionResult };
export { getNotificationSettings };
