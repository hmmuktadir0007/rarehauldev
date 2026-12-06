"use client";
/**
 * Order success page (spec §3.6/§15). Loads the order by number and
 * shows what happens next. The bag is cleared here — only after a
 * confirmed order creation, never on payment. For online payments the
 * page polls /api/payments/verify until the webhook (or the status
 * check) confirms the payment; until then the order honestly shows
 * Pending and the reservation expiry is explained.
 */
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { formatBDT } from "@ecommerce/core/money";
import { useBag } from "@/components/BagProvider";

interface OrderSummary {
  orderNumber: string;
  status: string;
  paymentStatus: string;
  paymentMethod: string | null;
  totalPaisa: number;
  customerId: string | null;
  id: string;
}

const BAG_CLEARED_KEY = "rarehaul-bag-cleared-for";

export default function SuccessView() {
  const params = useSearchParams();
  const orderNumber = params.get("order") ?? "";
  const { lines, removeLine } = useBag();
  const linesRef = useRef(lines);
  linesRef.current = lines;
  const [order, setOrder] = useState<OrderSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [polling, setPolling] = useState(false);

  // Clear the bag once the order exists (not on payment): the order
  // number in the URL is proof of creation. The marker key stops a
  // reload from clearing a NEW bag the customer started afterwards.
  useEffect(() => {
    if (!orderNumber) return;
    try {
      if (localStorage.getItem(BAG_CLEARED_KEY) === orderNumber) return;
      localStorage.setItem(BAG_CLEARED_KEY, orderNumber);
      localStorage.removeItem("rarehaul-checkout-key-v1");
      localStorage.removeItem("rarehaul-checkout-form-v1");
    } catch { /* storage unavailable: still clear the in-memory bag */ }
    for (const line of linesRef.current) removeLine(line.variantId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderNumber]);

  useEffect(() => {
    if (!orderNumber) {
      setError("No order number was given. If you just placed an order, check your email or your account order history.");
      return;
    }
    let cancelled = false;
    async function load() {
      const res = await fetch(`/api/orders/by-number/${encodeURIComponent(orderNumber)}`);
      if (!res.ok) {
        if (!cancelled) setError("We could not find that order. It may still be processing — check your account order history in a moment.");
        return;
      }
      const json = (await res.json()) as OrderSummary;
      if (!cancelled) setOrder(json);
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [orderNumber]);

  // Poll the status check while an online payment is still pending.
  useEffect(() => {
    if (!order || order.paymentMethod === "cod" || order.paymentStatus === "paid" || order.paymentStatus === "payment_failed") return;
    setPolling(true);
    let cancelled = false;
    let attempts = 0;
    const timer = setInterval(async () => {
      attempts += 1;
      if (attempts > 20) {
        clearInterval(timer);
        setPolling(false);
        return;
      }
      const res = await fetch(
        `/api/payments/verify?order=${encodeURIComponent(orderNumber)}&gateway=${encodeURIComponent(order.paymentMethod ?? "")}`
      ).catch(() => null);
      if (!res || !res.ok) return;
      const json = (await res.json()) as { status?: string; paymentStatus?: string };
      if (cancelled) return;
      if (json.paymentStatus === "paid" || json.status === "paid") {
        clearInterval(timer);
        setPolling(false);
        setOrder((o) => (o ? { ...o, paymentStatus: "paid", status: "paid" } : o));
      } else if (json.paymentStatus === "payment_failed" || json.status === "failed") {
        clearInterval(timer);
        setPolling(false);
        setOrder((o) => (o ? { ...o, paymentStatus: "payment_failed" } : o));
      }
    }, 3000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [order, orderNumber]);

  if (!orderNumber) {
    return (
      <div className="max-w-[640px] mx-auto px-4 md:px-6 py-16 text-center">
        <h1 className="text-3xl font-extrabold uppercase">Order confirmation</h1>
        <p role="alert" className="mt-6 text-[#D30005]">{error ?? "No order number was given."}</p>
        <Link href="/account/orders" className="btn mt-8">View your orders</Link>
      </div>
    );
  }

  if (error && !order) {
    return (
      <div className="max-w-[640px] mx-auto px-4 md:px-6 py-16 text-center">
        <h1 className="text-3xl font-extrabold uppercase">Order confirmation</h1>
        <p role="alert" className="mt-6 text-[#D30005]">{error}</p>
        <Link href="/account/orders" className="btn mt-8">View your orders</Link>
      </div>
    );
  }

  if (!order) {
    return <p className="py-16 text-center">Loading your order…</p>;
  }

  const isCod = order.paymentMethod === "cod";
  const paid = order.paymentStatus === "paid";
  const failed = order.paymentStatus === "payment_failed";

  return (
    <div className="max-w-[640px] mx-auto px-4 md:px-6 py-16 text-center">
      <h1 className="text-3xl font-extrabold uppercase">
        {failed ? "Payment did not go through" : "Thank you — your order is placed"}
      </h1>
      <p className="mt-4 text-lg">
        Order <span className="font-bold">{order.orderNumber}</span> · {formatBDT(order.totalPaisa)}
      </p>
      <p className="mt-1 text-[var(--color-text-muted)]">
        Status: {order.status} · Payment: {order.paymentStatus}
      </p>

      <div className="mt-8 border border-[#E5E5E5] rounded p-5 text-left">
        <h2 className="font-bold">What happens next</h2>
        {isCod ? (
          <ul className="mt-3 space-y-2 text-sm list-disc pl-5">
            <li>Your order is confirmed — no payment was taken now.</li>
            <li>Pay in cash when your order arrives.</li>
            <li>We will let you know when it ships, with a tracking number.</li>
          </ul>
        ) : paid ? (
          <ul className="mt-3 space-y-2 text-sm list-disc pl-5">
            <li>Your payment is confirmed. Your order is now being prepared.</li>
            <li>We will let you know when it ships, with a tracking number.</li>
          </ul>
        ) : failed ? (
          <ul className="mt-3 space-y-2 text-sm list-disc pl-5">
            <li>The payment did not go through and the stock reservation was released.</li>
            <li>Your order is still placed — return to checkout to try again or choose another payment method.</li>
          </ul>
        ) : (
          <ul className="mt-3 space-y-2 text-sm list-disc pl-5">
            <li>Your order is placed and waiting for the payment to confirm.</li>
            <li>If you closed the payment page, the order stays Pending until the payment provider confirms it.</li>
            <li>If the payment is not completed within 15 minutes, the stock reservation is released and the order is cancelled automatically.</li>
            {polling && <li>Checking payment status…</li>}
          </ul>
        )}
        <p className="mt-3 text-sm text-[var(--color-text-muted)]">
          Email and SMS confirmations are not connected yet — check this page or your account order history for updates.
        </p>
      </div>

      <div className="flex flex-col sm:flex-row gap-3 mt-8 justify-center">
        {failed ? (
          <Link href="/checkout" className="btn">Try payment again</Link>
        ) : (
          <Link href={`/account/orders/${order.id}`} className="btn">Track your order</Link>
        )}
        <Link href="/" className="btn btn--secondary">Continue shopping</Link>
      </div>
      <p className="mt-4 text-sm text-[var(--color-text-muted)]">
        Guest order? Look it up on <Link href="/account/orders" className="underline">your orders</Link> with the order number and the email you ordered with.
      </p>
    </div>
  );
}
