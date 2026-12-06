/**
 * Settings — spec §12, §13 (Phase 6).
 * Typed accessors over the generic StoreSetting key-value table (and the
 * ShippingZone/ShippingRate tables). Every getter returns the stored
 * value merged over sane defaults, so callers never see `undefined`.
 * Payment credentials are encrypted at rest (AES-256-GCM, see
 * @ecommerce/core/secrets) and are NEVER returned in full — accessors
 * return masked values + a `hasCredentials` boolean. Decryption is a
 * separate, server-only function for the payment adapters.
 */
import { z } from "zod";
import { prisma } from "../prisma/client";
import type { Prisma } from "@prisma/client";
import { encryptSecret, decryptSecret, maskSecret } from "@ecommerce/core/secrets";
import { BD_DIVISIONS, BD_DISTRICTS } from "@ecommerce/core/checkout";

export interface SettingActor {
  id: string;
  email?: string;
  role?: string;
}

/* ------------------------------------------------------------------ */
/* Generic get/set                                                     */
/* ------------------------------------------------------------------ */

async function getRaw(key: string): Promise<Record<string, unknown> | null> {
  const row = await prisma.storeSetting.findUnique({ where: { key } });
  if (!row || typeof row.value !== "object" || row.value === null) return null;
  return row.value as Record<string, unknown>;
}

async function writeAuditBestEffort(actor: SettingActor | undefined, key: string, value: unknown) {
  if (!actor) return;
  const user = await prisma.user.findUnique({ where: { id: actor.id }, select: { id: true } });
  if (!user) return; // audit is best-effort: a settings write never fails on audit
  await prisma.auditLog.create({
    data: {
      userId: actor.id,
      action: "settings.update",
      entity: "StoreSetting",
      entityId: key,
      before: null as unknown as Prisma.InputJsonValue,
      after: value as Prisma.InputJsonValue,
    },
  });
}

/**
 * Validated, audit-logged settings write. Unknown keys are rejected so a
 * typo cannot create a shadow setting the getters never read.
 */
export async function setSetting(key: string, value: unknown, actor?: SettingActor): Promise<void> {
  const parsed = validateSetting(key, value);
  await prisma.storeSetting.upsert({
    where: { key },
    update: { value: parsed as Prisma.InputJsonValue, updatedBy: actor?.id ?? null },
    create: { key, value: parsed as Prisma.InputJsonValue, updatedBy: actor?.id ?? null },
  });
  await writeAuditBestEffort(actor, key, parsed);
}

const checkoutSettingsSchema = z.object({
  guestCheckout: z.boolean().default(true),
  phoneRequired: z.boolean().default(true),
  orderNoteEnabled: z.boolean().default(true),
  minOrderPaisa: z.number().int().min(0).default(0),
  maxQtyPerItem: z.number().int().min(1).max(100).default(10),
  reservationMinutes: z.number().int().min(1).max(120).default(15),
  restockOnRefund: z.boolean().default(true),
});

const taxSettingsSchema = z.object({
  vatRateBps: z.number().int().min(0).max(10000).default(0),
  priceIncludesTax: z.boolean().default(false),
});

const storeDetailsSchema = z.object({
  businessName: z.string().min(1).max(200).default("Rarehaul"),
  legalName: z.string().max(200).default("Rarehaul"),
  address: z.string().max(500).default("Dhaka, Bangladesh"),
  phone: z.string().max(30).default(""),
  email: z
    .string()
    .max(200)
    .default("")
    .refine((v) => v === "" || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), "Contact email must be a valid email address"),
  whatsapp: z.string().max(30).default(""),
  logoUrl: z.string().max(500).default(""),
  faviconUrl: z.string().max(500).default(""),
  socialLinks: z
    .object({
      facebook: z.string().max(300).default(""),
      instagram: z.string().max(300).default(""),
      threads: z.string().max(300).default(""),
      youtube: z.string().max(300).default(""),
    })
    .default({}),
  timezone: z.string().default("Asia/Dhaka"),
  defaultLanguage: z.enum(["en", "bn"]).default("en"),
});

const notificationSettingsSchema = z.object({
  senderName: z.string().max(100).default("Rarehaul"),
  senderEmail: z.string().max(200).default(""),
  adminAlertRecipients: z.array(z.string().email()).max(10).default([]),
});

const gatewayConfigSchema = z.object({
  enabled: z.boolean().default(false),
  testMode: z.boolean().default(true),
  minPaisa: z.number().int().min(0).default(0),
  maxPaisa: z.number().int().min(0).nullable().default(null),
  codFeePaisa: z.number().int().min(0).optional(),
  credentials: z.record(z.string(), z.string()).optional(),
});

/**
 * Import settings (Phase 7, spec §8.4/§13): markup + rounding rules,
 * manually-set exchange rates, the crawler contact for the user-agent,
 * and the default adapter. Exchange rates are MANUAL only for now —
 * no rate-provider integration is built; the admin sets rates and
 * their dates by hand (rateSource is the literal "manual").
 */
const importSettingsSchema = z.object({
  markupPct: z.number().min(0).max(1000).default(0),
  fixedFeePaisa: z.number().int().min(0).default(0),
  rounding: z.enum(["nearest10-end9", "nearest10-end0", "none"]).default("nearest10-end9"),
  exchangeRates: z
    .record(z.string(), z.object({ rate: z.number().positive(), date: z.string() }))
    .default({}),
  rateSource: z.literal("manual").default("manual"),
  crawlerContact: z
    .string()
    .default("")
    .refine(
      (v) => v === "" || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v),
      "crawlerContact must be a valid email address",
    ),
  defaultAdapter: z.string().default("manual-paste"),
});

const paymentGatewaysSchema = z.record(z.string(), gatewayConfigSchema);

/**
 * Discount settings (Phase 8, spec §11): the stacking rule. Default:
 * one code per order, plus automatic discounts. Raising
 * `maxCodesPerOrder` lets a customer stack that many codes (automatic
 * discounts always stack on top).
 */
const discountSettingsSchema = z.object({
  maxCodesPerOrder: z.number().int().min(1).max(5).default(1),
});

/* ------------------------------------------------------------------ */
/* Phase 8 settings sections (spec §13)                                */
/* ------------------------------------------------------------------ */

/** Currency and formats (§13): base currency is BDT; the display
 *  format only changes how amounts are rendered, never the stored
 *  integer paisa. */
const currencySettingsSchema = z.object({
  baseCurrency: z.string().length(3).default("BDT"),
  displayFormat: z.enum(["symbol", "code", "tk"]).default("symbol"),
  decimalPlaces: z.union([z.literal(0), z.literal(2)]).default(2),
  numberFormat: z.enum(["en-IN", "en-US"]).default("en-IN"),
  dateFormat: z.enum(["DD MMM YYYY", "MMM DD, YYYY", "YYYY-MM-DD"]).default("DD MMM YYYY"),
});

/** Products and catalogue (§13): defaults for new products and imports. */
const catalogueSettingsSchema = z.object({
  defaultVariantLimit: z.number().int().min(1).max(1000).default(250),
  maxImagesPerProduct: z.number().int().min(1).max(50).default(20),
  maxImageSizeMb: z.number().int().min(1).max(50).default(10),
  allowedFormats: z.array(z.enum(["jpg", "png", "webp", "avif"])).min(1).default(["jpg", "png", "webp", "avif"]),
  defaultProductStatus: z.enum(["draft", "active"]).default("draft"),
  skuFormat: z.string().min(1).max(100).default("{STORE}-{TYPE}-{NNNN}"),
  importOnExisting: z.enum(["update", "skip", "fail"]).default("update"),
});

/** Size charts (§13/§7): defaults the chart editor and PDP start from. */
const sizeChartSettingsSchema = z.object({
  defaultUnit: z.enum(["cm", "in"]).default("cm"),
  defaultHowToMeasure: z.string().max(5000).default(""),
  showFitGuide: z.boolean().default(true),
  contactChannel: z.enum(["whatsapp", "email", "phone"]).default("whatsapp"),
});

/** SEO and analytics (§13): defaults; tracking pixels are optional. */
const seoSettingsSchema = z.object({
  defaultMetaTitle: z.string().max(70).default("Rarehaul"),
  defaultMetaDescription: z.string().max(160).default(""),
  searchConsoleVerification: z.string().max(200).default(""),
  analyticsId: z.string().max(100).default(""),
  trackingPixels: z.array(z.string().max(500)).max(10).default([]),
});

/** Data and privacy (§13/§14): cookie banner + retention. Export and
 *  deletion are actions, not settings — see customer-data.ts. */
const privacySettingsSchema = z.object({
  cookieBannerText: z
    .string()
    .max(1000)
    .default("We use cookies to improve your shopping experience and analyse store traffic."),
  cookieCategories: z.array(z.string().max(50)).max(10).default(["necessary", "analytics", "marketing"]),
  dataRetentionDays: z.number().int().min(0).max(3650).default(365),
});

/**
 * Staff and permissions (§13): the 2FA enforcement flag records the
 * policy. There is NO authenticator/TOTP implementation behind it yet —
 * the settings UI says so plainly and login does not block on it.
 * Turning the flag on without an authenticator setup would lock staff
 * out, so it is a recorded policy, not an enforced gate.
 */
const staffSettingsSchema = z.object({
  enforce2faOwnerAdmin: z.boolean().default(false),
});

/** Backups and audit (§13): backups run OUTSIDE the app (pg_dump on a
 *  schedule, e.g. a VPS cron). This key only records the schedule that
 *  the operator configured, so the admin page can display it. */
const backupsSettingsSchema = z.object({
  schedule: z.string().max(200).default("Daily 03:00 Asia/Dhaka (pg_dump, run outside the app)"),
  retentionDays: z.number().int().min(1).max(365).default(30),
});

/** Domains (§13): primary domain + HTTPS enforcement flag. */
const domainsSettingsSchema = z.object({
  primaryDomain: z.string().max(200).default("rarehaul.store"),
  httpsEnforced: z.boolean().default(true),
});

/**
 * Security (§14, Phase 8 hardening): login rate limiting is enforced in
 * code (5 failures / 15 min per account and per IP — see
 * @ecommerce/core/rate-limit). CAPTCHA has NO provider connected: the only
 * accepted value is "none", and the admin page says so honestly instead of
 * pretending a CAPTCHA exists. Adding a provider means extending this enum,
 * storing its site/secret keys encrypted like payment credentials, and
 * wiring the challenge into the sign-in flow — none of that is built yet.
 */
const securitySettingsSchema = z.object({
  captchaProvider: z.enum(["none"]).default("none"),
  loginMaxFailures: z.number().int().min(1).max(20).default(5),
  loginLockoutMinutes: z.number().int().min(1).max(120).default(15),
  autoRollbackEnabled: z.boolean().default(true),
  autoRollbackThresholdPct: z.number().min(0.1).max(50).default(2),
});

const SETTING_SCHEMAS: Record<string, z.ZodTypeAny> = {
  checkout: checkoutSettingsSchema,
  tax: taxSettingsSchema,
  store_details: storeDetailsSchema,
  notifications: notificationSettingsSchema,
  payment_gateways: paymentGatewaysSchema,
  import: importSettingsSchema,
  discounts: discountSettingsSchema,
  currency: currencySettingsSchema,
  catalogue: catalogueSettingsSchema,
  size_charts: sizeChartSettingsSchema,
  seo: seoSettingsSchema,
  privacy: privacySettingsSchema,
  staff: staffSettingsSchema,
  backups: backupsSettingsSchema,
  domains: domainsSettingsSchema,
  security: securitySettingsSchema,
};

function validateSetting(key: string, value: unknown): unknown {
  const schema = SETTING_SCHEMAS[key];
  if (!schema) throw new Error(`Unknown setting key: "${key}"`);
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new Error(`Invalid value for setting "${key}": ${result.error.issues.map((i) => i.message).join("; ")}`);
  }
  return result.data;
}

/* ------------------------------------------------------------------ */
/* Typed getters (defaults when unset)                                 */
/* ------------------------------------------------------------------ */

export type CheckoutSettings = z.infer<typeof checkoutSettingsSchema>;
export async function getCheckoutSettings(): Promise<CheckoutSettings> {
  const raw = await getRaw("checkout");
  return checkoutSettingsSchema.parse(raw ?? {});
}
/** Phase 8: merge-updaters for the Phase 6 keys, so the settings API can
 * save them with the same validation + audit as the Phase 8 sections. */
export async function updateCheckoutSettings(patch: Partial<CheckoutSettings>, actor?: SettingActor): Promise<CheckoutSettings> {
  return mergeSetting("checkout", patch, actor, getCheckoutSettings);
}

export type TaxSettings = z.infer<typeof taxSettingsSchema>;
export async function getTaxSettings(): Promise<TaxSettings> {
  const raw = await getRaw("tax");
  return taxSettingsSchema.parse(raw ?? {});
}
export async function updateTaxSettings(patch: Partial<TaxSettings>, actor?: SettingActor): Promise<TaxSettings> {
  return mergeSetting("tax", patch, actor, getTaxSettings);
}

export type StoreDetails = z.infer<typeof storeDetailsSchema>;
export async function getStoreDetails(): Promise<StoreDetails> {
  const raw = await getRaw("store_details");
  return storeDetailsSchema.parse(raw ?? {});
}

export type NotificationSettings = z.infer<typeof notificationSettingsSchema>;
export async function getNotificationSettings(): Promise<NotificationSettings> {
  const raw = await getRaw("notifications");
  return notificationSettingsSchema.parse(raw ?? {});
}

/* ------------------------------------------------------------------ */
/* Import settings (Phase 7, spec §8.4)                                */
/* ------------------------------------------------------------------ */

export type ImportSettings = z.infer<typeof importSettingsSchema>;
export async function getImportSettings(): Promise<ImportSettings> {
  const raw = await getRaw("import");
  return importSettingsSchema.parse(raw ?? {});
}

/** Merge a patch over the stored import settings (validated, audit-logged). */
export async function updateImportSettings(
  patch: Partial<ImportSettings>,
  actor?: SettingActor,
): Promise<ImportSettings> {
  const current = await getImportSettings();
  const merged = { ...current, ...patch };
  await setSetting("import", merged, actor);
  return getImportSettings();
}

/* ------------------------------------------------------------------ */
/* Discount settings (Phase 8, spec §11)                               */
/* ------------------------------------------------------------------ */

export type DiscountSettings = z.infer<typeof discountSettingsSchema>;
export async function getDiscountSettings(): Promise<DiscountSettings> {
  const raw = await getRaw("discounts");
  return discountSettingsSchema.parse(raw ?? {});
}

/** Merge a patch over the stored discount settings (validated, audit-logged). */
export async function updateDiscountSettings(
  patch: Partial<DiscountSettings>,
  actor?: SettingActor,
): Promise<DiscountSettings> {
  const current = await getDiscountSettings();
  const merged = { ...current, ...patch };
  await setSetting("discounts", merged, actor);
  return getDiscountSettings();
}

/* ------------------------------------------------------------------ */
/* Shipping zones + rates (spec §12)                                   */
/* ------------------------------------------------------------------ */

export interface ShippingZoneView {
  id: string;
  name: string;
  divisions: string[];
  districts: string[];
  isActive: boolean;
  rates: Array<{
    id: string;
    method: string;
    kind: string;
    flatPaisa: number | null;
    perKgPaisa: number | null;
    freeAbovePaisa: number | null;
    estimatedDaysMin: number;
    estimatedDaysMax: number;
    isActive: boolean;
  }>;
}

export const DEFAULT_ZONE_NAME = "Bangladesh (all districts)";

/**
 * Seed the default zone + rates (idempotent). Rates follow the
 * storefront's "Free delivery on orders over ৳2,000" announcement:
 * standard ৳70 (free above ৳2,000 subtotal), express ৳150, pickup ৳0.
 * (The ৳70/৳120 Dhaka/outside split is Tymino's rule, not Rarehaul's.)
 */
export async function seedShippingDefaults(): Promise<ShippingZoneView> {
  const existing = await prisma.shippingZone.findUnique({
    where: { name: DEFAULT_ZONE_NAME },
    include: { rates: true },
  });
  if (existing) return existing as ShippingZoneView;
  const zone = await prisma.shippingZone.create({
    data: {
      name: DEFAULT_ZONE_NAME,
      divisions: [...BD_DIVISIONS],
      districts: Object.keys(BD_DISTRICTS),
      isActive: true,
      rates: {
        create: [
          { method: "standard", kind: "free_above", flatPaisa: 7000, freeAbovePaisa: 200000, estimatedDaysMin: 2, estimatedDaysMax: 3 },
          { method: "express", kind: "flat", flatPaisa: 15000, estimatedDaysMin: 1, estimatedDaysMax: 1 },
          { method: "pickup", kind: "flat", flatPaisa: 0, estimatedDaysMin: 0, estimatedDaysMax: 0 },
        ],
      },
    },
    include: { rates: true },
  });
  return zone as ShippingZoneView;
}

export async function getShippingSettings(): Promise<ShippingZoneView[]> {
  let zones = await prisma.shippingZone.findMany({
    where: { isActive: true },
    include: { rates: { where: { isActive: true } } },
    orderBy: { name: "asc" },
  });
  if (zones.length === 0) {
    await seedShippingDefaults();
    zones = await prisma.shippingZone.findMany({
      where: { isActive: true },
      include: { rates: { where: { isActive: true } } },
      orderBy: { name: "asc" },
    });
  }
  return zones as ShippingZoneView[];
}

/** The zone that covers a district (first active match, else the default zone). */
export async function getZoneForDistrict(district: string): Promise<ShippingZoneView | null> {
  const zones = await getShippingSettings();
  return zones.find((z) => z.districts.includes(district)) ?? zones[0] ?? null;
}

/** All zones, including inactive ones, for the admin settings editor. */
export async function getAllShippingZones(): Promise<ShippingZoneView[]> {
  const zones = await prisma.shippingZone.findMany({
    include: { rates: { orderBy: { method: "asc" } } },
    orderBy: { name: "asc" },
  });
  if (zones.length === 0) {
    await seedShippingDefaults();
    return getAllShippingZones();
  }
  return zones as ShippingZoneView[];
}

const shippingRatePatchSchema = z.object({
  kind: z.enum(["flat", "weight", "price", "free_above"]).optional(),
  flatPaisa: z.number().int().min(0).max(100_000_000).nullable().optional(),
  perKgPaisa: z.number().int().min(0).max(100_000_000).nullable().optional(),
  freeAbovePaisa: z.number().int().min(0).max(100_000_000).nullable().optional(),
  estimatedDaysMin: z.number().int().min(0).max(60).optional(),
  estimatedDaysMax: z.number().int().min(0).max(60).optional(),
  isActive: z.boolean().optional(),
});

/** Update one shipping rate (validated, audit-logged best-effort). */
export async function updateShippingRate(
  rateId: string,
  patch: unknown,
  actor?: SettingActor
): Promise<void> {
  const parsed = shippingRatePatchSchema.parse(patch);
  if (
    parsed.estimatedDaysMin != null &&
    parsed.estimatedDaysMax != null &&
    parsed.estimatedDaysMin > parsed.estimatedDaysMax
  ) {
    throw new Error("Estimated delivery days: minimum cannot exceed maximum");
  }
  const existing = await prisma.shippingRate.findUnique({ where: { id: rateId } });
  if (!existing) throw new Error(`Shipping rate not found: ${rateId}`);
  const nextMin = parsed.estimatedDaysMin ?? existing.estimatedDaysMin;
  const nextMax = parsed.estimatedDaysMax ?? existing.estimatedDaysMax;
  if (nextMin > nextMax) throw new Error("Estimated delivery days: minimum cannot exceed maximum");
  await prisma.shippingRate.update({ where: { id: rateId }, data: parsed });
  await writeAuditBestEffort(actor, `shipping_rate:${rateId}`, parsed);
}

export async function createShippingRate(
  zoneId: string,
  input: {
    method: string;
    kind: "flat" | "weight" | "price" | "free_above";
    flatPaisa?: number | null;
    perKgPaisa?: number | null;
    freeAbovePaisa?: number | null;
    estimatedDaysMin: number;
    estimatedDaysMax: number;
  },
  actor?: SettingActor
): Promise<void> {
  if (!["standard", "express", "pickup"].includes(input.method)) {
    throw new Error(`Unknown shipping method: "${input.method}"`);
  }
  if (input.estimatedDaysMin > input.estimatedDaysMax) {
    throw new Error("Estimated delivery days: minimum cannot exceed maximum");
  }
  const zone = await prisma.shippingZone.findUnique({ where: { id: zoneId }, include: { rates: true } });
  if (!zone) throw new Error(`Shipping zone not found: ${zoneId}`);
  if (zone.rates.some((r) => r.method === input.method)) {
    throw new Error(`Zone "${zone.name}" already has a ${input.method} rate — edit it instead`);
  }
  await prisma.shippingRate.create({
    data: {
      zoneId,
      method: input.method,
      kind: input.kind,
      flatPaisa: input.flatPaisa ?? null,
      perKgPaisa: input.perKgPaisa ?? null,
      freeAbovePaisa: input.freeAbovePaisa ?? null,
      estimatedDaysMin: input.estimatedDaysMin,
      estimatedDaysMax: input.estimatedDaysMax,
      isActive: true,
    },
  });
  await writeAuditBestEffort(actor, `shipping_rate:${zoneId}:${input.method}`, input);
}

/** Activate/deactivate a whole shipping zone. */
export async function setShippingZoneActive(
  zoneId: string,
  isActive: boolean,
  actor?: SettingActor
): Promise<void> {
  const zone = await prisma.shippingZone.findUnique({ where: { id: zoneId } });
  if (!zone) throw new Error(`Shipping zone not found: ${zoneId}`);
  await prisma.shippingZone.update({ where: { id: zoneId }, data: { isActive } });
  await writeAuditBestEffort(actor, `shipping_zone:${zoneId}`, { isActive });
}

/* ------------------------------------------------------------------ */
/* Payment gateways (spec §13)                                         */
/* ------------------------------------------------------------------ */

export const GATEWAY_IDS = ["sslcommerz", "bkash", "nagad", "cod"] as const;
export type GatewayId = (typeof GATEWAY_IDS)[number];

export interface GatewaySettingsView {
  enabled: boolean;
  testMode: boolean;
  minPaisa: number;
  maxPaisa: number | null;
  codFeePaisa?: number;
  /** Masked credential values (first 4 + … + last 4), never the real secret. */
  maskedCredentials?: Record<string, string>;
  hasCredentials: boolean;
}

export type PaymentSettings = Record<string, GatewaySettingsView>;

const DEFAULT_GATEWAYS: Record<string, { enabled: boolean; testMode: boolean; minPaisa: number; maxPaisa: number | null; codFeePaisa?: number }> = {
  cod: { enabled: true, testMode: false, minPaisa: 0, maxPaisa: null, codFeePaisa: 0 },
  sslcommerz: { enabled: false, testMode: true, minPaisa: 0, maxPaisa: null },
  bkash: { enabled: false, testMode: true, minPaisa: 0, maxPaisa: null },
  nagad: { enabled: false, testMode: true, minPaisa: 0, maxPaisa: null },
};

export async function getPaymentSettings(): Promise<PaymentSettings> {
  const raw = await getRaw("payment_gateways");
  const parsed = paymentGatewaysSchema.parse(raw ?? {});
  const out: PaymentSettings = {};
  for (const id of GATEWAY_IDS) {
    const stored = parsed[id];
    const defaults = DEFAULT_GATEWAYS[id];
    const credentials = stored?.credentials ?? {};
    out[id] = {
      enabled: stored?.enabled ?? defaults.enabled,
      testMode: stored?.testMode ?? defaults.testMode,
      minPaisa: stored?.minPaisa ?? defaults.minPaisa,
      maxPaisa: stored?.maxPaisa ?? defaults.maxPaisa,
      ...(defaults.codFeePaisa !== undefined || stored?.codFeePaisa !== undefined
        ? { codFeePaisa: stored?.codFeePaisa ?? defaults.codFeePaisa ?? 0 }
        : {}),
      maskedCredentials:
        Object.keys(credentials).length > 0
          ? Object.fromEntries(Object.entries(credentials).map(([k, v]) => [k, maskSecret(decryptSecret(v))]))
          : undefined,
      hasCredentials: Object.keys(credentials).length > 0,
    };
  }
  return out;
}

/**
 * Server-only: decrypt one gateway's stored credentials for adapter
 * construction. Never call from client code, never log the result.
 */
export async function getDecryptedGatewayCredentials(gatewayId: string): Promise<Record<string, string>> {
  const raw = await getRaw("payment_gateways");
  const parsed = paymentGatewaysSchema.parse(raw ?? {});
  const stored = parsed[gatewayId]?.credentials ?? {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(stored)) out[k] = decryptSecret(v);
  return out;
}

/**
 * Save one gateway's settings. Plain-text credential values are encrypted
 * before storage; values already in v1: form are left alone (re-save safe).
 * Credential values are never written to the audit log.
 */
export async function setPaymentGateway(
  gatewayId: string,
  patch: {
    enabled?: boolean;
    testMode?: boolean;
    minPaisa?: number;
    maxPaisa?: number | null;
    codFeePaisa?: number;
    credentials?: Record<string, string>;
  },
  actor?: SettingActor
): Promise<void> {
  if (!GATEWAY_IDS.includes(gatewayId as GatewayId)) throw new Error(`Unknown payment gateway: "${gatewayId}"`);
  const raw = await getRaw("payment_gateways");
  const parsed = paymentGatewaysSchema.parse(raw ?? {});
  const current = parsed[gatewayId] ?? {};
  const credentials = { ...(current.credentials ?? {}) };
  for (const [k, v] of Object.entries(patch.credentials ?? {})) {
    if (v === "") {
      delete credentials[k];
    } else if (v.startsWith("v1:")) {
      credentials[k] = v;
    } else {
      credentials[k] = encryptSecret(v);
    }
  }
  const merged = {
    ...current,
    ...Object.fromEntries(Object.entries(patch).filter(([k]) => k !== "credentials")),
    ...(Object.keys(credentials).length > 0 ? { credentials } : {}),
  };
  const next = { ...parsed, [gatewayId]: merged };
  const validated = paymentGatewaysSchema.parse(next);
  await prisma.storeSetting.upsert({
    where: { key: "payment_gateways" },
    update: { value: validated as Prisma.InputJsonValue, updatedBy: actor?.id ?? null },
    create: { key: "payment_gateways", value: validated as Prisma.InputJsonValue, updatedBy: actor?.id ?? null },
  });
  await writeAuditBestEffort(actor, "payment_gateways", { [gatewayId]: { ...validated[gatewayId], credentials: "[redacted]" } });
}

/* ------------------------------------------------------------------ */
/* Phase 8 typed getters + merge-updates (spec §13)                    */
/* ------------------------------------------------------------------ */

/** Merge a patch over one settings key (validated, audit-logged). */
async function mergeSetting<T>(
  key: string,
  patch: Partial<T>,
  actor: SettingActor | undefined,
  getter: () => Promise<T>,
): Promise<T> {
  const current = await getter();
  const merged = { ...current, ...patch };
  await setSetting(key, merged, actor);
  return getter();
}

export type CurrencySettings = z.infer<typeof currencySettingsSchema>;
export async function getCurrencySettings(): Promise<CurrencySettings> {
  return currencySettingsSchema.parse((await getRaw("currency")) ?? {});
}
export async function updateCurrencySettings(patch: Partial<CurrencySettings>, actor?: SettingActor): Promise<CurrencySettings> {
  return mergeSetting("currency", patch, actor, getCurrencySettings);
}

export type CatalogueSettings = z.infer<typeof catalogueSettingsSchema>;
export async function getCatalogueSettings(): Promise<CatalogueSettings> {
  return catalogueSettingsSchema.parse((await getRaw("catalogue")) ?? {});
}
export async function updateCatalogueSettings(patch: Partial<CatalogueSettings>, actor?: SettingActor): Promise<CatalogueSettings> {
  return mergeSetting("catalogue", patch, actor, getCatalogueSettings);
}

export type SizeChartSettings = z.infer<typeof sizeChartSettingsSchema>;
export async function getSizeChartSettings(): Promise<SizeChartSettings> {
  return sizeChartSettingsSchema.parse((await getRaw("size_charts")) ?? {});
}
export async function updateSizeChartSettings(patch: Partial<SizeChartSettings>, actor?: SettingActor): Promise<SizeChartSettings> {
  return mergeSetting("size_charts", patch, actor, getSizeChartSettings);
}

export type SeoSettings = z.infer<typeof seoSettingsSchema>;
export async function getSeoSettings(): Promise<SeoSettings> {
  return seoSettingsSchema.parse((await getRaw("seo")) ?? {});
}
export async function updateSeoSettings(patch: Partial<SeoSettings>, actor?: SettingActor): Promise<SeoSettings> {
  return mergeSetting("seo", patch, actor, getSeoSettings);
}

export type PrivacySettings = z.infer<typeof privacySettingsSchema>;
export async function getPrivacySettings(): Promise<PrivacySettings> {
  return privacySettingsSchema.parse((await getRaw("privacy")) ?? {});
}
export async function updatePrivacySettings(patch: Partial<PrivacySettings>, actor?: SettingActor): Promise<PrivacySettings> {
  return mergeSetting("privacy", patch, actor, getPrivacySettings);
}

export type StaffSettings = z.infer<typeof staffSettingsSchema>;
export async function getStaffSettings(): Promise<StaffSettings> {
  return staffSettingsSchema.parse((await getRaw("staff")) ?? {});
}
export async function updateStaffSettings(patch: Partial<StaffSettings>, actor?: SettingActor): Promise<StaffSettings> {
  return mergeSetting("staff", patch, actor, getStaffSettings);
}

export type SecuritySettings = z.infer<typeof securitySettingsSchema>;
export async function getSecuritySettings(): Promise<SecuritySettings> {
  return securitySettingsSchema.parse((await getRaw("security")) ?? {});
}
export async function updateSecuritySettings(patch: Partial<SecuritySettings>, actor?: SettingActor): Promise<SecuritySettings> {
  return mergeSetting("security", patch, actor, getSecuritySettings);
}

export type BackupsSettings = z.infer<typeof backupsSettingsSchema>;
export async function getBackupsSettings(): Promise<BackupsSettings> {
  return backupsSettingsSchema.parse((await getRaw("backups")) ?? {});
}
export async function updateBackupsSettings(patch: Partial<BackupsSettings>, actor?: SettingActor): Promise<BackupsSettings> {
  return mergeSetting("backups", patch, actor, getBackupsSettings);
}

export type DomainsSettings = z.infer<typeof domainsSettingsSchema>;
export async function getDomainsSettings(): Promise<DomainsSettings> {
  return domainsSettingsSchema.parse((await getRaw("domains")) ?? {});
}
export async function updateDomainsSettings(patch: Partial<DomainsSettings>, actor?: SettingActor): Promise<DomainsSettings> {
  return mergeSetting("domains", patch, actor, getDomainsSettings);
}

/** Merge a patch over the store-details key (validated, audit-logged). */
export async function updateStoreDetails(patch: Partial<StoreDetails>, actor?: SettingActor): Promise<StoreDetails> {
  return mergeSetting("store_details", patch, actor, getStoreDetails);
}

/** Merge a patch over the notification settings key (validated, audit-logged). */
export async function updateNotificationSettings(patch: Partial<NotificationSettings>, actor?: SettingActor): Promise<NotificationSettings> {
  return mergeSetting("notifications", patch, actor, getNotificationSettings);
}

/* ------------------------------------------------------------------ */
/* Locations (§13) — stock locations beyond the default warehouse      */
/* ------------------------------------------------------------------ */

export interface LocationView {
  id: string;
  name: string;
  address: string | null;
  isDefault: boolean;
  isActive: boolean;
  variantCount: number;
}

export async function listLocations(): Promise<LocationView[]> {
  let rows = await prisma.location.findMany({
    include: { _count: { select: { inventory: true } } },
    orderBy: [{ isDefault: "desc" }, { name: "asc" }],
  });
  if (rows.length === 0) {
    // Same default as catalogue.getDefaultLocation: one warehouse so
    // stock always has somewhere to live.
    await prisma.location.upsert({
      where: { name: "Main Warehouse" },
      update: {},
      create: { id: "loc-main", name: "Main Warehouse", address: "Dhaka, Bangladesh", isDefault: true },
    });
    rows = await prisma.location.findMany({
      include: { _count: { select: { inventory: true } } },
      orderBy: [{ isDefault: "desc" }, { name: "asc" }],
    });
  }
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    address: r.address,
    isDefault: r.isDefault,
    isActive: r.isActive,
    variantCount: r._count.inventory,
  }));
}

async function writeLocationAudit(
  actor: SettingActor | undefined,
  action: string,
  locationId: string,
  before: unknown,
  after: unknown,
) {
  if (!actor) return;
  const user = await prisma.user.findUnique({ where: { id: actor.id }, select: { id: true } });
  if (!user) return;
  await prisma.auditLog.create({
    data: {
      userId: actor.id,
      action,
      entity: "Location",
      entityId: locationId,
      before: (before ?? null) as unknown as Prisma.InputJsonValue,
      after: (after ?? null) as unknown as Prisma.InputJsonValue,
    },
  });
}

const locationInputSchema = z.object({
  name: z.string().trim().min(1, "Location name is required").max(100),
  address: z.string().max(500).optional().nullable(),
});

/** Create a stock location. Names are unique (case-insensitive check). */
export async function createLocation(input: unknown, actor?: SettingActor): Promise<LocationView> {
  const parsed = locationInputSchema.parse(input);
  const clash = await prisma.location.findFirst({
    where: { name: { equals: parsed.name, mode: "insensitive" } },
  });
  if (clash) throw new Error(`A location named "${parsed.name}" already exists`);
  const row = await prisma.location.create({
    data: { name: parsed.name, address: parsed.address ?? null, isDefault: false, isActive: true },
  });
  await writeLocationAudit(actor, "location.create", row.id, null, { name: row.name, address: row.address });
  return { id: row.id, name: row.name, address: row.address, isDefault: row.isDefault, isActive: row.isActive, variantCount: 0 };
}

/** Rename / re-address a location (the default location can be renamed). */
export async function updateLocation(id: string, input: unknown, actor?: SettingActor): Promise<LocationView> {
  const parsed = locationInputSchema.parse(input);
  const existing = await prisma.location.findUnique({ where: { id } });
  if (!existing) throw new Error(`Location not found: ${id}`);
  if (parsed.name.toLowerCase() !== existing.name.toLowerCase()) {
    const clash = await prisma.location.findFirst({
      where: { name: { equals: parsed.name, mode: "insensitive" } },
    });
    if (clash) throw new Error(`A location named "${parsed.name}" already exists`);
  }
  const row = await prisma.location.update({
    where: { id },
    data: { name: parsed.name, address: parsed.address ?? null },
  });
  await writeLocationAudit(actor, "location.update", id, { name: existing.name, address: existing.address }, { name: row.name, address: row.address });
  const count = await prisma.inventoryLevel.count({ where: { locationId: id } });
  return { id: row.id, name: row.name, address: row.address, isDefault: row.isDefault, isActive: row.isActive, variantCount: count };
}

/**
 * Activate / deactivate a location. The default location and the last
 * active location cannot be deactivated — stock has to live somewhere.
 */
export async function setLocationActive(id: string, isActive: boolean, actor?: SettingActor): Promise<LocationView> {
  const existing = await prisma.location.findUnique({ where: { id } });
  if (!existing) throw new Error(`Location not found: ${id}`);
  if (!isActive && existing.isDefault) {
    throw new Error(`"${existing.name}" is the default location and cannot be deactivated`);
  }
  if (!isActive) {
    const activeCount = await prisma.location.count({ where: { isActive: true } });
    if (activeCount <= 1) throw new Error("At least one stock location must stay active");
  }
  const row = await prisma.location.update({ where: { id }, data: { isActive } });
  await writeLocationAudit(actor, "location.update", id, { isActive: existing.isActive }, { isActive });
  const count = await prisma.inventoryLevel.count({ where: { locationId: id } });
  return { id: row.id, name: row.name, address: row.address, isDefault: row.isDefault, isActive: row.isActive, variantCount: count };
}
