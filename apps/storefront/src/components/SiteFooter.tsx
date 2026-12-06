/**
 * Footer (spec §3.2): categories, help, orders, returns, size guide,
 * policies, social links, newsletter, payment methods, copyright —
 * all text from theme settings / locales. Server component.
 */
import Link from "next/link";
import NewsletterForm from "./NewsletterForm";
import { getThemeSettings } from "@/lib/theme";
import { t, type Locale } from "@/lib/i18n";
import type { NavCategory } from "./SiteHeader";

export default function SiteFooter({ categories, locale }: { categories: NavCategory[]; locale: Locale }) {
  const s = getThemeSettings();
  return (
    <footer className="border-t border-[var(--color-border)] mt-16">
      <div className="max-w-[1600px] mx-auto px-4 md:px-6 lg:px-12 py-12 grid gap-10 md:grid-cols-2 lg:grid-cols-4">
        <div>
          <p className="text-xl font-extrabold uppercase">Rarehaul</p>
          <p className="text-sm text-[var(--color-text-muted)] mt-2">{s.footer_about}</p>
          {(s.social_facebook || s.social_instagram) && (
            <p className="text-sm font-semibold mt-4">{t(locale, "footer.follow_us")}</p>
          )}
          <ul className="mt-2 flex gap-4 text-sm">
            {s.social_facebook && <li><a href={s.social_facebook} target="_blank" rel="noreferrer">Facebook</a></li>}
            {s.social_instagram && <li><a href={s.social_instagram} target="_blank" rel="noreferrer">Instagram</a></li>}
          </ul>
        </div>
        <nav aria-label={t(locale, "footer.shop")}>
          <p className="font-bold uppercase text-sm">{t(locale, "footer.shop")}</p>
          <ul className="mt-3 space-y-2 text-sm">
            <li><Link href="/collections/new">{t(locale, "header.new")}</Link></li>
            {categories.map((c) => (
              <li key={c.slug}><Link href={`/collections/${c.slug}`}>{c.name}</Link></li>
            ))}
            <li><Link href="/collections/sale">{t(locale, "header.sale")}</Link></li>
          </ul>
        </nav>
        <nav aria-label={t(locale, "footer.help")}>
          <p className="font-bold uppercase text-sm">{t(locale, "footer.help")}</p>
          <ul className="mt-3 space-y-2 text-sm">
            <li><Link href="/pages/size-guide">{t(locale, "footer.size_guide")}</Link></li>
            <li><Link href="/pages/delivery-returns">{t(locale, "footer.delivery_returns")}</Link></li>
            <li><Link href="/account/orders">{t(locale, "footer.track_order")}</Link></li>
            <li><Link href="/pages/help">{t(locale, "footer.help")}</Link></li>
            <li><Link href="/pages/privacy-policy">{t(locale, "footer.privacy")}</Link></li>
            <li><Link href="/pages/terms-of-service">{t(locale, "footer.terms")}</Link></li>
          </ul>
        </nav>
        <div>
          <p className="font-bold uppercase text-sm">{t(locale, "footer.newsletter_title")}</p>
          <p className="text-sm text-[var(--color-text-muted)] mt-2">{t(locale, "footer.newsletter_text")}</p>
          <div className="mt-3">
            <NewsletterForm compact />
          </div>
          <p className="text-xs text-[var(--color-text-muted)] mt-4">{t(locale, "footer.payment_methods")}</p>
          <p className="mt-2 flex flex-wrap gap-2 text-xs font-bold" aria-label={t(locale, "footer.payment_methods")}>
            <span className="border border-[var(--color-border)] px-2 py-1">COD</span>
            <span className="border border-[var(--color-border)] px-2 py-1">bKash</span>
            <span className="border border-[var(--color-border)] px-2 py-1">Nagad</span>
            <span className="border border-[var(--color-border)] px-2 py-1">Cards</span>
          </p>
        </div>
      </div>
      <div className="border-t border-[var(--color-border)] py-4 text-center text-sm text-[var(--color-text-muted)]">
        {s.footer_copyright}
      </div>
    </footer>
  );
}
