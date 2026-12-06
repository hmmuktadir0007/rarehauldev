/**
 * Shared guard + helpers for the storefront account area.
 * Lives in lib/ (not in app/account/layout.tsx) because Next.js only
 * allows a default export (plus a few named metadata exports) from a
 * layout file — exporting helpers from layout.tsx breaks the build.
 */
import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { getLocale, type Locale } from "@/lib/theme";

export interface AccountSession {
  id: string;
  email: string;
  name: string | null;
  accountType: "staff" | "customer";
  locale: Locale;
}

/** Guard for protected account pages. Visitors are sent to sign-in. */
export async function requireAccount(): Promise<AccountSession> {
  const session = await auth();
  if (!session?.user?.email) redirect("/account/signin");
  const locale = await getLocale();
  const u = session.user as unknown as { id?: string; accountType?: string };
  return {
    id: u.id ?? "",
    email: session.user.email,
    name: session.user.name ?? null,
    accountType: u.accountType === "customer" ? "customer" : "staff",
    locale,
  };
}

/** Order dates are shown in Asia/Dhaka, in the current locale. */
export function formatDhakaDate(date: Date | string, locale: Locale): string {
  const d = typeof date === "string" ? new Date(date) : date;
  return new Intl.DateTimeFormat(locale === "bn" ? "bn-BD" : "en-GB", {
    timeZone: "Asia/Dhaka",
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(d);
}
