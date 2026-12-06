"use client";
/**
 * Checkout form (Phase 6, spec §3.6/§9/§10/§12/§15).
 * Single page: contact + Bangladesh delivery address (district /
 * division select from the 64 districts, BD phone normalisation),
 * delivery method with live price + estimated days, payment method
 * (only methods enabled in settings and allowed for the order total),
 * order summary with live totals (integer paisa throughout).
 *
 * Resilience (§15): the form state and the order idempotency key are
 * saved in localStorage, so a network drop or a gateway failure never
 * loses the cart or the form; a retry resends the same key and
 * createOrder returns the existing order instead of a duplicate.
 * Stock is re-checked on load and before submit — anything that
 * changed is named exactly and the bag is corrected.
 */
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { formatBDT } from "@ecommerce/core/money";
import {
  BD_DISTRICTS,
  BD_DIVISIONS,
  calcTotals,
  divisionForDistrict,
  shippingQuote,
  type ShippingRateInput,
} from "@ecommerce/core/checkout";
import { useBag } from "@/components/BagProvider";
import type { CheckoutPageData } from "@/lib/checkout-server";

/** Client-side copy of `listAvailableMethods` (the payments package
 *  imports node:crypto and cannot be bundled into a client component):
 *  enabled, and within the method's min/max order amounts. */
function availableMethods(
  totalPaisa: number,
  settings: CheckoutPageData["payment"]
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

const FORM_KEY = "rarehaul-checkout-form-v1";
const IDEMPOTENCY_KEY = "rarehaul-checkout-key-v1";

interface FormState {
  email: string;
  firstName: string;
  lastName: string;
  phone: string;
  fullName: string;
  addressLine1: string;
  upazila: string;
  landmark: string;
  district: string;
  division: string;
  postalCode: string;
  orderNote: string;
  shippingMethod: string;
  paymentMethod: string;
  billingSame: boolean;
}

const EMPTY_FORM: FormState = {
  email: "",
  firstName: "",
  lastName: "",
  phone: "",
  fullName: "",
  addressLine1: "",
  upazila: "",
  landmark: "",
  district: "Dhaka",
  division: "Dhaka",
  postalCode: "",
  orderNote: "",
  shippingMethod: "standard",
  paymentMethod: "cod",
  billingSame: true,
};

function loadForm(): FormState {
  try {
    const raw = localStorage.getItem(FORM_KEY);
    if (raw) return { ...EMPTY_FORM, ...(JSON.parse(raw) as Partial<FormState>) };
  } catch { /* corrupted form: start empty */ }
  return EMPTY_FORM;
}

function getOrCreateIdempotencyKey(): string {
  try {
    const existing = localStorage.getItem(IDEMPOTENCY_KEY);
    if (existing) return existing;
    const key = crypto.randomUUID();
    localStorage.setItem(IDEMPOTENCY_KEY, key);
    return key;
  } catch {
    return crypto.randomUUID();
  }
}

export interface CheckoutPrefill {
  email: string;
  firstName: string | null;
  lastName: string | null;
  phone: string | null;
  addresses: Array<{
    id: string;
    label: string;
    fullName: string;
    phone: string;
    addressLine1: string;
    area: string;
    district: string;
    division: string;
    postcode?: string;
    isDefault: boolean;
  }>;
}

const METHOD_LABELS: Record<string, string> = {
  standard: "Standard delivery",
  express: "Express delivery",
  pickup: "Store pickup",
};

export default function CheckoutForm({
  data,
  prefill,
}: {
  data: CheckoutPageData;
  prefill: CheckoutPrefill | null;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { lines, catalogProducts, setQuantity, removeLine } = useBag();
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [loaded, setLoaded] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stockNotes, setStockNotes] = useState<string[]>([]);
  const [checkingStock, setCheckingStock] = useState(false);
  const [failedOrder, setFailedOrder] = useState<string | null>(null);
  // Discounts (spec §11): a code the customer applied, and the
  // server-side preview (amount + free shipping) for the current bag.
  // The preview is advisory — createOrder re-validates everything.
  const [coupon, setCoupon] = useState("");
  const [appliedCode, setAppliedCode] = useState<string | null>(null);
  const [discountPreview, setDiscountPreview] = useState<{
    discountPaisa: number;
    freeShipping: boolean;
    applied: Array<{ name: string; type: string; code: string | null; amountPaisa: number; freeShipping: boolean }>;
  } | null>(null);
  const [couponError, setCouponError] = useState<string | null>(null);
  const [couponChecking, setCouponChecking] = useState(false);
  const [couponNote, setCouponNote] = useState<string | null>(null);

  // Load the saved form (or the signed-in customer's details) once.
  useEffect(() => {
    const saved = loadForm();
    if (prefill) {
      const def = prefill.addresses.find((a) => a.isDefault) ?? prefill.addresses[0];
      setForm({
        ...saved,
        email: saved.email || prefill.email,
        firstName: saved.firstName || prefill.firstName || "",
        lastName: saved.lastName || prefill.lastName || "",
        phone: saved.phone || prefill.phone || "",
        fullName: saved.fullName || def?.fullName || "",
        addressLine1: saved.addressLine1 || def?.addressLine1 || "",
        district: saved.district || def?.district || "Dhaka",
        division: saved.division || def?.division || "Dhaka",
        postalCode: saved.postalCode || def?.postcode || "",
      });
    } else {
      setForm(saved);
    }
    setLoaded(true);
    const failure = searchParams.get("payment");
    if (failure === "failed") {
      setError("The payment did not go through. Your order is still held — please try again or choose another payment method.");
      const order = searchParams.get("order");
      if (order) setFailedOrder(order);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Persist the form on every change (§15: a network drop never loses it).
  useEffect(() => {
    if (loaded) {
      try {
        localStorage.setItem(FORM_KEY, JSON.stringify(form));
      } catch { /* storage full/unavailable: the form still works in-memory */ }
    }
  }, [form, loaded]);

  const detailedLines = useMemo(
    () =>
      lines
        .map((l) => {
          const product = catalogProducts.find((p) => p.handle === l.productHandle);
          const variant = product?.variants.find((v) => v.id === l.variantId);
          return variant && product ? { line: l, product, variant } : null;
        })
        .filter((x): x is NonNullable<typeof x> => x !== null),
    [lines, catalogProducts]
  );

  const subtotalPaisa = detailedLines.reduce((n, d) => n + d.variant.pricePaisa * d.line.quantity, 0);
  const weightGrams = detailedLines.reduce((n, d) => n + (d.variant.weightGrams ?? 0) * d.line.quantity, 0);
  const bagSignature = lines.map((l) => `${l.variantId}:${l.quantity}`).join(",");

  /** Ask the server what discounts apply to the current bag (code + automatic). */
  async function refreshDiscount(code: string | null, email?: string): Promise<boolean> {
    if (lines.length === 0) {
      setDiscountPreview(null);
      return true;
    }
    setCouponChecking(true);
    try {
      const res = await fetch("/api/checkout/validate-code", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(code ? { code } : {}),
          lines: lines.map((l) => ({ variantId: l.variantId, quantity: l.quantity })),
          ...(email && email.includes("@") ? { customerEmail: email } : {}),
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        message?: string;
        discountPaisa?: number;
        freeShipping?: boolean;
        applied?: Array<{ name: string; type: string; code: string | null; amountPaisa: number; freeShipping: boolean }>;
      };
      if (!res.ok || !json.ok) {
        // Invalid code: the server's message is the spec's exact string.
        setCouponError(json.message ?? "This code is not valid for your order.");
        setCouponNote(null);
        return false;
      }
      setCouponError(null);
      setDiscountPreview({
        discountPaisa: json.discountPaisa ?? 0,
        freeShipping: json.freeShipping ?? false,
        applied: json.applied ?? [],
      });
      const names = (json.applied ?? []).filter((a) => a.code == null).map((a) => a.name);
      setCouponNote(names.length > 0 ? `Automatic discount applied: ${names.join(", ")}` : null);
      return true;
    } catch {
      // Preview failure never blocks checkout — the server re-validates
      // at order time and the totals fall back to no discount.
      setDiscountPreview(null);
      return true;
    } finally {
      setCouponChecking(false);
    }
  }

  // Restore a code the customer applied on the bag page, then refresh
  // the discount preview whenever the bag changes.
  useEffect(() => {
    if (!loaded) return;
    try {
      const stored = localStorage.getItem("rarehaul-discount-code");
      if (stored && !appliedCode) {
        setCoupon(stored);
        setAppliedCode(stored);
      }
    } catch { /* no stored code */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded]);
  useEffect(() => {
    if (!loaded || lines.length === 0) return;
    void refreshDiscount(appliedCode);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded, bagSignature, appliedCode]);

  async function applyCoupon(e: React.FormEvent) {
    e.preventDefault();
    const code = coupon.trim().toUpperCase();
    if (!code) {
      setCouponError("Enter a discount code.");
      return;
    }
    const ok = await refreshDiscount(code, form.email);
    if (ok) {
      setAppliedCode(code);
      setCoupon(code);
      try {
        localStorage.setItem("rarehaul-discount-code", code);
      } catch { /* storage unavailable */ }
    } else {
      setAppliedCode(null);
      try {
        localStorage.removeItem("rarehaul-discount-code");
      } catch { /* storage unavailable */ }
    }
  }

  function removeCoupon() {
    setAppliedCode(null);
    setCoupon("");
    setCouponError(null);
    try {
      localStorage.removeItem("rarehaul-discount-code");
    } catch { /* storage unavailable */ }
    void refreshDiscount(null);
  }

  const zone = data.shipping[0] ?? null;
  const rates: ShippingRateInput[] = useMemo(
    () =>
      (zone?.rates ?? []).map((r) => ({
        method: r.method,
        kind: r.kind as ShippingRateInput["kind"],
        flatPaisa: r.flatPaisa,
        perKgPaisa: r.perKgPaisa,
        freeAbovePaisa: r.freeAbovePaisa,
        estimatedDaysMin: r.estimatedDaysMin,
        estimatedDaysMax: r.estimatedDaysMax,
        isActive: r.isActive,
      })),
    [zone]
  );

  const quote = useMemo(
    () =>
      shippingQuote({
        zone: rates,
        method: form.shippingMethod,
        subtotalPaisa,
        weightGrams,
      }),
    [rates, form.shippingMethod, subtotalPaisa, weightGrams]
  );

  // Payment methods available for the current total (enabled + min/max).
  // The total here is the discounted total — a discount can bring an
  // order under a method's minimum, and the server enforces it too.
  const methodsForTotal = useMemo(() => {
    const preview = calcTotals({
      lines: detailedLines.map((d) => ({ unitPricePaisa: d.variant.pricePaisa, quantity: d.line.quantity })),
      shippingPaisa: discountPreview?.freeShipping ? 0 : (quote?.ratePaisa ?? 0),
      taxRateBps: data.tax.vatRateBps,
      priceIncludesTax: data.tax.priceIncludesTax,
      codFeePaisa: 0,
      discountPaisa: discountPreview?.discountPaisa ?? 0,
    });
    return { methods: availableMethods(preview.totalPaisa, data.payment), previewTotal: preview.totalPaisa };
  }, [data.payment, data.tax, detailedLines, quote, discountPreview]);

  const totals = useMemo(() => {
    const codFee = form.paymentMethod === "cod" ? (data.payment.cod?.codFeePaisa ?? 0) : 0;
    return calcTotals({
      lines: detailedLines.map((d) => ({ unitPricePaisa: d.variant.pricePaisa, quantity: d.line.quantity })),
      shippingPaisa: discountPreview?.freeShipping ? 0 : (quote?.ratePaisa ?? 0),
      taxRateBps: data.tax.vatRateBps,
      priceIncludesTax: data.tax.priceIncludesTax,
      codFeePaisa: codFee,
      discountPaisa: discountPreview?.discountPaisa ?? 0,
    });
  }, [detailedLines, quote, data.tax, data.payment, form.paymentMethod, discountPreview]);

  const set = (patch: Partial<FormState>) => setForm((f) => ({ ...f, ...patch }));

  const onDistrict = (district: string) => {
    const division = divisionForDistrict(district) ?? form.division;
    set({ district, division });
  };

  /** Re-check live stock; correct the bag and name exactly what changed. */
  async function recheckStock(): Promise<boolean> {
    if (lines.length === 0) return false;
    setCheckingStock(true);
    try {
      const res = await fetch(
        `/api/checkout/stock?variantIds=${encodeURIComponent(lines.map((l) => l.variantId).join(","))}`
      );
      if (!res.ok) return true; // server-side checkout is the enforcement; do not block on a failed check
      const json = (await res.json()) as {
        levels: Array<{ variantId: string; available: number }>;
      };
      const notes: string[] = [];
      let changed = false;
      for (const level of json.levels) {
        const line = lines.find((l) => l.variantId === level.variantId);
        if (!line) continue;
        const product = catalogProducts.find((p) => p.handle === line.productHandle);
        const variant = product?.variants.find((v) => v.id === line.variantId);
        const name = variant ? `${product?.title} (${variant.sku})` : line.variantId;
        if (level.available <= 0) {
          removeLine(line.variantId);
          notes.push(`${name} is now sold out and was removed from your bag.`);
          changed = true;
        } else if (level.available < line.quantity) {
          setQuantity(line.variantId, level.available);
          notes.push(`Only ${level.available} left of ${name} — quantity reduced.`);
          changed = true;
        }
      }
      // Lines the API did not return (variant deleted / product archived).
      for (const line of lines) {
        if (json.levels.some((l) => l.variantId === line.variantId)) continue;
        removeLine(line.variantId);
        notes.push("An item in your bag is no longer available and was removed.");
        changed = true;
      }
      setStockNotes(notes);
      return !changed;
    } catch {
      return true;
    } finally {
      setCheckingStock(false);
    }
  }

  useEffect(() => {
    if (loaded && lines.length > 0) void recheckStock();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded]);

  const minOrder = data.checkout.minOrderPaisa;
  const belowMinimum = totals.totalPaisa > 0 && totals.totalPaisa < minOrder;
  const paymentAvailable = methodsForTotal.methods.some((m) => m.id === form.paymentMethod);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setFailedOrder(null);
    if (lines.length === 0) {
      setError("Your bag is empty.");
      return;
    }
    if (!paymentAvailable) {
      setError("Please choose a payment method that is available for this order total.");
      return;
    }
    if (belowMinimum) {
      setError(`Minimum order value is ${formatBDT(minOrder)}.`);
      return;
    }
    setSubmitting(true);
    try {
      const stockOk = await recheckStock();
      if (!stockOk) {
        setError("Some items in your bag changed — please review the updated bag above and try again.");
        setSubmitting(false);
        return;
      }
      const res = await fetch("/api/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          lines: lines.map((l) => ({ variantId: l.variantId, quantity: l.quantity })),
          customer: {
            email: form.email,
            firstName: form.firstName || undefined,
            lastName: form.lastName || undefined,
            phone: form.phone || undefined,
          },
          shippingAddress: {
            fullName: form.fullName,
            phone: form.phone,
            addressLine1: form.addressLine1,
            upazila: form.upazila || undefined,
            landmark: form.landmark || undefined,
            district: form.district,
            division: form.division,
            postalCode: form.postalCode || undefined,
          },
          shippingMethod: form.shippingMethod,
          paymentMethod: form.paymentMethod,
          orderNote: data.checkout.orderNoteEnabled && form.orderNote ? form.orderNote : undefined,
          ...(appliedCode ? { discountCode: appliedCode } : {}),
          idempotencyKey: getOrCreateIdempotencyKey(),
        }),
      });
      const json = (await res.json()) as {
        orderNumber?: string;
        error?: string;
        errors?: string[];
        payment?: { status?: string; redirectUrl?: string; message?: string };
      };
      if (!res.ok) {
        // "Only N left" (or a vanished item): re-check stock, correct the
        // bag, and name the change instead of failing silently.
        if (/only \d+ left|no longer available/i.test(json.error ?? "")) {
          await recheckStock();
        }
        // The server re-validated the code and rejected it (expired,
        // used up, or no longer valid for this order): drop it so the
        // customer can try another code instead of resubmitting the same one.
        if (/not valid for your order/i.test(json.error ?? "")) {
          removeCoupon();
        }
        setError(json.error ?? "Could not place the order. Please try again.");
        if (json.orderNumber) setFailedOrder(json.orderNumber);
        setSubmitting(false);
        return;
      }
      // The order exists now — the bag is cleared on the success page,
      // not here, so a redirect failure never loses the order.
      if (json.payment?.redirectUrl) {
        window.location.href = json.payment.redirectUrl;
        return;
      }
      router.push(`/checkout/success?order=${encodeURIComponent(json.orderNumber ?? "")}`);
    } catch {
      setError("The network dropped while placing your order. Your bag and this form are saved — please try again (the same order will not be created twice).");
      setSubmitting(false);
    }
  }

  if (!loaded) {
    return <p className="py-16 text-center">Loading checkout…</p>;
  }

  if (!data.checkout.guestCheckout && !prefill) {
    return (
      <div className="max-w-[800px] mx-auto px-4 md:px-6 py-16 text-center">
        <h1 className="text-3xl font-extrabold uppercase">Checkout</h1>
        <p className="mt-6 text-lg">Guest checkout is turned off — please sign in to place an order.</p>
        <Link href="/account/signin" className="btn mt-8">Sign in</Link>
      </div>
    );
  }

  if (lines.length === 0) {
    return (
      <div className="max-w-[800px] mx-auto px-4 md:px-6 py-16 text-center">
        <h1 className="text-3xl font-extrabold uppercase">Checkout</h1>
        <p className="mt-6 text-lg">Your bag is empty.</p>
        <Link href="/collections/new" className="btn mt-8">Continue shopping</Link>
      </div>
    );
  }

  const districtsByDivision = BD_DIVISIONS.map((division) => ({
    division,
    districts: Object.entries(BD_DISTRICTS)
      .filter(([, d]) => d === division)
      .map(([name]) => name),
  }));

  return (
    <div className="max-w-[1600px] mx-auto px-4 md:px-6 lg:px-12 py-6">
      <h1 className="text-3xl font-extrabold uppercase">Checkout</h1>
      {checkingStock && <p className="mt-2 text-sm text-[var(--color-text-muted)]">Re-checking stock…</p>}
      {stockNotes.length > 0 && (
        <div role="alert" className="mt-4 border border-[#E5E5E5] bg-[#FFF7E6] p-4 text-sm">
          {stockNotes.map((n, i) => (
            <p key={i}>{n}</p>
          ))}
        </div>
      )}
      {error && (
        <div role="alert" className="mt-4 border border-[#D30005] bg-[#FDECEA] p-4 text-sm">
          <p className="font-semibold text-[#D30005]">{error}</p>
          {failedOrder && <p className="mt-1">Order {failedOrder} is placed and held — you can retry payment from your order page.</p>}
        </div>
      )}
      <form onSubmit={submit} className="grid lg:grid-cols-[1fr_360px] gap-10 mt-6">
        <div className="space-y-8">
          <section className="border border-[#E5E5E5] rounded p-5">
            <h2 className="font-bold text-lg">Contact</h2>
            <div className="grid sm:grid-cols-2 gap-4 mt-4">
              <label className="block text-sm">
                Email address
                <input required type="email" value={form.email} onChange={(e) => set({ email: e.target.value })} className="mt-1 w-full border border-[#E5E5E5] rounded px-3 py-2" autoComplete="email" />
              </label>
              <label className="block text-sm">
                Phone {data.checkout.phoneRequired ? "(required)" : "(optional)"}
                <input
                  required={data.checkout.phoneRequired}
                  type="tel"
                  value={form.phone}
                  onChange={(e) => set({ phone: e.target.value })}
                  placeholder="01XXXXXXXXX"
                  className="mt-1 w-full border border-[#E5E5E5] rounded px-3 py-2"
                  autoComplete="tel"
                />
                <span className="text-xs text-[var(--color-text-muted)]">Bangladesh mobile — 01XXXXXXXXX or +8801XXXXXXXXX.</span>
              </label>
              <label className="block text-sm">
                First name
                <input type="text" value={form.firstName} onChange={(e) => set({ firstName: e.target.value })} className="mt-1 w-full border border-[#E5E5E5] rounded px-3 py-2" autoComplete="given-name" />
              </label>
              <label className="block text-sm">
                Last name
                <input type="text" value={form.lastName} onChange={(e) => set({ lastName: e.target.value })} className="mt-1 w-full border border-[#E5E5E5] rounded px-3 py-2" autoComplete="family-name" />
              </label>
            </div>
          </section>

          <section className="border border-[#E5E5E5] rounded p-5">
            <h2 className="font-bold text-lg">Delivery address</h2>
            <div className="grid sm:grid-cols-2 gap-4 mt-4">
              <label className="block text-sm">
                Full name
                <input required minLength={2} value={form.fullName} onChange={(e) => set({ fullName: e.target.value })} className="mt-1 w-full border border-[#E5E5E5] rounded px-3 py-2" autoComplete="name" />
              </label>
              <label className="block text-sm">
                House / road / address
                <input required minLength={5} value={form.addressLine1} onChange={(e) => set({ addressLine1: e.target.value })} className="mt-1 w-full border border-[#E5E5E5] rounded px-3 py-2" autoComplete="street-address" />
              </label>
              <label className="block text-sm">
                Upazila / thana
                <input type="text" value={form.upazila} onChange={(e) => set({ upazila: e.target.value })} className="mt-1 w-full border border-[#E5E5E5] rounded px-3 py-2" />
              </label>
              <label className="block text-sm">
                Landmark (optional)
                <input type="text" value={form.landmark} onChange={(e) => set({ landmark: e.target.value })} className="mt-1 w-full border border-[#E5E5E5] rounded px-3 py-2" />
              </label>
              <label className="block text-sm">
                District
                <select required value={form.district} onChange={(e) => onDistrict(e.target.value)} className="mt-1 w-full border border-[#E5E5E5] rounded px-3 py-2 bg-white">
                  {districtsByDivision.map(({ division, districts }) => (
                    <optgroup key={division} label={division}>
                      {districts.map((d) => (
                        <option key={d} value={d}>{d}</option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              </label>
              <label className="block text-sm">
                Division
                <select required value={form.division} onChange={(e) => set({ division: e.target.value })} className="mt-1 w-full border border-[#E5E5E5] rounded px-3 py-2 bg-white">
                  {BD_DIVISIONS.map((d) => (
                    <option key={d} value={d}>{d}</option>
                  ))}
                </select>
              </label>
              <label className="block text-sm">
                Postcode (optional, 4 digits)
                <input type="text" inputMode="numeric" pattern="\d{4}" value={form.postalCode} onChange={(e) => set({ postalCode: e.target.value })} className="mt-1 w-full border border-[#E5E5E5] rounded px-3 py-2" autoComplete="postal-code" />
              </label>
            </div>
            {prefill && prefill.addresses.length > 0 && (
              <div className="mt-4">
                <p className="text-sm font-semibold">Saved addresses</p>
                <div className="flex flex-wrap gap-2 mt-2">
                  {prefill.addresses.map((a) => (
                    <button
                      key={a.id}
                      type="button"
                      className="btn btn--secondary"
                      onClick={() => set({ fullName: a.fullName, phone: a.phone, addressLine1: a.addressLine1, district: a.district, division: a.division, postalCode: a.postcode ?? "" })}
                    >
                      Use {a.label}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </section>

          <section className="border border-[#E5E5E5] rounded p-5">
            <h2 className="font-bold text-lg">Delivery method</h2>
            <div className="mt-4 space-y-2" role="radiogroup" aria-label="Delivery method">
              {(["standard", "express", "pickup"] as const).map((method) => {
                const q = shippingQuote({ zone: rates, method, subtotalPaisa, weightGrams });
                if (!q) return null;
                const days = q.estimatedDaysMin === q.estimatedDaysMax
                  ? q.estimatedDaysMin === 0 ? "Today" : `${q.estimatedDaysMin} day${q.estimatedDaysMin === 1 ? "" : "s"}`
                  : `${q.estimatedDaysMin}–${q.estimatedDaysMax} days`;
                return (
                  <label key={method} className="flex items-center justify-between gap-4 border border-[#E5E5E5] rounded px-4 py-3 cursor-pointer">
                    <span className="flex items-center gap-3">
                      <input type="radio" name="shippingMethod" checked={form.shippingMethod === method} onChange={() => set({ shippingMethod: method })} />
                      <span>
                        <span className="block font-semibold">{METHOD_LABELS[method]}</span>
                        <span className="block text-sm text-[var(--color-text-muted)]">{days}</span>
                      </span>
                    </span>
                    <span className="font-semibold">{q.ratePaisa === 0 ? "Free" : formatBDT(q.ratePaisa)}</span>
                  </label>
                );
              })}
            </div>
            {!quote && <p role="alert" className="mt-2 text-sm text-[#D30005]">No delivery method is available for this order — please check your district.</p>}
          </section>

          <section className="border border-[#E5E5E5] rounded p-5">
            <h2 className="font-bold text-lg">Payment</h2>
            {methodsForTotal.methods.length === 0 ? (
              <p role="alert" className="mt-2 text-sm text-[#D30005]">No payment method is available for this order total.</p>
            ) : (
              <div className="mt-4 space-y-2" role="radiogroup" aria-label="Payment method">
                {methodsForTotal.methods.map((m) => (
                  <label key={m.id} className="flex items-center justify-between gap-4 border border-[#E5E5E5] rounded px-4 py-3 cursor-pointer">
                    <span className="flex items-center gap-3">
                      <input type="radio" name="paymentMethod" checked={form.paymentMethod === m.id} onChange={() => set({ paymentMethod: m.id })} />
                      <span className="font-semibold">
                        {m.displayName}
                        {m.id === "cod" && (m.codFeePaisa ?? 0) > 0 && <span className="block text-sm font-normal text-[var(--color-text-muted)]">Cash on delivery fee {formatBDT(m.codFeePaisa ?? 0)}</span>}
                        {m.id !== "cod" && data.gatewayModes[m.id]?.simulation && <span className="block text-sm font-normal text-[var(--color-text-muted)]">Sandbox simulation — no real payment is processed</span>}
                      </span>
                    </span>
                  </label>
                ))}
              </div>
            )}
            <p className="mt-3 text-sm text-[var(--color-text-muted)]">
              Online payments run in sandbox simulation until the store connects its gateway accounts — no real payment is ever processed in simulation mode.
            </p>
          </section>

          {data.checkout.orderNoteEnabled && (
            <section className="border border-[#E5E5E5] rounded p-5">
              <h2 className="font-bold text-lg">Order note (optional)</h2>
              <textarea value={form.orderNote} onChange={(e) => set({ orderNote: e.target.value })} maxLength={1000} rows={3} className="mt-3 w-full border border-[#E5E5E5] rounded px-3 py-2" placeholder="Anything we should know about this order?" />
            </section>
          )}
        </div>

        <aside className="border border-[#E5E5E5] rounded p-5 h-fit lg:sticky lg:top-20">
          <h2 className="font-bold text-lg">Order summary</h2>
          <form onSubmit={applyCoupon} className="mt-4">
            <label htmlFor="discount-code" className="block text-sm font-semibold">Discount code</label>
            <div className="flex gap-2 mt-1">
              <input
                id="discount-code"
                type="text"
                value={coupon}
                onChange={(e) => { setCoupon(e.target.value.toUpperCase()); setCouponError(null); }}
                placeholder="e.g. SAVE10"
                disabled={appliedCode != null || couponChecking}
                className="flex-1 min-w-0 border border-[#E5E5E5] rounded px-3 py-2 text-sm uppercase disabled:bg-[#F5F5F5]"
                aria-describedby={couponError ? "discount-code-error" : couponNote ? "discount-code-note" : undefined}
              />
              {appliedCode ? (
                <button type="button" onClick={removeCoupon} className="btn btn--secondary !py-2">Remove</button>
              ) : (
                <button type="submit" disabled={couponChecking || !coupon.trim()} className="btn !py-2 disabled:opacity-50">
                  {couponChecking ? "Checking…" : "Apply"}
                </button>
              )}
            </div>
            {couponError && (
              <p id="discount-code-error" role="alert" className="mt-1 text-sm text-[#D30005]">{couponError}</p>
            )}
            {appliedCode && !couponError && (
              <p className="mt-1 text-sm text-[#007D48]">Code {appliedCode} applied.</p>
            )}
            {couponNote && !couponError && (
              <p id="discount-code-note" className="mt-1 text-sm text-[var(--color-text-muted)]">{couponNote}</p>
            )}
          </form>
          <ul className="mt-4 space-y-3">
            {detailedLines.map(({ line, product, variant }) => (
              <li key={line.variantId} className="flex justify-between gap-3 text-sm">
                <span>
                  {product.title}
                  <span className="block text-[var(--color-text-muted)]">
                    {[Object.values(variant.optionValues as Record<string, string>).join(" / "), variant.sku].filter(Boolean).join(" · ")} × {line.quantity}
                  </span>
                </span>
                <span className="font-semibold whitespace-nowrap">{formatBDT(variant.pricePaisa * line.quantity)}</span>
              </li>
            ))}
          </ul>
          <dl className="mt-4 space-y-1 border-t border-[#E5E5E5] pt-4 text-sm">
            <div className="flex justify-between"><dt>Subtotal</dt><dd>{formatBDT(totals.subtotalPaisa)}</dd></div>
            {totals.discountPaisa > 0 && (
              <div className="flex justify-between text-[#007D48]">
                <dt>Discount{appliedCode ? ` (${appliedCode})` : ""}</dt>
                <dd>−{formatBDT(totals.discountPaisa)}</dd>
              </div>
            )}
            <div className="flex justify-between"><dt>Delivery ({METHOD_LABELS[form.shippingMethod] ?? form.shippingMethod})</dt><dd>{totals.shippingPaisa === 0 ? "Free" : formatBDT(totals.shippingPaisa)}</dd></div>
            {totals.taxPaisa > 0 && <div className="flex justify-between"><dt>VAT</dt><dd>{formatBDT(totals.taxPaisa)}</dd></div>}
            {totals.codFeePaisa > 0 && <div className="flex justify-between"><dt>Cash on delivery fee</dt><dd>{formatBDT(totals.codFeePaisa)}</dd></div>}
            <div className="flex justify-between border-t border-[#E5E5E5] pt-2 text-base"><dt className="font-bold">Total</dt><dd className="font-bold">{formatBDT(totals.totalPaisa)}</dd></div>
          </dl>
          {belowMinimum && (
            <p role="alert" className="mt-3 text-sm text-[#D30005]">Minimum order value is {formatBDT(minOrder)} — add {formatBDT(minOrder - totals.totalPaisa)} more to check out.</p>
          )}
          <button type="submit" disabled={submitting || !quote || belowMinimum || !paymentAvailable} className="btn w-full mt-5 disabled:opacity-50">
            {submitting ? "Placing your order…" : `Place order — ${formatBDT(totals.totalPaisa)}`}
          </button>
          <p className="mt-3 text-xs text-[var(--color-text-muted)]">
            Stock is reserved when you place the order. Online payments must complete within {data.checkout.reservationMinutes} minutes, or the reservation is released.
          </p>
          <Link href="/bag" className="block text-center text-sm mt-3 underline">Back to your bag</Link>
        </aside>
      </form>
    </div>
  );
}
