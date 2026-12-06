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

/* ------------------------------------------------------------------ */
/* Phase 8 settings sections (spec §13)                                */
/*                                                                     */
/* Every action below: settings.edit (or staff.manage /                 */
/* settings.payments where noted), zod validation at the action layer  */
/* AND in the service, audit-logged by the service, and a confirmation */
/* message on success. Revalidation targets the section page.          */
/* ------------------------------------------------------------------ */

import {
  createCustomerGroup,
  setCustomerGroupActive,
  assignCustomerToGroup,
  updateCustomerGroup,
} from "@ecommerce/db/customer-groups";
import {
  issueStoreCredit,
  useStoreCredit,
  refundStoreCredit,
} from "@ecommerce/db/store-credit";
import {
  saveLegalPage,
  restoreLegalPageVersion,
  createRedirect,
  deleteRedirect,
  setRedirectActive,
} from "@ecommerce/db/legal";
import {
  createLocation,
  updateLocation,
  setLocationActive,
  updateStoreDetails,
  updateCurrencySettings,
  updateCatalogueSettings,
  updateSizeChartSettings,
  updateSeoSettings,
  updatePrivacySettings,
  updateStaffSettings,
  updateBackupsSettings,
  updateDomainsSettings,
  updateSecuritySettings,
} from "@ecommerce/db/settings";
import {
  inviteStaff,
  setStaffActive,
  updateStaffRole,
  createCustomRole,
  updateCustomRole,
  deleteCustomRole,
  setCustomRoleActive,
} from "@ecommerce/db/staff";
import { updateImportSettings } from "@ecommerce/db/settings";
import { deleteCustomerData } from "@ecommerce/db/customer-data";
import { generateMissingSkus } from "@ecommerce/db/skucodes";
import { PERMISSIONS } from "@ecommerce/core/rbac";

function revalidateSettingsSection(section?: string) {
  revalidatePath("/admin/settings");
  if (section) revalidatePath(`/admin/settings/${section}`);
  revalidatePath("/admin/audit");
}

/** Generic validated save for one StoreSetting key (settings.edit). */
export async function saveSettingAction(key: string, input: unknown): Promise<ActionResult> {
  const gate = await actor("settings.edit");
  if ("error" in gate) return gate.error;
  const parsed = genericSettingSchema(key).safeParse(input);
  if (!parsed.success) {
    return { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) };
  }
  try {
    await setSetting(key, parsed.data, gate.actor);
    revalidateSettingsSection();
    return { ok: true, message: "Settings saved" };
  } catch (e) {
    return toResult(e);
  }
}

/**
 * Action-layer validation for the Phase 8 settings keys. The service
 * re-validates the merged value, so these schemas only need the fields
 * the form sends (all optional — a partial save merges over stored
 * values in the service).
 */
function genericSettingSchema(key: string): z.ZodTypeAny {
  const social = z.object({
    facebook: z.string().max(300).optional(),
    instagram: z.string().max(300).optional(),
    threads: z.string().max(300).optional(),
    youtube: z.string().max(300).optional(),
  });
  switch (key) {
    case "store_details":
      return z.object({
        businessName: z.string().min(1).max(200).optional(),
        legalName: z.string().max(200).optional(),
        address: z.string().max(500).optional(),
        phone: z.string().max(30).optional(),
        email: z.string().max(200).optional(),
        whatsapp: z.string().max(30).optional(),
        logoUrl: z.string().max(500).optional(),
        faviconUrl: z.string().max(500).optional(),
        socialLinks: social.optional(),
        timezone: z.string().optional(),
        defaultLanguage: z.enum(["en", "bn"]).optional(),
      });
    case "currency":
      return z.object({
        baseCurrency: z.string().length(3).optional(),
        displayFormat: z.enum(["symbol", "code", "tk"]).optional(),
        decimalPlaces: z.union([z.literal(0), z.literal(2)]).optional(),
        numberFormat: z.enum(["en-IN", "en-US"]).optional(),
        dateFormat: z.enum(["DD MMM YYYY", "MMM DD, YYYY", "YYYY-MM-DD"]).optional(),
      });
    case "catalogue":
      return z.object({
        defaultVariantLimit: z.number().int().min(1).max(1000).optional(),
        maxImagesPerProduct: z.number().int().min(1).max(50).optional(),
        maxImageSizeMb: z.number().int().min(1).max(50).optional(),
        allowedFormats: z.array(z.enum(["jpg", "png", "webp", "avif"])).min(1).optional(),
        defaultProductStatus: z.enum(["draft", "active"]).optional(),
        skuFormat: z.string().min(1).max(100).optional(),
        importOnExisting: z.enum(["update", "skip", "fail"]).optional(),
      });
    case "size_charts":
      return z.object({
        defaultUnit: z.enum(["cm", "in"]).optional(),
        defaultHowToMeasure: z.string().max(5000).optional(),
        showFitGuide: z.boolean().optional(),
        contactChannel: z.enum(["whatsapp", "email", "phone"]).optional(),
      });
    case "seo":
      return z.object({
        defaultMetaTitle: z.string().max(70).optional(),
        defaultMetaDescription: z.string().max(160).optional(),
        searchConsoleVerification: z.string().max(200).optional(),
        analyticsId: z.string().max(100).optional(),
        trackingPixels: z.array(z.string().max(500)).max(10).optional(),
      });
    case "privacy":
      return z.object({
        cookieBannerText: z.string().max(1000).optional(),
        cookieCategories: z.array(z.string().max(50)).max(10).optional(),
        dataRetentionDays: z.number().int().min(0).max(3650).optional(),
      });
    case "staff":
      return z.object({ enforce2faOwnerAdmin: z.boolean().optional() });
    case "backups":
      return z.object({
        schedule: z.string().max(200).optional(),
        retentionDays: z.number().int().min(1).max(365).optional(),
      });
    case "security":
      // Phase 8 hardening (§14): CAPTCHA provider is "none" only — no
      // provider is connected, so the form offers nothing else.
      return z.object({
        captchaProvider: z.enum(["none"]).optional(),
        loginMaxFailures: z.number().int().min(1).max(20).optional(),
        loginLockoutMinutes: z.number().int().min(1).max(120).optional(),
        autoRollbackEnabled: z.boolean().optional(),
        autoRollbackThresholdPct: z.number().min(0.1).max(50).optional(),
      });
    case "domains":
      return z.object({
        primaryDomain: z.string().max(200).optional(),
        httpsEnforced: z.boolean().optional(),
      });
    case "import":
      // Phase 7 import pricing (§8.4): markup + rounding + manual rates.
      // Exchange rates are edited on the Import Sources settings page
      // (they need a per-currency table); this covers the scalar fields.
      return z.object({
        markupPct: z.number().min(0).max(1000).optional(),
        fixedFeePaisa: z.number().int().min(0).optional(),
        rounding: z.enum(["nearest10-end9", "nearest10-end0", "none"]).optional(),
        crawlerContact: z.string().optional(),
        defaultAdapter: z.string().optional(),
      });
    default:
      // Unknown keys are rejected by the service too; fail fast here.
      return z.object({}).refine(() => false, { message: `Unknown setting key: "${key}"` });
  }
}

/* Typed wrappers (same behaviour as saveSettingAction, with the
 * service's typed updater so the UI gets typed values back). */

export async function saveStoreDetailsAction(input: unknown): Promise<ActionResult> {
  const gate = await actor("settings.edit");
  if ("error" in gate) return gate.error;
  const parsed = genericSettingSchema("store_details").safeParse(input);
  if (!parsed.success) return { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) };
  try {
    await updateStoreDetails(parsed.data, gate.actor);
    revalidateSettingsSection("store");
    return { ok: true, message: "Store details saved" };
  } catch (e) {
    return toResult(e);
  }
}

export async function saveCurrencySettingsAction(input: unknown): Promise<ActionResult> {
  const gate = await actor("settings.edit");
  if ("error" in gate) return gate.error;
  // The form's select values are strings; coerce decimalPlaces before validating.
  const coerced = input && typeof input === "object" && "decimalPlaces" in input
    ? { ...(input as Record<string, unknown>), decimalPlaces: Number((input as Record<string, unknown>).decimalPlaces) }
    : input;
  const parsed = genericSettingSchema("currency").safeParse(coerced);
  if (!parsed.success) return { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) };
  try {
    await updateCurrencySettings(parsed.data, gate.actor);
    revalidateSettingsSection("currency");
    return { ok: true, message: "Currency settings saved" };
  } catch (e) {
    return toResult(e);
  }
}

export async function saveCatalogueSettingsAction(input: unknown): Promise<ActionResult> {
  const gate = await actor("settings.edit");
  if ("error" in gate) return gate.error;
  const parsed = genericSettingSchema("catalogue").safeParse(input);
  if (!parsed.success) return { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) };
  try {
    await updateCatalogueSettings(parsed.data, gate.actor);
    revalidateSettingsSection("catalogue");
    return { ok: true, message: "Catalogue settings saved" };
  } catch (e) {
    return toResult(e);
  }
}

export async function saveSizeChartSettingsAction(input: unknown): Promise<ActionResult> {
  const gate = await actor("settings.edit");
  if ("error" in gate) return gate.error;
  const parsed = genericSettingSchema("size_charts").safeParse(input);
  if (!parsed.success) return { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) };
  try {
    await updateSizeChartSettings(parsed.data, gate.actor);
    revalidateSettingsSection("size-charts");
    return { ok: true, message: "Size chart settings saved" };
  } catch (e) {
    return toResult(e);
  }
}

export async function saveSeoSettingsAction(input: unknown): Promise<ActionResult> {
  const gate = await actor("settings.edit");
  if ("error" in gate) return gate.error;
  const parsed = genericSettingSchema("seo").safeParse(input);
  if (!parsed.success) return { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) };
  try {
    await updateSeoSettings(parsed.data, gate.actor);
    revalidateSettingsSection("seo");
    return { ok: true, message: "SEO settings saved" };
  } catch (e) {
    return toResult(e);
  }
}

export async function savePrivacySettingsAction(input: unknown): Promise<ActionResult> {
  const gate = await actor("settings.edit");
  if ("error" in gate) return gate.error;
  const parsed = genericSettingSchema("privacy").safeParse(input);
  if (!parsed.success) return { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) };
  try {
    await updatePrivacySettings(parsed.data, gate.actor);
    revalidateSettingsSection("data");
    return { ok: true, message: "Privacy settings saved" };
  } catch (e) {
    return toResult(e);
  }
}

export async function saveStaffPolicyAction(input: unknown): Promise<ActionResult> {
  const gate = await actor("staff.manage");
  if ("error" in gate) return gate.error;
  const parsed = genericSettingSchema("staff").safeParse(input);
  if (!parsed.success) return { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) };
  try {
    await updateStaffSettings(parsed.data, gate.actor);
    revalidateSettingsSection("staff");
    return { ok: true, message: "Staff policy saved" };
  } catch (e) {
    return toResult(e);
  }
}

export async function saveBackupsSettingsAction(input: unknown): Promise<ActionResult> {
  const gate = await actor("settings.edit");
  if ("error" in gate) return gate.error;
  const parsed = genericSettingSchema("backups").safeParse(input);
  if (!parsed.success) return { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) };
  try {
    await updateBackupsSettings(parsed.data, gate.actor);
    revalidateSettingsSection("backups");
    return { ok: true, message: "Backup schedule saved" };
  } catch (e) {
    return toResult(e);
  }
}

export async function saveDomainsSettingsAction(input: unknown): Promise<ActionResult> {
  const gate = await actor("settings.edit");
  if ("error" in gate) return gate.error;
  const parsed = genericSettingSchema("domains").safeParse(input);
  if (!parsed.success) return { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) };
  try {
    await updateDomainsSettings(parsed.data, gate.actor);
    revalidateSettingsSection("domains");
    return { ok: true, message: "Domain settings saved" };
  } catch (e) {
    return toResult(e);
  }
}

export async function saveSecuritySettingsAction(input: unknown): Promise<ActionResult> {
  const gate = await actor("settings.edit");
  if ("error" in gate) return gate.error;
  const parsed = genericSettingSchema("security").safeParse(input);
  if (!parsed.success) return { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) };
  try {
    await updateSecuritySettings(parsed.data, gate.actor);
    revalidateSettingsSection("security");
    return { ok: true, message: "Security settings saved" };
  } catch (e) {
    return toResult(e);
  }
}

export async function saveImportSettingsAction(input: unknown): Promise<ActionResult> {
  const gate = await actor("settings.edit");
  if ("error" in gate) return gate.error;
  const parsed = genericSettingSchema("import").safeParse(input);
  if (!parsed.success) return { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) };
  try {
    await updateImportSettings(parsed.data, gate.actor);
    revalidateSettingsSection("import-sources");
    return { ok: true, message: "Import settings saved" };
  } catch (e) {
    return toResult(e);
  }
}

/* ------------------------------------------------------------------ */
/* Locations                                                           */
/* ------------------------------------------------------------------ */

const locationSchema = z.object({
  name: z.string().trim().min(1, "Location name is required").max(100),
  address: z.string().max(500).optional().nullable(),
});

export async function saveLocationAction(id: string | null, input: unknown): Promise<ActionResult> {
  const gate = await actor("settings.edit");
  if ("error" in gate) return gate.error;
  const parsed = locationSchema.safeParse(input);
  if (!parsed.success) return { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) };
  try {
    if (id) await updateLocation(id, parsed.data, gate.actor);
    else await createLocation(parsed.data, gate.actor);
    revalidateSettingsSection("locations");
    return { ok: true, message: id ? "Location saved" : "Location added" };
  } catch (e) {
    return toResult(e);
  }
}

export async function setLocationActiveAction(id: string, isActive: boolean): Promise<ActionResult> {
  const gate = await actor("settings.edit");
  if ("error" in gate) return gate.error;
  try {
    await setLocationActive(id, isActive, gate.actor);
    revalidateSettingsSection("locations");
    return { ok: true, message: isActive ? "Location activated" : "Location deactivated" };
  } catch (e) {
    return toResult(e);
  }
}

/* ------------------------------------------------------------------ */
/* Legal pages + redirects                                             */
/* ------------------------------------------------------------------ */

const legalPageSchema = z.object({
  title: z.string().trim().min(1, "Title is required").max(200),
  bodyHtml: z.string().max(100_000),
});

export async function saveLegalPageAction(key: string, input: unknown): Promise<ActionResult> {
  const gate = await actor("settings.edit");
  if ("error" in gate) return gate.error;
  const parsed = legalPageSchema.safeParse(input);
  if (!parsed.success) return { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) };
  try {
    const saved = await saveLegalPage(key, parsed.data, gate.actor);
    revalidateSettingsSection("legal");
    return { ok: true, message: `Legal page saved (version ${saved.version})` };
  } catch (e) {
    return toResult(e);
  }
}

export async function restoreLegalPageAction(key: string, version: number): Promise<ActionResult> {
  const gate = await actor("settings.edit");
  if ("error" in gate) return gate.error;
  try {
    const saved = await restoreLegalPageVersion(key, version, gate.actor);
    revalidateSettingsSection("legal");
    return { ok: true, message: `Restored version ${version} as version ${saved.version}` };
  } catch (e) {
    return toResult(e);
  }
}

const redirectSchema = z.object({
  fromPath: z.string().trim().min(1).max(500),
  toPath: z.string().trim().min(1).max(500),
});

export async function createRedirectAction(input: unknown): Promise<ActionResult> {
  const gate = await actor("settings.edit");
  if ("error" in gate) return gate.error;
  const parsed = redirectSchema.safeParse(input);
  if (!parsed.success) return { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) };
  try {
    await createRedirect(parsed.data, gate.actor);
    revalidateSettingsSection("domains");
    return { ok: true, message: "Redirect added" };
  } catch (e) {
    return toResult(e);
  }
}

export async function deleteRedirectAction(id: string): Promise<ActionResult> {
  const gate = await actor("settings.edit");
  if ("error" in gate) return gate.error;
  try {
    await deleteRedirect(id, gate.actor);
    revalidateSettingsSection("domains");
    return { ok: true, message: "Redirect deleted" };
  } catch (e) {
    return toResult(e);
  }
}

export async function setRedirectActiveAction(id: string, isActive: boolean): Promise<ActionResult> {
  const gate = await actor("settings.edit");
  if ("error" in gate) return gate.error;
  try {
    await setRedirectActive(id, isActive, gate.actor);
    revalidateSettingsSection("domains");
    return { ok: true, message: isActive ? "Redirect activated" : "Redirect deactivated" };
  } catch (e) {
    return toResult(e);
  }
}

/* ------------------------------------------------------------------ */
/* Staff + custom roles (staff.manage — Owner only)                    */
/* ------------------------------------------------------------------ */

const inviteSchema = z.object({
  email: z.string().email("A valid email address is required"),
  name: z.string().trim().max(100).optional().nullable(),
  role: z.enum(["Owner", "Admin", "Catalogue Manager", "Order Manager", "Support", "Read-only"]),
  customRoleId: z.string().nullable().optional(),
  tempPassword: z.string().min(10, "Temporary password must be at least 10 characters"),
});

export async function inviteStaffAction(input: unknown): Promise<ActionResult> {
  const gate = await actor("staff.manage");
  if ("error" in gate) return gate.error;
  const parsed = inviteSchema.safeParse(input);
  if (!parsed.success) return { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) };
  try {
    const staff = await inviteStaff(parsed.data, gate.actor);
    revalidateSettingsSection("staff");
    return { ok: true, message: `Invited ${staff.email} — share the temporary password with them out of band; no invite email is sent yet` };
  } catch (e) {
    return toResult(e);
  }
}

export async function setStaffActiveAction(id: string, isActive: boolean): Promise<ActionResult> {
  const gate = await actor("staff.manage");
  if ("error" in gate) return gate.error;
  try {
    await setStaffActive(id, isActive, gate.actor);
    revalidateSettingsSection("staff");
    return { ok: true, message: isActive ? "Staff account reactivated" : "Staff account deactivated" };
  } catch (e) {
    return toResult(e);
  }
}

const updateStaffSchema = z.object({
  role: z.enum(["Owner", "Admin", "Catalogue Manager", "Order Manager", "Support", "Read-only"]).optional(),
  customRoleId: z.string().nullable().optional(),
});

export async function updateStaffRoleAction(id: string, input: unknown): Promise<ActionResult> {
  const gate = await actor("staff.manage");
  if ("error" in gate) return gate.error;
  const parsed = updateStaffSchema.safeParse(input);
  if (!parsed.success) return { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) };
  try {
    await updateStaffRole(id, parsed.data, gate.actor);
    revalidateSettingsSection("staff");
    return { ok: true, message: "Staff role saved" };
  } catch (e) {
    return toResult(e);
  }
}

const customRoleSchema = z.object({
  name: z.string().trim().min(1, "Role name is required").max(100),
  permissions: z.array(z.string()).refine((list) => list.every((p) => (PERMISSIONS as readonly string[]).includes(p)), "Unknown permission in list"),
});

export async function saveCustomRoleAction(id: string | null, input: unknown): Promise<ActionResult> {
  const gate = await actor("staff.manage");
  if ("error" in gate) return gate.error;
  const parsed = customRoleSchema.safeParse(input);
  if (!parsed.success) return { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) };
  try {
    if (id) await updateCustomRole(id, parsed.data, gate.actor);
    else await createCustomRole(parsed.data, gate.actor);
    revalidateSettingsSection("staff");
    return { ok: true, message: id ? "Custom role saved" : "Custom role created" };
  } catch (e) {
    return toResult(e);
  }
}

export async function deleteCustomRoleAction(id: string): Promise<ActionResult> {
  const gate = await actor("staff.manage");
  if ("error" in gate) return gate.error;
  try {
    await deleteCustomRole(id, gate.actor);
    revalidateSettingsSection("staff");
    return { ok: true, message: "Custom role deleted" };
  } catch (e) {
    return toResult(e);
  }
}

export async function setCustomRoleActiveAction(id: string, isActive: boolean): Promise<ActionResult> {
  const gate = await actor("staff.manage");
  if ("error" in gate) return gate.error;
  try {
    await setCustomRoleActive(id, isActive, gate.actor);
    revalidateSettingsSection("staff");
    return { ok: true, message: isActive ? "Custom role activated" : "Custom role deactivated" };
  } catch (e) {
    return toResult(e);
  }
}

/* ------------------------------------------------------------------ */
/* Customer groups + store credit (customers.edit)                     */
/* ------------------------------------------------------------------ */

const groupSchema = z.object({
  name: z.string().trim().min(1, "Group name is required").max(100),
  description: z.string().max(500).optional().nullable(),
});

export async function saveCustomerGroupAction(id: string | null, input: unknown): Promise<ActionResult> {
  const gate = await actor("customers.edit");
  if ("error" in gate) return gate.error;
  const parsed = groupSchema.safeParse(input);
  if (!parsed.success) return { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) };
  try {
    if (id) await updateCustomerGroup(id, parsed.data, gate.actor);
    else await createCustomerGroup(parsed.data, gate.actor);
    revalidatePath("/admin/customers");
    return { ok: true, message: id ? "Customer group saved" : "Customer group created" };
  } catch (e) {
    return toResult(e);
  }
}

export async function setCustomerGroupActiveAction(id: string, isActive: boolean): Promise<ActionResult> {
  const gate = await actor("customers.edit");
  if ("error" in gate) return gate.error;
  try {
    await setCustomerGroupActive(id, isActive, gate.actor);
    revalidatePath("/admin/customers");
    return { ok: true, message: isActive ? "Customer group activated" : "Customer group deactivated" };
  } catch (e) {
    return toResult(e);
  }
}

export async function assignCustomerGroupAction(customerId: string, groupId: string | null): Promise<ActionResult> {
  const gate = await actor("customers.edit");
  if ("error" in gate) return gate.error;
  try {
    await assignCustomerToGroup(customerId, groupId, gate.actor);
    revalidatePath("/admin/customers");
    return { ok: true, message: groupId ? "Customer assigned to group" : "Customer removed from group" };
  } catch (e) {
    return toResult(e);
  }
}

const creditSchema = z.object({
  amountPaisa: z.number().int().min(1, "Amount must be at least ৳0.01").max(100_000_000),
  orderId: z.string().nullable().optional(),
  note: z.string().max(500).optional(),
});

export async function issueStoreCreditAction(customerId: string, input: unknown): Promise<ActionResult> {
  const gate = await actor("customers.edit");
  if ("error" in gate) return gate.error;
  const parsed = creditSchema.safeParse(input);
  if (!parsed.success) return { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) };
  try {
    const balance = await issueStoreCredit(customerId, parsed.data.amountPaisa, { ...parsed.data, actor: gate.actor });
    revalidatePath("/admin/customers");
    return { ok: true, message: `Store credit issued — new balance ৳${(balance / 100).toFixed(2)}` };
  } catch (e) {
    return toResult(e);
  }
}

export async function useStoreCreditAction(customerId: string, input: unknown): Promise<ActionResult> {
  const gate = await actor("customers.edit");
  if ("error" in gate) return gate.error;
  const parsed = creditSchema.safeParse(input);
  if (!parsed.success) return { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) };
  try {
    const balance = await useStoreCredit(customerId, parsed.data.amountPaisa, { ...parsed.data, actor: gate.actor });
    revalidatePath("/admin/customers");
    return { ok: true, message: `Store credit used — remaining balance ৳${(balance / 100).toFixed(2)}` };
  } catch (e) {
    return toResult(e);
  }
}

export async function refundStoreCreditAction(customerId: string, input: unknown): Promise<ActionResult> {
  const gate = await actor("customers.edit");
  if ("error" in gate) return gate.error;
  const parsed = creditSchema.safeParse(input);
  if (!parsed.success) return { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) };
  try {
    const balance = await refundStoreCredit(customerId, parsed.data.amountPaisa, { ...parsed.data, actor: gate.actor });
    revalidatePath("/admin/customers");
    return { ok: true, message: `Store credit refunded — new balance ৳${(balance / 100).toFixed(2)}` };
  } catch (e) {
    return toResult(e);
  }
}

/* ------------------------------------------------------------------ */
/* Customer data deletion (customers.edit)                             */
/* ------------------------------------------------------------------ */

export async function deleteCustomerDataAction(customerId: string): Promise<ActionResult> {
  const gate = await actor("customers.edit");
  if ("error" in gate) return gate.error;
  try {
    const { anonymisedEmail } = await deleteCustomerData(customerId, gate.actor);
    revalidatePath("/admin/customers");
    return { ok: true, message: `Customer data deleted — record anonymised as ${anonymisedEmail}; orders kept as financial records` };
  } catch (e) {
    return toResult(e);
  }
}

/* ------------------------------------------------------------------ */
/* Generate missing SKUs (products.edit)                               */
/* ------------------------------------------------------------------ */

export async function generateMissingSkusAction(productIds?: string[]): Promise<ActionResult & { generated?: number }> {
  const gate = await actor("products.edit");
  if ("error" in gate) return gate.error;
  try {
    const { generated } = await generateMissingSkus(gate.actor, productIds);
    revalidatePath("/admin/products");
    return { ok: true, generated, message: generated === 0 ? "No variants are missing SKUs" : `Generated ${generated} SKU${generated === 1 ? "" : "s"}` };
  } catch (e) {
    return toResult(e);
  }
}
