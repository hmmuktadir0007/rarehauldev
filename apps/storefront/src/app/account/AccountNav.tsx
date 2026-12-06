import Link from "next/link";
import { t, type Locale } from "@/lib/i18n";

const LINKS = [
  { href: "/account", key: "account.overview" },
  { href: "/account/orders", key: "account.orders" },
  { href: "/account/addresses", key: "account.addresses" },
  { href: "/account/wishlist", key: "account.wishlist" },
  { href: "/account/details", key: "account.details" },
] as const;

/** Account section navigation, shown to signed-in customers. */
export default function AccountNav({ locale }: { locale: Locale }) {
  return (
    <nav aria-label={t(locale, "account.overview")} className="mb-6">
      <ul className="flex flex-wrap gap-2">
        {LINKS.map((link) => (
          <li key={link.href}>
            <Link
              href={link.href}
              className="inline-block border border-[#E5E5E5] rounded-full px-4 py-2 text-sm font-semibold hover:bg-[#F5F5F5]"
            >
              {t(locale, link.key)}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** Staff accounts have no storefront account area — point them at admin login. */
export function StaffAccountNote({ locale }: { locale: Locale }) {
  return (
    <div className="border border-[#E5E5E5] rounded p-6 max-w-xl">
      <h1 className="text-2xl font-extrabold uppercase">
        {locale === "bn" ? "স্টাফ অ্যাকাউন্ট" : "Staff account"}
      </h1>
      <p className="mt-2 text-[var(--color-text-muted)]">
        {locale === "bn"
          ? "আপনি স্টাফ অ্যাকাউন্ট দিয়ে সাইন ইন করেছেন। স্টাফরা অ্যাডমিন দিয়ে সাইন ইন করেন।"
          : "You are signed in with a staff account. Staff sign in through the admin area."}
      </p>
      <Link href="/admin/login" className="btn mt-4">
        {locale === "bn" ? "অ্যাডমিন সাইন ইন" : "Admin sign in"}
      </Link>
    </div>
  );
}
