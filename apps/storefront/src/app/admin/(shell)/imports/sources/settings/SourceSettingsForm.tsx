"use client";
/**
 * Import sources settings (spec §8.4/§13): credentials per adapter
 * (Amazon SP-API, 1688 — masked when configured, never shown in full),
 * and import pricing settings (markup %, fixed fee, rounding rule,
 * exchange rates with currency/rate/date, crawler contact, default
 * adapter). Credentials are Owner-only (settings.payments, the same
 * rule as payment gateway credentials); pricing settings need
 * settings.edit. Exchange rates are manual only — there is no
 * rate-provider integration.
 */
import { useState } from "react";
import { ADAPTERS, formatBdt } from "@/lib/source-import-ui";

interface RateRow {
  currency: string;
  rate: string;
  date: string;
}

interface CredentialStatus {
  adapterId: string;
  configured: boolean;
  masked?: string;
}

const CREDENTIAL_ADAPTERS = [
  { id: "amazon-spapi", label: "Amazon SP-API", hint: 'JSON with your SP-API credentials, e.g. {"refreshToken": "…", "clientId": "…", "clientSecret": "…", "awsAccessKeyId": "…", "awsSecretAccessKey": "…", "region": "us-east-1", "marketplaceId": "…"}' },
  { id: "1688-open", label: "1688 open platform", hint: 'JSON with your 1688 credentials, e.g. {"appKey": "…", "appSecret": "…"}' },
] as const;

function toBdtInput(paisa: number): string {
  return (paisa / 100).toFixed(2);
}

export default function SourceSettingsForm({
  initialSettings,
  initialCredentials,
  canEditPricing,
  canEditCredentials,
}: {
  initialSettings: {
    markupPct: number;
    fixedFeePaisa: number;
    rounding: string;
    exchangeRates: Record<string, { rate: number; date: string }>;
    crawlerContact: string;
    defaultAdapter: string;
  };
  initialCredentials: CredentialStatus[];
  canEditPricing: boolean;
  canEditCredentials: boolean;
}) {
  const [markupPct, setMarkupPct] = useState(String(initialSettings.markupPct));
  const [fixedFeeBdt, setFixedFeeBdt] = useState(toBdtInput(initialSettings.fixedFeePaisa));
  const [rounding, setRounding] = useState(initialSettings.rounding);
  const [defaultAdapter, setDefaultAdapter] = useState(initialSettings.defaultAdapter);
  const [crawlerContact, setCrawlerContact] = useState(initialSettings.crawlerContact);
  const [rates, setRates] = useState<RateRow[]>(
    Object.entries(initialSettings.exchangeRates).map(([currency, r]) => ({
      currency,
      rate: String(r.rate),
      date: r.date,
    })),
  );
  const [newCurrency, setNewCurrency] = useState("");
  const [newRate, setNewRate] = useState("");
  const [newDate, setNewDate] = useState(new Date().toISOString().slice(0, 10));
  const [credentials, setCredentials] = useState<CredentialStatus[]>(initialCredentials);
  const [credJson, setCredJson] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  async function savePricing() {
    setError(null);
    setNotice(null);
    const markup = Number(markupPct);
    if (!Number.isFinite(markup) || markup < 0 || markup > 1000) {
      setError("Markup % must be a number from 0 to 1000.");
      return;
    }
    const fee = Number(fixedFeeBdt);
    if (!Number.isFinite(fee) || fee < 0) {
      setError("Fixed fee must be a BDT amount of 0 or more.");
      return;
    }
    const exchangeRates: Record<string, { rate: number; date: string }> = {};
    for (const row of rates) {
      const rate = Number(row.rate);
      if (!row.currency.trim() || !Number.isFinite(rate) || rate <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(row.date)) {
        setError(`Exchange rate row "${row.currency || "(blank)"}" needs a currency, a rate above 0 and a YYYY-MM-DD date.`);
        return;
      }
      exchangeRates[row.currency.trim().toUpperCase()] = { rate, date: row.date };
    }
    setBusy("pricing");
    const res = await fetch("/api/admin/sources/settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        markupPct: markup,
        fixedFeePaisa: Math.round(fee * 100),
        rounding,
        exchangeRates,
        crawlerContact: crawlerContact.trim(),
        defaultAdapter,
      }),
    });
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    setBusy(null);
    if (!res.ok) setError(String(json.error ?? "Could not save the import settings."));
    else setNotice("Import settings saved.");
  }

  function addRate() {
    if (!newCurrency.trim() || !newRate.trim()) {
      setError("Enter a currency code and a rate to add a row.");
      return;
    }
    setError(null);
    setRates((prev) => [
      ...prev.filter((r) => r.currency.toUpperCase() !== newCurrency.trim().toUpperCase()),
      { currency: newCurrency.trim().toUpperCase(), rate: newRate.trim(), date: newDate },
    ]);
    setNewCurrency("");
    setNewRate("");
  }

  async function saveCredential(adapterId: string) {
    const plainJson = (credJson[adapterId] ?? "").trim();
    if (!plainJson) {
      setError("Paste the credentials as JSON first.");
      return;
    }
    setError(null);
    setNotice(null);
    setBusy(`cred-${adapterId}`);
    const res = await fetch(`/api/admin/sources/credentials/${adapterId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ plainJson }),
    });
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    setBusy(null);
    if (!res.ok) {
      setError(String(json.error ?? "Could not save the credentials."));
      return;
    }
    setCredentials((prev) =>
      prev.map((c) => (c.adapterId === adapterId ? { ...c, configured: true, masked: String(json.masked ?? "****") } : c)),
    );
    setCredJson((prev) => ({ ...prev, [adapterId]: "" }));
    setNotice("Credentials saved (encrypted). They are never shown in full again.");
  }

  async function deleteCredential(adapterId: string) {
    if (!window.confirm("Delete the stored credentials for this adapter? Imports from it will stop working until new credentials are added.")) return;
    setBusy(`del-${adapterId}`);
    const res = await fetch(`/api/admin/sources/credentials/${adapterId}`, { method: "DELETE" });
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    setBusy(null);
    if (!res.ok) setError(String(json.error ?? "Could not delete the credentials."));
    else {
      setCredentials((prev) => prev.map((c) => (c.adapterId === adapterId ? { ...c, configured: false, masked: undefined } : c)));
      setNotice("Credentials deleted.");
    }
  }

  return (
    <div className="space-y-6">
      {error && (
        <div role="alert" className="bg-[#D30005]/5 border border-[#D30005] rounded p-3 text-sm">{error}</div>
      )}
      {notice && (
        <div role="status" className="bg-[#007D48]/5 border border-[#007D48] rounded p-3 text-sm">{notice}</div>
      )}

      <div className="bg-white border border-[#E5E5E5] rounded-lg p-5">
        <h2 className="font-bold">Import pricing</h2>
        <p className="text-sm text-[var(--color-text-muted)] mt-1">
          Final price = converted price × (1 + markup%) + fixed fee, then rounded. The rounding rule
          “nearest ৳10, ending in 9” means the smallest BDT amount at or above the input whose whole-BDT part
          ends in 9 — ৳1,250 becomes ৳1,259. Shipping and customs are never included automatically.
        </p>
        <div className="grid md:grid-cols-2 gap-4 mt-4">
          <label className="block text-sm">
            <span className="font-semibold block mb-1">Markup %</span>
            <input value={markupPct} onChange={(e) => setMarkupPct(e.target.value)} disabled={!canEditPricing} inputMode="decimal" className="w-full border border-[#E5E5E5] rounded px-3 py-2" />
          </label>
          <label className="block text-sm">
            <span className="font-semibold block mb-1">Fixed fee (BDT per variant)</span>
            <input value={fixedFeeBdt} onChange={(e) => setFixedFeeBdt(e.target.value)} disabled={!canEditPricing} inputMode="decimal" className="w-full border border-[#E5E5E5] rounded px-3 py-2" />
            <span className="text-[var(--color-text-muted)] text-xs">Currently {formatBdt(initialSettings.fixedFeePaisa)} per variant.</span>
          </label>
          <label className="block text-sm">
            <span className="font-semibold block mb-1">Rounding rule</span>
            <select value={rounding} onChange={(e) => setRounding(e.target.value)} disabled={!canEditPricing} className="w-full border border-[#E5E5E5] rounded px-3 py-2 bg-white">
              <option value="nearest10-end9">Nearest ৳10, ending in 9 (default)</option>
              <option value="nearest10-end0">Nearest ৳10, ending in 0</option>
              <option value="none">No rounding</option>
            </select>
          </label>
          <label className="block text-sm">
            <span className="font-semibold block mb-1">Default adapter</span>
            <select value={defaultAdapter} onChange={(e) => setDefaultAdapter(e.target.value)} disabled={!canEditPricing} className="w-full border border-[#E5E5E5] rounded px-3 py-2 bg-white">
              {ADAPTERS.map((a) => (
                <option key={a.id} value={a.id}>{a.label}</option>
              ))}
            </select>
          </label>
          <label className="block text-sm md:col-span-2">
            <span className="font-semibold block mb-1">Crawler contact email</span>
            <input value={crawlerContact} onChange={(e) => setCrawlerContact(e.target.value)} disabled={!canEditPricing} type="email" placeholder="store contact email" className="w-full border border-[#E5E5E5] rounded px-3 py-2" />
            <span className="text-[var(--color-text-muted)] text-xs">Shown in the crawler user-agent (RarehaulBot/1.0 +contact). Falls back to the store contact email when blank.</span>
          </label>
        </div>
        {canEditPricing && (
          <button type="button" className="btn mt-4 !py-2" disabled={busy === "pricing"} onClick={savePricing}>
            {busy === "pricing" ? "Saving…" : "Save import pricing"}
          </button>
        )}
        {!canEditPricing && <p className="text-sm text-[var(--color-text-muted)] mt-4">You can view these settings but not change them — pricing is edited by the store Owner or Admin.</p>}
      </div>

      <div className="bg-white border border-[#E5E5E5] rounded-lg p-5">
        <h2 className="font-bold">Exchange rates (manual)</h2>
        <p className="text-sm text-[var(--color-text-muted)] mt-1">
          Rates are set by hand — there is no rate-provider integration. Each rate is the number of BDT per
          1 unit of the currency, with the date it was set. An import in a currency with no rate stops in
          the review queue with “Exchange rate not set for …” until a rate is added.
        </p>
        {rates.length === 0 ? (
          <p className="text-sm text-[var(--color-text-muted)] mt-3">No exchange rates set yet.</p>
        ) : (
          <table className="w-full text-sm mt-3">
            <thead>
              <tr className="border-b border-[#E5E5E5] text-left text-[var(--color-text-muted)]">
                <th className="p-2">Currency</th>
                <th className="p-2">Rate (BDT per 1)</th>
                <th className="p-2">Date</th>
                {canEditPricing && <th className="p-2">Actions</th>}
              </tr>
            </thead>
            <tbody>
              {rates.map((row) => (
                <tr key={row.currency} className="border-b border-[#E5E5E5] last:border-0">
                  <td className="p-2 font-semibold">{row.currency}</td>
                  <td className="p-2">
                    <input
                      aria-label={`Rate for ${row.currency}`}
                      value={row.rate}
                      disabled={!canEditPricing}
                      onChange={(e) => setRates((prev) => prev.map((r) => (r.currency === row.currency ? { ...r, rate: e.target.value } : r)))}
                      className="w-32 border border-[#E5E5E5] rounded px-2 py-1"
                    />
                  </td>
                  <td className="p-2">
                    <input
                      aria-label={`Rate date for ${row.currency}`}
                      type="date"
                      value={row.date}
                      disabled={!canEditPricing}
                      onChange={(e) => setRates((prev) => prev.map((r) => (r.currency === row.currency ? { ...r, date: e.target.value } : r)))}
                      className="border border-[#E5E5E5] rounded px-2 py-1"
                    />
                  </td>
                  {canEditPricing && (
                    <td className="p-2">
                      <button type="button" className="underline text-[#D30005]" onClick={() => setRates((prev) => prev.filter((r) => r.currency !== row.currency))}>
                        Remove
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {canEditPricing && (
          <div className="flex gap-2 mt-4 flex-wrap items-end">
            <label className="text-sm">
              <span className="block font-semibold mb-1">Currency</span>
              <input value={newCurrency} onChange={(e) => setNewCurrency(e.target.value.toUpperCase())} placeholder="USD" maxLength={3} className="w-24 border border-[#E5E5E5] rounded px-3 py-2" />
            </label>
            <label className="text-sm">
              <span className="block font-semibold mb-1">Rate</span>
              <input value={newRate} onChange={(e) => setNewRate(e.target.value)} placeholder="120" inputMode="decimal" className="w-32 border border-[#E5E5E5] rounded px-3 py-2" />
            </label>
            <label className="text-sm">
              <span className="block font-semibold mb-1">Date</span>
              <input type="date" value={newDate} onChange={(e) => setNewDate(e.target.value)} className="border border-[#E5E5E5] rounded px-3 py-2" />
            </label>
            <button type="button" className="btn btn--secondary !py-2" onClick={addRate}>Add rate</button>
            <span className="text-sm text-[var(--color-text-muted)]">Remember to save the import pricing above after adding or changing rates.</span>
          </div>
        )}
      </div>

      <div className="bg-white border border-[#E5E5E5] rounded-lg p-5">
        <h2 className="font-bold">Source API credentials</h2>
        <p className="text-sm text-[var(--color-text-muted)] mt-1">
          Credentials are encrypted at rest (AES-256-GCM) and never shown in full after saving. Only the store
          Owner can change them.
        </p>
        <div className="space-y-6 mt-4">
          {CREDENTIAL_ADAPTERS.map((a) => {
            const status = credentials.find((c) => c.adapterId === a.id);
            return (
              <div key={a.id} className="border border-[#E5E5E5] rounded p-4">
                <p className="font-semibold">{a.label}</p>
                <p className="text-sm mt-1">
                  {status?.configured ? (
                    <>Configured — stored value masked as <code>{status.masked ?? "****"}</code>.</>
                  ) : (
                    "Not configured — this adapter cannot fetch anything yet."
                  )}
                </p>
                {canEditCredentials ? (
                  <>
                    <label className="block text-sm mt-3">
                      <span className="font-semibold block mb-1">Credentials (JSON — replaces what is stored)</span>
                      <textarea
                        value={credJson[a.id] ?? ""}
                        onChange={(e) => setCredJson((prev) => ({ ...prev, [a.id]: e.target.value }))}
                        rows={3}
                        placeholder={a.hint}
                        className="w-full border border-[#E5E5E5] rounded p-3 font-mono text-sm"
                      />
                    </label>
                    <div className="flex gap-2 mt-3 flex-wrap">
                      <button type="button" className="btn !py-2" disabled={busy === `cred-${a.id}`} onClick={() => saveCredential(a.id)}>
                        {busy === `cred-${a.id}` ? "Saving…" : "Save credentials"}
                      </button>
                      {status?.configured && (
                        <button type="button" className="btn btn--secondary !py-2" disabled={busy === `del-${a.id}`} onClick={() => deleteCredential(a.id)}>
                          Delete credentials
                        </button>
                      )}
                    </div>
                  </>
                ) : (
                  <p className="text-sm text-[var(--color-text-muted)] mt-2">Only the store Owner can change credentials.</p>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
