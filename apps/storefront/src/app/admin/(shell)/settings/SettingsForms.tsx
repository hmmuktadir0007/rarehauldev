"use client";
/**
 * Editable settings forms (Phase 6, spec §13) — the five sections
 * Phase 6 owns: Payments, Shipping, Taxes, Checkout, Notifications.
 * Every save is validated server-side and audit-logged. Gateway
 * credentials are encrypted on save and never shown in full — the
 * inputs below start empty with the masked value as a placeholder;
 * leaving one blank keeps the stored credential.
 */
import { useState } from "react";
import { formatBDT, toPaisa } from "@ecommerce/core/money";
import type { PaymentSettings, ShippingZoneView, CheckoutSettings, TaxSettings, NotificationSettings } from "@ecommerce/db/settings";
import {
  createShippingRateAction,
  saveCheckoutSettingsAction,
  saveNotificationSettingsAction,
  savePaymentGatewayAction,
  saveShippingRateAction,
  saveTaxSettingsAction,
  setShippingZoneActiveAction,
} from "@/lib/admin-settings";

type SaveFn = (input: unknown) => Promise<{ ok: boolean; errors?: string[]; message?: string }>;

function useSaver(fn: SaveFn) {
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function save(input: unknown) {
    setBusy(true);
    setMessage(null);
    setError(null);
    const result = await fn(input);
    setBusy(false);
    if (result.ok) setMessage(result.message ?? "Saved");
    else setError(result.errors?.join(" ") ?? "Save failed.");
  }
  return { message, error, busy, save };
}

function Feedback({ message, error }: { message: string | null; error: string | null }) {
  if (message) return <p role="status" className="text-sm text-[#007D48]">{message}</p>;
  if (error) return <p role="alert" className="text-sm text-[#D30005]">{error}</p>;
  return null;
}

function bdt(paisa: number | null | undefined): string {
  if (paisa == null) return "";
  return (paisa / 100).toString();
}

function paisaFromBdt(input: string): number | null {
  const trimmed = input.trim();
  if (trimmed === "") return null;
  try {
    return toPaisa(trimmed);
  } catch {
    return NaN;
  }
}

/* ------------------------------------------------------------------ */
/* Payments                                                            */
/* ------------------------------------------------------------------ */

const GATEWAY_FIELDS: Record<string, Array<{ key: string; label: string; type?: string }>> = {
  sslcommerz: [
    { key: "store_id", label: "Store ID" },
    { key: "store_passwd", label: "Store password", type: "password" },
  ],
  bkash: [
    { key: "username", label: "Username" },
    { key: "password", label: "Password", type: "password" },
    { key: "app_key", label: "App key" },
    { key: "app_secret", label: "App secret", type: "password" },
  ],
  nagad: [
    { key: "merchant_id", label: "Merchant ID" },
    { key: "merchant_number", label: "Merchant number" },
    { key: "merchant_private_key", label: "Merchant private key", type: "password" },
    { key: "nagad_public_key", label: "Nagad public key", type: "password" },
  ],
  cod: [],
};

const GATEWAY_LABELS: Record<string, string> = {
  sslcommerz: "SSLCommerz (cards, mobile banking)",
  bkash: "bKash",
  nagad: "Nagad",
  cod: "Cash on Delivery",
};

function GatewayForm({ id, view, canEdit }: { id: string; view: PaymentSettings[string]; canEdit: boolean }) {
  const { message, error, busy, save } = useSaver((input) => savePaymentGatewayAction(id, input));
  const [enabled, setEnabled] = useState(view.enabled);
  const [testMode, setTestMode] = useState(view.testMode);
  const [minBdt, setMinBdt] = useState(bdt(view.minPaisa));
  const [maxBdt, setMaxBdt] = useState(bdt(view.maxPaisa));
  const [codFeeBdt, setCodFeeBdt] = useState(bdt(view.codFeePaisa ?? 0));
  const [creds, setCreds] = useState<Record<string, string>>({});

  return (
    <div className="border border-[#E5E5E5] rounded p-4">
      <div className="flex flex-wrap justify-between gap-2">
        <h3 className="font-bold">{GATEWAY_LABELS[id] ?? id}</h3>
        <span className="text-sm text-[var(--color-text-muted)]">
          {view.hasCredentials ? "Credentials stored" : "No credentials stored — simulation mode"}
        </span>
      </div>
      <div className="grid sm:grid-cols-2 gap-3 mt-3 text-sm">
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={enabled} disabled={!canEdit} onChange={(e) => setEnabled(e.target.checked)} />
          Enabled
        </label>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={testMode} disabled={!canEdit} onChange={(e) => setTestMode(e.target.checked)} />
          Test / sandbox mode
        </label>
        <label className="block">
          Minimum order (৳)
          <input type="text" inputMode="decimal" value={minBdt} disabled={!canEdit} onChange={(e) => setMinBdt(e.target.value)} className="mt-1 w-full border border-[#E5E5E5] rounded px-2 py-1.5" />
        </label>
        <label className="block">
          Maximum order (৳, blank = no limit)
          <input type="text" inputMode="decimal" value={maxBdt} disabled={!canEdit} onChange={(e) => setMaxBdt(e.target.value)} className="mt-1 w-full border border-[#E5E5E5] rounded px-2 py-1.5" />
        </label>
        {id === "cod" && (
          <label className="block">
            COD fee (৳)
            <input type="text" inputMode="decimal" value={codFeeBdt} disabled={!canEdit} onChange={(e) => setCodFeeBdt(e.target.value)} className="mt-1 w-full border border-[#E5E5E5] rounded px-2 py-1.5" />
          </label>
        )}
        {(GATEWAY_FIELDS[id] ?? []).map((f) => (
          <label key={f.key} className="block">
            {f.label}
            <input
              type={f.type ?? "text"}
              value={creds[f.key] ?? ""}
              disabled={!canEdit}
              placeholder={view.maskedCredentials?.[f.key] ?? "Not set — blank keeps the stored value"}
              autoComplete="off"
              onChange={(e) => setCreds((c) => ({ ...c, [f.key]: e.target.value }))}
              className="mt-1 w-full border border-[#E5E5E5] rounded px-2 py-1.5"
            />
          </label>
        ))}
      </div>
      {canEdit && (
        <button
          type="button"
          className="btn btn--secondary mt-3"
          disabled={busy}
          onClick={() => {
            const min = paisaFromBdt(minBdt);
            const max = maxBdt.trim() === "" ? null : paisaFromBdt(maxBdt);
            const codFee = id === "cod" ? paisaFromBdt(codFeeBdt) : undefined;
            if (min === null || Number.isNaN(min) || (max !== null && Number.isNaN(max)) || (codFee !== undefined && (codFee === null || Number.isNaN(codFee)))) {
              return;
            }
            const credentials = Object.fromEntries(Object.entries(creds).filter(([, v]) => v !== ""));
            void save({
              enabled,
              testMode,
              minPaisa: min ?? 0,
              maxPaisa: max,
              ...(codFee !== undefined ? { codFeePaisa: codFee ?? 0 } : {}),
              ...(Object.keys(credentials).length > 0 ? { credentials } : {}),
            });
          }}
        >
          {busy ? "Saving…" : "Save gateway"}
        </button>
      )}
      <Feedback message={message} error={error} />
      {id !== "cod" && !view.hasCredentials && (
        <p className="text-xs text-[var(--color-text-muted)] mt-2">
          No credentials yet: this gateway runs in labelled sandbox simulation. Live sandbox verification needs the gateway credentials above — the Nagad request-signing field order is confirmed against the live sandbox once credentials exist.
        </p>
      )}
    </div>
  );
}

export function PaymentsSection({ payment, canEditPayments }: { payment: PaymentSettings; canEditPayments: boolean }) {
  return (
    <div className="space-y-4">
      {Object.entries(payment).map(([id, view]) => (
        <GatewayForm key={id} id={id} view={view} canEdit={canEditPayments} />
      ))}
      {!canEditPayments && (
        <p className="text-sm text-[var(--color-text-muted)]">Payment settings are Owner-only (the settings.payments permission). Your role can view them here.</p>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Shipping                                                            */
/* ------------------------------------------------------------------ */

function RateForm({ zoneId, rate, canEdit }: { zoneId: string; rate: ShippingZoneView["rates"][number]; canEdit: boolean }) {
  const { message, error, busy, save } = useSaver((input) => saveShippingRateAction(rate.id, input));
  const [kind, setKind] = useState(rate.kind);
  const [flat, setFlat] = useState(bdt(rate.flatPaisa));
  const [perKg, setPerKg] = useState(bdt(rate.perKgPaisa));
  const [freeAbove, setFreeAbove] = useState(bdt(rate.freeAbovePaisa));
  const [daysMin, setDaysMin] = useState(String(rate.estimatedDaysMin));
  const [daysMax, setDaysMax] = useState(String(rate.estimatedDaysMax));
  const [active, setActive] = useState(rate.isActive);
  return (
    <div className="border border-[#E5E5E5] rounded p-3 text-sm">
      <div className="flex justify-between gap-2">
        <span className="font-bold">{rate.method}</span>
        <span className="text-[var(--color-text-muted)]">{rate.isActive ? "Active" : "Inactive"}</span>
      </div>
      <div className="grid sm:grid-cols-3 gap-2 mt-2">
        <label className="block">
          Kind
          <select value={kind} disabled={!canEdit} onChange={(e) => setKind(e.target.value)} className="mt-1 w-full border border-[#E5E5E5] rounded px-2 py-1 bg-white">
            <option value="flat">Flat rate</option>
            <option value="weight">Weight-based (per kg)</option>
            <option value="price">Price-based</option>
            <option value="free_above">Free above threshold</option>
          </select>
        </label>
        <label className="block">
          Flat / fallback (৳)
          <input type="text" inputMode="decimal" value={flat} disabled={!canEdit} onChange={(e) => setFlat(e.target.value)} className="mt-1 w-full border border-[#E5E5E5] rounded px-2 py-1" />
        </label>
        <label className="block">
          Per kg (৳)
          <input type="text" inputMode="decimal" value={perKg} disabled={!canEdit} onChange={(e) => setPerKg(e.target.value)} className="mt-1 w-full border border-[#E5E5E5] rounded px-2 py-1" />
        </label>
        <label className="block">
          Free above subtotal (৳)
          <input type="text" inputMode="decimal" value={freeAbove} disabled={!canEdit} onChange={(e) => setFreeAbove(e.target.value)} className="mt-1 w-full border border-[#E5E5E5] rounded px-2 py-1" />
        </label>
        <label className="block">
          Est. days (min)
          <input type="number" min={0} max={60} value={daysMin} disabled={!canEdit} onChange={(e) => setDaysMin(e.target.value)} className="mt-1 w-full border border-[#E5E5E5] rounded px-2 py-1" />
        </label>
        <label className="block">
          Est. days (max)
          <input type="number" min={0} max={60} value={daysMax} disabled={!canEdit} onChange={(e) => setDaysMax(e.target.value)} className="mt-1 w-full border border-[#E5E5E5] rounded px-2 py-1" />
        </label>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={active} disabled={!canEdit} onChange={(e) => setActive(e.target.checked)} />
          Active
        </label>
      </div>
      {canEdit && (
        <button
          type="button"
          className="btn btn--secondary mt-2"
          disabled={busy}
          onClick={() => {
            const flatP = flat.trim() === "" ? null : paisaFromBdt(flat);
            const perKgP = perKg.trim() === "" ? null : paisaFromBdt(perKg);
            const freeP = freeAbove.trim() === "" ? null : paisaFromBdt(freeAbove);
            if (flatP !== null && Number.isNaN(flatP)) return;
            if (perKgP !== null && Number.isNaN(perKgP)) return;
            if (freeP !== null && Number.isNaN(freeP)) return;
            void save({
              kind,
              flatPaisa: flatP,
              perKgPaisa: perKgP,
              freeAbovePaisa: freeP,
              estimatedDaysMin: Number(daysMin),
              estimatedDaysMax: Number(daysMax),
              isActive: active,
            });
          }}
        >
          {busy ? "Saving…" : "Save rate"}
        </button>
      )}
      <Feedback message={message} error={error} />
      <span className="hidden">{zoneId}</span>
    </div>
  );
}

export function ShippingSection({ zones, canEdit }: { zones: ShippingZoneView[]; canEdit: boolean }) {
  const { message, error, busy, save } = useSaver((input) => createShippingRateAction(input));
  const [zoneId, setZoneId] = useState(zones[0]?.id ?? "");
  const [method, setMethod] = useState("standard");
  const [kind, setKind] = useState("flat");
  const [flat, setFlat] = useState("70");
  const [daysMin, setDaysMin] = useState("2");
  const [daysMax, setDaysMax] = useState("3");
  const zoneActive = useSaver((input) => setShippingZoneActiveAction((input as { zoneId: string }).zoneId, (input as { isActive: boolean }).isActive));

  return (
    <div className="space-y-4">
      {zones.map((zone) => (
        <div key={zone.id} className="border border-[#E5E5E5] rounded p-4">
          <div className="flex flex-wrap justify-between gap-2">
            <h3 className="font-bold">{zone.name}</h3>
            <span className="text-sm text-[var(--color-text-muted)]">
              {zone.districts.length} districts · {zone.isActive ? "Active" : "Inactive"}
              {canEdit && (
                <button type="button" className="underline ml-3" disabled={zoneActive.busy} onClick={() => void zoneActive.save({ zoneId: zone.id, isActive: !zone.isActive })}>
                  {zone.isActive ? "Deactivate" : "Activate"}
                </button>
              )}
            </span>
          </div>
          <div className="space-y-3 mt-3">
            {zone.rates.map((rate) => (
              <RateForm key={rate.id} zoneId={zone.id} rate={rate} canEdit={canEdit} />
            ))}
          </div>
        </div>
      ))}
      {canEdit && zones.length > 0 && (
        <div className="border border-[#E5E5E5] rounded p-4 text-sm">
          <h3 className="font-bold">Add a rate</h3>
          <div className="grid sm:grid-cols-3 gap-2 mt-2">
            <label className="block">
              Zone
              <select value={zoneId} onChange={(e) => setZoneId(e.target.value)} className="mt-1 w-full border border-[#E5E5E5] rounded px-2 py-1 bg-white">
                {zones.map((z) => (
                  <option key={z.id} value={z.id}>{z.name}</option>
                ))}
              </select>
            </label>
            <label className="block">
              Method
              <select value={method} onChange={(e) => setMethod(e.target.value)} className="mt-1 w-full border border-[#E5E5E5] rounded px-2 py-1 bg-white">
                <option value="standard">Standard</option>
                <option value="express">Express</option>
                <option value="pickup">Store pickup</option>
              </select>
            </label>
            <label className="block">
              Kind
              <select value={kind} onChange={(e) => setKind(e.target.value)} className="mt-1 w-full border border-[#E5E5E5] rounded px-2 py-1 bg-white">
                <option value="flat">Flat rate</option>
                <option value="weight">Weight-based</option>
                <option value="price">Price-based</option>
                <option value="free_above">Free above threshold</option>
              </select>
            </label>
            <label className="block">
              Flat amount (৳)
              <input type="text" inputMode="decimal" value={flat} onChange={(e) => setFlat(e.target.value)} className="mt-1 w-full border border-[#E5E5E5] rounded px-2 py-1" />
            </label>
            <label className="block">
              Est. days (min)
              <input type="number" min={0} max={60} value={daysMin} onChange={(e) => setDaysMin(e.target.value)} className="mt-1 w-full border border-[#E5E5E5] rounded px-2 py-1" />
            </label>
            <label className="block">
              Est. days (max)
              <input type="number" min={0} max={60} value={daysMax} onChange={(e) => setDaysMax(e.target.value)} className="mt-1 w-full border border-[#E5E5E5] rounded px-2 py-1" />
            </label>
          </div>
          <button
            type="button"
            className="btn btn--secondary mt-3"
            disabled={busy}
            onClick={() => {
              const flatP = paisaFromBdt(flat);
              if (flatP === null || Number.isNaN(flatP)) return;
              void save({ zoneId, method, kind, flatPaisa: flatP, estimatedDaysMin: Number(daysMin), estimatedDaysMax: Number(daysMax) });
            }}
          >
            {busy ? "Adding…" : "Add rate"}
          </button>
          <Feedback message={message} error={error} />
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Taxes                                                               */
/* ------------------------------------------------------------------ */

export function TaxSection({ tax, canEdit }: { tax: TaxSettings; canEdit: boolean }) {
  const { message, error, busy, save } = useSaver((input) => saveTaxSettingsAction(input));
  const [vatPct, setVatPct] = useState((tax.vatRateBps / 100).toString());
  const [includes, setIncludes] = useState(tax.priceIncludesTax);
  return (
    <div className="text-sm">
      <div className="grid sm:grid-cols-2 gap-3">
        <label className="block">
          VAT rate (%)
          <input type="text" inputMode="decimal" value={vatPct} disabled={!canEdit} onChange={(e) => setVatPct(e.target.value)} className="mt-1 w-full border border-[#E5E5E5] rounded px-2 py-1.5" />
        </label>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={includes} disabled={!canEdit} onChange={(e) => setIncludes(e.target.checked)} />
          Prices include tax (VAT is extracted on the invoice, not added)
        </label>
      </div>
      {canEdit && (
        <button
          type="button"
          className="btn btn--secondary mt-3"
          disabled={busy}
          onClick={() => {
            const pct = Number(vatPct);
            if (!Number.isFinite(pct) || pct < 0 || pct > 100) return;
            void save({ vatRateBps: Math.round(pct * 100), priceIncludesTax: includes });
          }}
        >
          {busy ? "Saving…" : "Save tax settings"}
        </button>
      )}
      <Feedback message={message} error={error} />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Checkout                                                            */
/* ------------------------------------------------------------------ */

export function CheckoutSection({ checkout, canEdit }: { checkout: CheckoutSettings; canEdit: boolean }) {
  const { message, error, busy, save } = useSaver((input) => saveCheckoutSettingsAction(input));
  const [guest, setGuest] = useState(checkout.guestCheckout);
  const [phoneRequired, setPhoneRequired] = useState(checkout.phoneRequired);
  const [noteEnabled, setNoteEnabled] = useState(checkout.orderNoteEnabled);
  const [minBdt, setMinBdt] = useState(bdt(checkout.minOrderPaisa));
  const [maxQty, setMaxQty] = useState(String(checkout.maxQtyPerItem));
  const [reservation, setReservation] = useState(String(checkout.reservationMinutes));
  const [restock, setRestock] = useState(checkout.restockOnRefund);
  return (
    <div className="text-sm">
      <div className="grid sm:grid-cols-2 gap-3">
        <label className="flex items-center gap-2"><input type="checkbox" checked={guest} disabled={!canEdit} onChange={(e) => setGuest(e.target.checked)} /> Guest checkout allowed</label>
        <label className="flex items-center gap-2"><input type="checkbox" checked={phoneRequired} disabled={!canEdit} onChange={(e) => setPhoneRequired(e.target.checked)} /> Phone required</label>
        <label className="flex items-center gap-2"><input type="checkbox" checked={noteEnabled} disabled={!canEdit} onChange={(e) => setNoteEnabled(e.target.checked)} /> Order note enabled</label>
        <label className="flex items-center gap-2"><input type="checkbox" checked={restock} disabled={!canEdit} onChange={(e) => setRestock(e.target.checked)} /> Restock items on refund (default)</label>
        <label className="block">
          Minimum order value (৳)
          <input type="text" inputMode="decimal" value={minBdt} disabled={!canEdit} onChange={(e) => setMinBdt(e.target.value)} className="mt-1 w-full border border-[#E5E5E5] rounded px-2 py-1.5" />
        </label>
        <label className="block">
          Maximum quantity per item
          <input type="number" min={1} max={100} value={maxQty} disabled={!canEdit} onChange={(e) => setMaxQty(e.target.value)} className="mt-1 w-full border border-[#E5E5E5] rounded px-2 py-1.5" />
        </label>
        <label className="block">
          Reservation expiry (minutes, online payment)
          <input type="number" min={1} max={120} value={reservation} disabled={!canEdit} onChange={(e) => setReservation(e.target.value)} className="mt-1 w-full border border-[#E5E5E5] rounded px-2 py-1.5" />
        </label>
      </div>
      {canEdit && (
        <button
          type="button"
          className="btn btn--secondary mt-3"
          disabled={busy}
          onClick={() => {
            const min = paisaFromBdt(minBdt);
            if (min === null || Number.isNaN(min)) return;
            void save({
              guestCheckout: guest,
              phoneRequired,
              orderNoteEnabled: noteEnabled,
              minOrderPaisa: min,
              maxQtyPerItem: Number(maxQty),
              reservationMinutes: Number(reservation),
              restockOnRefund: restock,
            });
          }}
        >
          {busy ? "Saving…" : "Save checkout settings"}
        </button>
      )}
      <Feedback message={message} error={error} />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Notifications                                                       */
/* ------------------------------------------------------------------ */

export function NotificationSettingsSection({ settings, canEdit }: { settings: NotificationSettings; canEdit: boolean }) {
  const { message, error, busy, save } = useSaver((input) => saveNotificationSettingsAction(input));
  const [senderName, setSenderName] = useState(settings.senderName);
  const [senderEmail, setSenderEmail] = useState(settings.senderEmail);
  const [recipients, setRecipients] = useState(settings.adminAlertRecipients.join(", "));
  return (
    <div className="text-sm">
      <div className="grid sm:grid-cols-2 gap-3">
        <label className="block">
          Sender name
          <input type="text" value={senderName} disabled={!canEdit} onChange={(e) => setSenderName(e.target.value)} className="mt-1 w-full border border-[#E5E5E5] rounded px-2 py-1.5" />
        </label>
        <label className="block">
          Sender email
          <input type="email" value={senderEmail} disabled={!canEdit} onChange={(e) => setSenderEmail(e.target.value)} className="mt-1 w-full border border-[#E5E5E5] rounded px-2 py-1.5" />
        </label>
        <label className="block sm:col-span-2">
          Admin alert recipients (new order, low stock, import finished/failed) — comma-separated emails
          <input type="text" value={recipients} disabled={!canEdit} onChange={(e) => setRecipients(e.target.value)} className="mt-1 w-full border border-[#E5E5E5] rounded px-2 py-1.5" />
        </label>
      </div>
      {canEdit && (
        <button
          type="button"
          className="btn btn--secondary mt-3"
          disabled={busy}
          onClick={() =>
            void save({
              senderName,
              senderEmail,
              adminAlertRecipients: recipients.split(",").map((s) => s.trim()).filter(Boolean),
            })
          }
        >
          {busy ? "Saving…" : "Save notification settings"}
        </button>
      )}
      <Feedback message={message} error={error} />
      <p className="text-xs text-[var(--color-text-muted)] mt-3">
        Email/SMS sending is not connected yet — every notification is rendered and recorded as not sent, with the reason shown. A test send reports the same: nothing is faked as delivered.
      </p>
    </div>
  );
}

/** Test-render one notification template (reuses the Phase 3A endpoint). */
export function TemplateTestRender({ templateKey }: { templateKey: string }) {
  const [rendered, setRendered] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function render() {
    setBusy(true);
    setError(null);
    setRendered(null);
    const res = await fetch(`/api/admin/themes/notifications/${encodeURIComponent(templateKey)}/test-render`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        scope: {
          order: { name: "ORD-10001", total_price: 125000, url: "/account/orders/ORD-10001", tracking_number: "TRK-1", tracking_carrier: "Pathao", refund_amount: 0 },
          customer: { first_name: "Test", email: "test@example.com", phone: "+8801712345678" },
        },
      }),
    });
    const json = (await res.json().catch(() => ({}))) as { body?: string; subject?: string | null; error?: string };
    setBusy(false);
    if (!res.ok) setError(json.error ?? "Render failed.");
    else setRendered(`${json.subject ? `Subject: ${json.subject}\n\n` : ""}${json.body ?? ""}`);
  }
  return (
    <div className="mt-2">
      <button type="button" className="btn btn--secondary" disabled={busy} onClick={() => void render()}>
        {busy ? "Rendering…" : "Preview with sample order"}
      </button>
      {error && <p role="alert" className="text-sm text-[#D30005] mt-2">{error}</p>}
      {rendered && <pre className="mt-2 text-xs bg-[#F5F5F5] border border-[#E5E5E5] rounded p-3 whitespace-pre-wrap">{rendered}</pre>}
      <p className="text-xs text-[var(--color-text-muted)] mt-2">Test send: sending is not connected — a test send would be recorded as not sent, so only the rendered preview is offered here.</p>
    </div>
  );
}

export { formatBDT };
