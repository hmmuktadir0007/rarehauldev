"use client";
/**
 * Return-request form on the customer order detail page (spec §10).
 * Only offered for delivered orders. The customer picks lines +
 * quantities and a reason; the request is recorded and its status
 * shows on the same page.
 */
import { useState } from "react";
import { requestCustomerReturnAction } from "@/lib/customer-returns";

export default function ReturnRequestForm({
  orderId,
  lines,
}: {
  orderId: string;
  lines: Array<{ id: string; productTitle: string; sku: string; size: string | null; colour: string | null; quantity: number }>;
}) {
  const [selected, setSelected] = useState<Record<string, number>>({});
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const toggle = (lineId: string, checked: boolean) => {
    setSelected((s) => {
      const next = { ...s };
      if (checked) next[lineId] = 1;
      else delete next[lineId];
      return next;
    });
  };

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const picked = Object.entries(selected).map(([orderLineId, quantity]) => ({ orderLineId, quantity }));
    if (picked.length === 0) {
      setError("Select at least one item to return.");
      return;
    }
    if (!reason.trim()) {
      setError("Please tell us why you are returning these items.");
      return;
    }
    setBusy(true);
    const result = await requestCustomerReturnAction(orderId, { lines: picked, reason });
    setBusy(false);
    if (!result.ok) {
      setError(result.errors?.join(" ") ?? "Could not request the return. Please try again.");
      return;
    }
    setDone(result.message ?? "Return requested.");
    setSelected({});
    setReason("");
  }

  if (done) {
    return <p className="mt-4 border border-[#007D48] bg-[#EAF7F0] p-4 text-sm">{done}</p>;
  }

  return (
    <form onSubmit={submit} className="mt-4 border border-[#E5E5E5] rounded p-4 max-w-3xl">
      <h3 className="font-bold">Request a return</h3>
      <p className="text-sm text-[var(--color-text-muted)] mt-1">
        Returned items are restocked on receipt and refunded to your original payment method (or recorded as store credit where you choose it with staff).
      </p>
      <ul className="mt-3 space-y-2">
        {lines.map((line) => (
          <li key={line.id} className="flex items-center gap-3 text-sm">
            <input
              type="checkbox"
              id={`return-${line.id}`}
              checked={selected[line.id] !== undefined}
              onChange={(e) => toggle(line.id, e.target.checked)}
            />
            <label htmlFor={`return-${line.id}`} className="flex-1">
              {line.productTitle} — {line.sku}
              {[line.size, line.colour].filter(Boolean).join(" · ")}
            </label>
            {selected[line.id] !== undefined && (
              <label className="flex items-center gap-1">
                Qty
                <input
                  type="number"
                  min={1}
                  max={line.quantity}
                  value={selected[line.id]}
                  onChange={(e) =>
                    setSelected((s) => ({ ...s, [line.id]: Math.max(1, Math.min(line.quantity, Number(e.target.value) || 1)) }))
                  }
                  className="w-16 border border-[#E5E5E5] rounded px-2 py-1"
                />
                <span className="text-[var(--color-text-muted)]">of {line.quantity}</span>
              </label>
            )}
          </li>
        ))}
      </ul>
      <label className="block text-sm mt-3">
        Reason for the return
        <textarea required value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} rows={3} className="mt-1 w-full border border-[#E5E5E5] rounded px-3 py-2" />
      </label>
      {error && <p role="alert" className="mt-2 text-sm text-[#D30005]">{error}</p>}
      <button type="submit" disabled={busy} className="btn btn--secondary mt-3 disabled:opacity-50">
        {busy ? "Requesting…" : "Request return"}
      </button>
    </form>
  );
}
