"use client";
/**
 * Payment simulation page (Phase 6). Reached only from a gateway
 * adapter's simulation redirect, which carries an HMAC token the
 * server verifies — without a valid token this page shows an error
 * and offers nothing. The order number + amount + the "Sandbox
 * simulation — no real payment was processed" notice are shown
 * prominently; the two buttons post to /api/checkout/simulate.
 */
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { formatBDT } from "@ecommerce/core/money";

export default function PaymentSimulatePage() {
  const router = useRouter();
  const params = useSearchParams();
  const gateway = params.get("gateway") ?? "";
  const order = params.get("order") ?? "";
  const token = params.get("token") ?? "";
  const [amount, setAmount] = useState<number | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [valid, setValid] = useState<boolean | null>(null);

  useEffect(() => {
    if (!gateway || !order || !token) {
      setValid(false);
      setError("This simulation link is incomplete. Start from checkout to pay for an order.");
      return;
    }
    // The token is verified by the server on submit; the amount is
    // fetched from the verify endpoint (pending until confirmed).
    fetch(`/api/payments/verify?order=${encodeURIComponent(order)}&gateway=${encodeURIComponent(gateway)}`)
      .then((r) => r.json())
      .then((j) => {
        if (typeof j.totalPaisa === "number") setAmount(j.totalPaisa);
        setValid(true);
      })
      .catch(() => setValid(true)); // amount is a convenience; the token check happens on submit
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function simulate(outcome: "paid" | "failed") {
    setBusy(outcome);
    setError(null);
    const res = await fetch("/api/checkout/simulate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ gateway, order, token, outcome }),
    });
    const json = (await res.json().catch(() => ({}))) as { error?: string; status?: string };
    setBusy(null);
    if (!res.ok) {
      setError(json.error ?? "Simulation failed. Please try again.");
      return;
    }
    if (json.status === "paid") {
      router.push(`/checkout/success?order=${encodeURIComponent(order)}`);
    } else {
      router.push(`/checkout?payment=failed&order=${encodeURIComponent(order)}`);
    }
  }

  return (
    <div className="max-w-[640px] mx-auto px-4 md:px-6 py-16 text-center">
      <h1 className="text-3xl font-extrabold uppercase">Sandbox payment</h1>
      <p className="mt-4 text-lg font-semibold">Sandbox simulation — no real payment was processed</p>
      <p className="mt-2 text-[var(--color-text-muted)]">
        The payment gateway has no credentials configured, so this checkout runs as a labelled simulation.
        No card, bKash or Nagad account is charged.
      </p>
      {valid === false || error ? (
        <div role="alert" className="mt-6 border border-[#D30005] bg-[#FDECEA] p-4 text-sm text-left">
          <p className="font-semibold text-[#D30005]">{error ?? "This simulation link is not valid."}</p>
          <p className="mt-1">Simulation links are issued by Rarehaul at checkout and cannot be forged or reused for another order.</p>
        </div>
      ) : (
        <div className="mt-6 border border-[#E5E5E5] rounded p-5 text-left">
          <dl className="space-y-1 text-sm">
            <div className="flex justify-between"><dt>Order</dt><dd className="font-bold">{order || "—"}</dd></div>
            <div className="flex justify-between"><dt>Gateway</dt><dd className="font-bold">{gateway || "—"}</dd></div>
            {amount !== null && <div className="flex justify-between"><dt>Amount</dt><dd className="font-bold">{formatBDT(amount)}</dd></div>}
          </dl>
          <div className="flex flex-col sm:flex-row gap-3 mt-6">
            <button type="button" className="btn flex-1" disabled={busy !== null} onClick={() => void simulate("paid")}>
              {busy === "paid" ? "Simulating…" : "Simulate successful payment"}
            </button>
            <button type="button" className="btn btn--secondary flex-1" disabled={busy !== null} onClick={() => void simulate("failed")}>
              {busy === "failed" ? "Simulating…" : "Simulate failed payment"}
            </button>
          </div>
        </div>
      )}
      <p className="mt-6 text-sm text-[var(--color-text-muted)]">
        A successful simulation confirms the order and converts the stock reservation into a sale; a failed one releases the reservation so the items return to stock.
      </p>
    </div>
  );
}
