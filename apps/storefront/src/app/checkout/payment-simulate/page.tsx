import type { Metadata } from "next";
import { Suspense } from "react";
import PaymentSimulatePage from "./PaymentSimulatePage";

export const metadata: Metadata = {
  title: "Sandbox payment — Rarehaul",
  description: "Sandbox simulation payment page. No real payment is processed.",
  robots: { index: false, follow: false },
};

/** Payment simulation page (spec §15) — reachable only with a valid HMAC token issued at checkout. */
export default function PaymentSimulateWrapperPage() {
  return (
    <Suspense fallback={<p className="py-16 text-center">Loading simulation…</p>}>
      <PaymentSimulatePage />
    </Suspense>
  );
}
