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
  email: z.string().max(200).default(""),
  whatsapp: z.string().max(30).default(""),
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

const SETTING_SCHEMAS: Record<string, z.ZodTypeAny> = {
  checkout: checkoutSettingsSchema,
  tax: taxSettingsSchema,
  store_details: storeDetailsSchema,
  notifications: notificationSettingsSchema,
  payment_gateways: paymentGatewaysSchema,
  import: importSettingsSchema,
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

export type TaxSettings = z.infer<typeof taxSettingsSchema>;
export async function getTaxSettings(): Promise<TaxSettings> {
  const raw = await getRaw("tax");
  return taxSettingsSchema.parse(raw ?? {});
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
