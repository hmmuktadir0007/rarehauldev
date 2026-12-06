/**
 * Checkout — spec §3.6, §9, §10, §12, §15 (Phase 6).
 * Pure functions + Zod schemas. Money is integer paisa throughout;
 * no floating-point arithmetic on money. Times are UTC in storage,
 * Asia/Dhaka in display (see time.ts).
 */
import { z } from "zod";
import { normalizeBDPhone } from "./phone";

/* ------------------------------------------------------------------ */
/* Bangladesh divisions + districts (all 8 divisions, all 64 districts) */
/* ------------------------------------------------------------------ */

export const BD_DIVISIONS = [
  "Dhaka",
  "Chattogram",
  "Khulna",
  "Rajshahi",
  "Barishal",
  "Sylhet",
  "Rangpur",
  "Mymensingh",
] as const;
export type BDDivision = (typeof BD_DIVISIONS)[number];

/** district -> division. Canonical spellings use the official names. */
export const BD_DISTRICTS: Record<string, BDDivision> = {
  // Dhaka (13)
  Dhaka: "Dhaka",
  Gazipur: "Dhaka",
  Narayanganj: "Dhaka",
  Tangail: "Dhaka",
  Kishoreganj: "Dhaka",
  Manikganj: "Dhaka",
  Munshiganj: "Dhaka",
  Narsingdi: "Dhaka",
  Faridpur: "Dhaka",
  Gopalganj: "Dhaka",
  Madaripur: "Dhaka",
  Rajbari: "Dhaka",
  Shariatpur: "Dhaka",
  // Chattogram (11)
  Chattogram: "Chattogram",
  "Cox's Bazar": "Chattogram",
  Cumilla: "Chattogram",
  Brahmanbaria: "Chattogram",
  Chandpur: "Chattogram",
  Lakshmipur: "Chattogram",
  Noakhali: "Chattogram",
  Feni: "Chattogram",
  Khagrachari: "Chattogram",
  Rangamati: "Chattogram",
  Bandarban: "Chattogram",
  // Khulna (10)
  Khulna: "Khulna",
  Bagerhat: "Khulna",
  Satkhira: "Khulna",
  Jashore: "Khulna",
  Jhenaidah: "Khulna",
  Magura: "Khulna",
  Narail: "Khulna",
  Kushtia: "Khulna",
  Chuadanga: "Khulna",
  Meherpur: "Khulna",
  // Rajshahi (8)
  Rajshahi: "Rajshahi",
  Natore: "Rajshahi",
  Naogaon: "Rajshahi",
  Chapainawabganj: "Rajshahi",
  Pabna: "Rajshahi",
  Sirajganj: "Rajshahi",
  Bogura: "Rajshahi",
  Joypurhat: "Rajshahi",
  // Barishal (6)
  Barishal: "Barishal",
  Bhola: "Barishal",
  Patuakhali: "Barishal",
  Pirojpur: "Barishal",
  Barguna: "Barishal",
  Jhalokati: "Barishal",
  // Sylhet (4)
  Sylhet: "Sylhet",
  Moulvibazar: "Sylhet",
  Habiganj: "Sylhet",
  Sunamganj: "Sylhet",
  // Rangpur (8)
  Rangpur: "Rangpur",
  Dinajpur: "Rangpur",
  Nilphamari: "Rangpur",
  Gaibandha: "Rangpur",
  Kurigram: "Rangpur",
  Lalmonirhat: "Rangpur",
  Thakurgaon: "Rangpur",
  Panchagarh: "Rangpur",
  // Mymensingh (4)
  Mymensingh: "Mymensingh",
  Jamalpur: "Mymensingh",
  Netrokona: "Mymensingh",
  Sherpur: "Mymensingh",
};

/** Older / anglicised spellings customers still type, mapped to canonical. */
export const BD_DISTRICT_ALIASES: Record<string, string> = {
  Jessore: "Jashore",
  Bogra: "Bogura",
  Barisal: "Barishal",
  Chittagong: "Chattogram",
  Comilla: "Cumilla",
  "Coxs Bazar": "Cox's Bazar",
  "Cox Bazar": "Cox's Bazar",
  "Chapai Nawabganj": "Chapainawabganj",
  "Chapai Nawabgonj": "Chapainawabganj",
  Jhalokathi: "Jhalokati",
  Netrokona: "Netrokona",
};

/** Normalise a typed district to its canonical spelling (alias-aware). */
export function normalizeDistrict(input: string): string | null {
  const trimmed = input.trim();
  if (BD_DISTRICTS[trimmed]) return trimmed;
  if (BD_DISTRICT_ALIASES[trimmed]) return BD_DISTRICT_ALIASES[trimmed];
  const lower = trimmed.toLowerCase();
  const byLower = Object.keys(BD_DISTRICTS).find((d) => d.toLowerCase() === lower);
  if (byLower) return byLower;
  const aliasLower = Object.keys(BD_DISTRICT_ALIASES).find((a) => a.toLowerCase() === lower);
  if (aliasLower) return BD_DISTRICT_ALIASES[aliasLower];
  return null;
}

export function divisionForDistrict(district: string): BDDivision | null {
  const canonical = normalizeDistrict(district);
  return canonical ? BD_DISTRICTS[canonical] : null;
}

/* ------------------------------------------------------------------ */
/* Address validation (spec §3.6, §15)                                 */
/* ------------------------------------------------------------------ */

export const checkoutAddressSchema = z
  .object({
    fullName: z.string().trim().min(2, "Full name is required").max(100),
    /** Accepts 01XXXXXXXXX / +8801XXXXXXXXX / spaces / hyphens; normalised to +8801XXXXXXXXX. */
    phone: z
      .string()
      .trim()
      .min(11, "Phone number is required")
      .transform((v, ctx) => {
        try {
          return normalizeBDPhone(v);
        } catch {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: "Enter a valid Bangladesh mobile number (01XXXXXXXXX or +8801XXXXXXXXX)",
          });
          return z.NEVER;
        }
      }),
    addressLine1: z.string().trim().min(5, "Address is required").max(200),
    upazila: z.string().trim().max(100).optional(),
    landmark: z.string().trim().max(100).optional(),
    /** Must be a real Bangladesh district (alias spellings accepted). */
    district: z
      .string()
      .trim()
      .min(2, "District is required")
      .transform((v, ctx) => {
        const canonical = normalizeDistrict(v);
        if (!canonical) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, message: `"${v}" is not a Bangladesh district` });
          return z.NEVER;
        }
        return canonical;
      }),
    /** Must match the district's division. */
    division: z.string().trim().min(2, "Division is required"),
    postalCode: z
      .string()
      .trim()
      .regex(/^\d{4}$/, "Postcode must be 4 digits")
      .optional()
      .or(z.literal("")),
    notes: z.string().trim().max(500).optional(),
  })
  .superRefine((v, ctx) => {
    const expected = BD_DISTRICTS[v.district];
    if (expected && v.division !== expected) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["division"],
        message: `${v.district} is in ${expected} division, not ${v.division}`,
      });
    }
    if (!BD_DIVISIONS.includes(v.division as BDDivision)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["division"],
        message: `"${v.division}" is not a Bangladesh division`,
      });
    }
  });

export type CheckoutAddress = z.infer<typeof checkoutAddressSchema>;

/** Billing address: same shape as shipping; the caller decides same-vs-separate. */
export const billingAddressSchema = checkoutAddressSchema;
export type BillingAddress = z.infer<typeof billingAddressSchema>;

export const checkoutLineSchema = z.object({
  variantId: z.string().min(1, "Variant is required"),
  quantity: z.number().int("Quantity must be a whole number").min(1).max(10),
});

export const checkoutInputSchema = z.object({
  lines: z.array(checkoutLineSchema).min(1, "Add at least one item to the order").max(100),
  customer: z.object({
    email: z.string().trim().email("Enter a valid email address").max(200),
    firstName: z.string().trim().max(100).optional(),
    lastName: z.string().trim().max(100).optional(),
    phone: z
      .string()
      .trim()
      .transform((v, ctx) => {
        if (!v) return undefined;
        try {
          return normalizeBDPhone(v);
        } catch {
          ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Enter a valid Bangladesh mobile number" });
          return z.NEVER;
        }
      })
      .optional(),
  }),
  shippingAddress: checkoutAddressSchema,
  billingAddress: billingAddressSchema.optional(),
  shippingMethod: z.enum(["standard", "express", "pickup"]),
  paymentMethod: z.string().min(1, "Payment method is required"),
  orderNote: z.string().trim().max(1000).optional(),
  customerId: z.string().optional(),
  /** Discount code the customer entered (4–30 letters/digits). Validated
   *  server-side in createOrder; automatic discounts need no code. */
  discountCode: z.string().trim().max(30).optional(),
  idempotencyKey: z.string().min(1).max(200),
});

export type CheckoutInputData = z.infer<typeof checkoutInputSchema>;

/* ------------------------------------------------------------------ */
/* Totals (spec §10) — integer paisa only                              */
/* ------------------------------------------------------------------ */

export interface CalcTotalsInput {
  lines: Array<{ unitPricePaisa: number; quantity: number }>;
  shippingPaisa: number;
  /** VAT rate in basis points (500 = 5%). */
  taxRateBps: number;
  /** True when the stored prices already include tax. */
  priceIncludesTax: boolean;
  codFeePaisa: number;
  /** Phase 8 (discounts) slots in here; stays 0 in Phase 6. */
  discountPaisa?: number;
}

export interface CalcTotalsResult {
  subtotalPaisa: number;
  discountPaisa: number;
  shippingPaisa: number;
  taxPaisa: number;
  codFeePaisa: number;
  totalPaisa: number;
}

function assertPaisa(n: number, field: string): void {
  if (!Number.isInteger(n) || n < 0) throw new Error(`${field} must be a non-negative integer (paisa)`);
}

export function calcTotals(input: CalcTotalsInput): CalcTotalsResult {
  const discountPaisa = input.discountPaisa ?? 0;
  assertPaisa(discountPaisa, "discountPaisa");
  assertPaisa(input.shippingPaisa, "shippingPaisa");
  assertPaisa(input.codFeePaisa, "codFeePaisa");
  if (!Number.isInteger(input.taxRateBps) || input.taxRateBps < 0 || input.taxRateBps > 10000) {
    throw new Error("taxRateBps must be an integer between 0 and 10000");
  }
  let subtotalPaisa = 0;
  for (const line of input.lines) {
    assertPaisa(line.unitPricePaisa, "unitPricePaisa");
    if (!Number.isInteger(line.quantity) || line.quantity < 0) {
      throw new Error("quantity must be a non-negative integer");
    }
    subtotalPaisa += line.unitPricePaisa * line.quantity;
  }
  const taxableBase = subtotalPaisa - discountPaisa + input.shippingPaisa;
  if (taxableBase < 0) throw new Error("Discount cannot exceed the subtotal plus shipping");
  let taxPaisa: number;
  if (input.priceIncludesTax) {
    // Tax is already inside the prices: extract it (base * rate / (10000 + rate)).
    taxPaisa = Math.round((taxableBase * input.taxRateBps) / (10000 + input.taxRateBps));
  } else {
    taxPaisa = Math.round((taxableBase * input.taxRateBps) / 10000);
  }
  const totalPaisa =
    subtotalPaisa - discountPaisa + input.shippingPaisa + input.codFeePaisa + (input.priceIncludesTax ? 0 : taxPaisa);
  return { subtotalPaisa, discountPaisa, shippingPaisa: input.shippingPaisa, taxPaisa, codFeePaisa: input.codFeePaisa, totalPaisa };
}

/* ------------------------------------------------------------------ */
/* Shipping quotes (spec §12)                                          */
/* ------------------------------------------------------------------ */

export type ShippingRateKind = "flat" | "weight" | "price" | "free_above";
export type ShippingMethod = "standard" | "express" | "pickup";

export interface ShippingRateInput {
  method: string;
  kind: ShippingRateKind;
  flatPaisa?: number | null;
  perKgPaisa?: number | null;
  freeAbovePaisa?: number | null;
  estimatedDaysMin: number;
  estimatedDaysMax: number;
  isActive: boolean;
}

export interface ShippingQuoteInput {
  /** Either a zone object carrying `rates`, or the rate list itself. */
  zone: { rates: ShippingRateInput[] } | ShippingRateInput[];
  method: string;
  subtotalPaisa: number;
  weightGrams: number;
}

export interface ShippingQuote {
  ratePaisa: number;
  estimatedDaysMin: number;
  estimatedDaysMax: number;
}

/**
 * Price a delivery from the zone's rates. `free_above` is free at or
 * above the threshold and falls back to `flatPaisa` below it; `weight`
 * charges per started kilogram; `price` falls back to `flatPaisa`
 * (subtotal tiers are a Phase 8 settings addition). Returns null when
 * the method has no active rate in the zone.
 */
export function shippingQuote(input: ShippingQuoteInput): ShippingQuote | null {
  const rates = Array.isArray(input.zone) ? input.zone : input.zone.rates;
  const rate = rates.find((r) => r.method === input.method && r.isActive);
  if (!rate) return null;
  let ratePaisa: number;
  switch (rate.kind) {
    case "flat":
      ratePaisa = rate.flatPaisa ?? 0;
      break;
    case "weight": {
      const kg = Math.max(1, Math.ceil(input.weightGrams / 1000));
      ratePaisa = (rate.perKgPaisa ?? 0) * kg;
      break;
    }
    case "free_above":
      ratePaisa = rate.freeAbovePaisa != null && input.subtotalPaisa >= rate.freeAbovePaisa ? 0 : (rate.flatPaisa ?? 0);
      break;
    case "price":
      ratePaisa = rate.freeAbovePaisa != null && input.subtotalPaisa >= rate.freeAbovePaisa ? 0 : (rate.flatPaisa ?? 0);
      break;
    default:
      return null;
  }
  return { ratePaisa, estimatedDaysMin: rate.estimatedDaysMin, estimatedDaysMax: rate.estimatedDaysMax };
}

/* ------------------------------------------------------------------ */
/* Order numbers (spec §10)                                            */
/* ------------------------------------------------------------------ */

/** e.g. ORD-10001, INV-10001. Prefix is 2–6 uppercase letters. */
export const ORDER_NUMBER_RE = /^[A-Z]{2,6}-\d+$/;

export function formatOrderNumber(prefix: string, n: number): string {
  if (!/^[A-Z]{2,6}$/.test(prefix)) throw new Error(`Invalid order number prefix: "${prefix}"`);
  if (!Number.isInteger(n) || n < 1) throw new Error("Order number must be a positive integer");
  return `${prefix}-${n}`;
}
