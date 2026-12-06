import type { Metadata } from "next";
import { getCheckoutPageData, getCustomerCheckoutPrefill } from "@/lib/checkout-server";
import { auth } from "@/lib/auth";
import CheckoutForm from "./CheckoutForm";

export const metadata: Metadata = {
  title: "Checkout — Rarehaul",
  description: "Secure checkout: Bangladesh delivery address, SSLCommerz, bKash, Nagad or cash on delivery.",
  robots: { index: false, follow: false },
};

/** Checkout (spec §3.6) — server loads settings + signed-in prefill; the form is client-side. */
export default async function CheckoutPage() {
  const data = await getCheckoutPageData();
  const session = await auth().catch(() => null);
  const sessionUser = session?.user as unknown as { id?: string; accountType?: string } | undefined;
  const prefill =
    sessionUser?.accountType === "customer" && sessionUser.id
      ? await getCustomerCheckoutPrefill(sessionUser.id)
      : null;
  return <CheckoutForm data={data} prefill={prefill} />;
}
