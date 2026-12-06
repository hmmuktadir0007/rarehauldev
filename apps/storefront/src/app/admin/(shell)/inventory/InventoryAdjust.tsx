"use client";
/** Per-row stock adjust form (spec §9): delta + required reason, never
 *  below zero (the server enforces it too). */
import { useState } from "react";
import { useRouter } from "next/navigation";
import { adjustStockAction } from "@/lib/admin-actions";
import type { StockAdjustReason } from "@ecommerce/core/inventory";

export default function InventoryAdjust({
  variantId,
  onHand,
  reasons,
}: {
  variantId: string;
  onHand: number;
  reasons: readonly StockAdjustReason[];
}) {
  const router = useRouter();
  const [delta, setDelta] = useState("");
  const [reason, setReason] = useState<StockAdjustReason>(reasons[0]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const d = Number(delta);
    if (!Number.isInteger(d) || d === 0) {
      setMessage({ kind: "error", text: "Enter a non-zero whole number (e.g. 5 to add, −3 to remove)." });
      return;
    }
    if (onHand + d < 0) {
      setMessage({ kind: "error", text: `Cannot remove ${-d} — only ${onHand} on hand.` });
      return;
    }
    setBusy(true);
    const res = await adjustStockAction({ variantId, delta: d, reason });
    setBusy(false);
    if (res.ok) {
      setMessage({ kind: "ok", text: "Updated." });
      setDelta("");
      router.refresh();
    } else {
      setMessage({ kind: "error", text: (res.errors ?? ["Adjust failed."]).join(" ") });
    }
  };

  return (
    <form onSubmit={submit} className="flex items-center gap-1">
      <label className="sr-only" htmlFor={`delta-${variantId}`}>Stock change</label>
      <input id={`delta-${variantId}`} value={delta} onChange={(e) => setDelta(e.target.value)} placeholder="+5 / −3"
        inputMode="numeric" className="w-16 border border-[#E5E5E5] rounded px-2 py-1 text-sm" />
      <label className="sr-only" htmlFor={`reason-${variantId}`}>Reason</label>
      <select id={`reason-${variantId}`} value={reason} onChange={(e) => setReason(e.target.value as StockAdjustReason)}
        className="border border-[#E5E5E5] rounded px-2 py-1 text-sm bg-white max-w-28">
        {reasons.map((r) => <option key={r} value={r}>{r}</option>)}
      </select>
      <button type="submit" disabled={busy} className="px-2 py-1 border border-[#111] rounded text-sm font-semibold disabled:opacity-50">
        {busy ? "…" : "Apply"}
      </button>
      {message && (
        <span role={message.kind === "error" ? "alert" : "status"} className={`text-xs ${message.kind === "error" ? "text-[#D30005]" : "text-[#007D48]"}`}>
          {message.text}
        </span>
      )}
    </form>
  );
}
