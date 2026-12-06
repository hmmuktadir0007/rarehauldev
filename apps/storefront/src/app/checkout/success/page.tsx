import type { Metadata } from "next";
import { Suspense } from "react";
import SuccessView from "./SuccessView";

export const metadata: Metadata = {
  title: "Order confirmation — Rarehaul",
  description: "Your Rarehaul order is placed.",
  robots: { index: false, follow: false },
};

/** Order success page (spec §3.6) — clears the bag only after a confirmed order creation. */
export default function CheckoutSuccessPage() {
  return (
    <Suspense fallback={<p className="py-16 text-center">Loading your order…</p>}>
      <SuccessView />
    </Suspense>
  );
}
