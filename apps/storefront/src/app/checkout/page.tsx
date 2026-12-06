import Link from "next/link";
import type { Metadata } from "next";
import { getLocale } from "@/lib/theme";
import { t } from "@/lib/i18n";

/**
 * Checkout placeholder (spec §3.6): checkout is built in Phase 6.
 * This page says so honestly instead of faking a checkout flow.
 */
export const metadata: Metadata = {
  title: "Checkout — Rarehaul",
  description: "Checkout arrives in Phase 6.",
  robots: { index: false, follow: false },
};

export default async function CheckoutPlaceholderPage() {
  const locale = await getLocale();
  return (
    <div className="max-w-[800px] mx-auto px-4 md:px-6 py-16 text-center">
      <h1 className="text-3xl font-extrabold uppercase">{t(locale, "checkout.title")}</h1>
      <p className="text-xl font-semibold mt-6">{t(locale, "checkout.coming_soon")}</p>
      <p className="text-[var(--color-text-muted)] mt-3">{t(locale, "checkout.coming_soon_text")}</p>
      <Link href="/bag" className="btn mt-8">{t(locale, "checkout.back_to_bag")}</Link>
    </div>
  );
}
