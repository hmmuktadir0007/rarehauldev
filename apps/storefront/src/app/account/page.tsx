import Link from "next/link";
import { redirect } from "next/navigation";
import { signOut } from "@/lib/auth";
import { t } from "@/lib/i18n";
import { getCustomerById } from "@/lib/customers";
import { requireAccount } from "@/lib/account-guard";
import { StaffAccountNote } from "./AccountNav";

/** Account overview: welcome line, signed-in email, quick links, sign out. */
export default async function AccountPage() {
  const account = await requireAccount();
  if (account.accountType === "staff") {
    return <StaffAccountNote locale={account.locale} />;
  }
  const customer = await getCustomerById(account.id);
  const name =
    [customer?.firstName, customer?.lastName].filter(Boolean).join(" ") ||
    account.name ||
    account.email;

  async function signOutAction() {
    "use server";
    await signOut({ redirectTo: "/" });
  }

  const quickLinks = [
    { href: "/account/orders", key: "account.orders" },
    { href: "/account/addresses", key: "account.addresses" },
    { href: "/account/wishlist", key: "account.wishlist" },
    { href: "/account/details", key: "account.details" },
  ] as const;

  return (
    <div>
      <h1 className="text-3xl font-extrabold uppercase">
        {t(account.locale, "account.overview")}
      </h1>
      <p className="mt-2 text-lg">{t(account.locale, "account.welcome", { name })}</p>
      <p className="mt-1 text-[var(--color-text-muted)]">
        {t(account.locale, "account.signed_in_as", { email: account.email })}
      </p>
      <ul className="mt-6 space-y-3 max-w-md">
        {quickLinks.map((link) => (
          <li key={link.href}>
            <Link
              href={link.href}
              className="block border border-[#E5E5E5] rounded px-4 py-3 font-semibold hover:bg-[#F5F5F5]"
            >
              {t(account.locale, link.key)}
            </Link>
          </li>
        ))}
      </ul>
      <form action={signOutAction} className="mt-8">
        <button type="submit" className="btn btn--secondary">
          {account.locale === "bn" ? "সাইন আউট" : "Sign out"}
        </button>
      </form>
    </div>
  );
}
