import Link from "next/link";
import { redirect } from "next/navigation";
import { t } from "@/lib/i18n";
import { getLocale } from "@/lib/theme";
import { isValidEmail } from "@/lib/customers";

/**
 * Forgot password (Phase 3). Password-reset email is NOT connected yet —
 * email sending arrives in a later phase. This page never sends an email
 * and never reveals whether the address has an account: it always shows
 * the same honest message.
 */
export default async function ForgotPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ sent?: string; error?: string }>;
}) {
  const params = await searchParams;
  const locale = await getLocale();

  async function requestReset(formData: FormData) {
    "use server";
    const email = String(formData.get("email") ?? "").trim();
    if (!isValidEmail(email)) {
      redirect("/account/forgot-password?error=invalid_email");
    }
    // No lookup, no email: reset delivery is not wired up yet.
    redirect("/account/forgot-password?sent=1");
  }

  return (
    <div>
      <h1 className="text-3xl font-extrabold uppercase">
        {t(locale, "account.forgot_password")}
      </h1>
      <p className="mt-2 text-[var(--color-text-muted)] max-w-md">{t(locale, "account.reset_not_connected")}</p>
      {params.sent === "1" && (
        <p role="status" className="mt-4 border border-[#E5E5E5] rounded p-4 max-w-md">
          {t(locale, "account.reset_sent")}
        </p>
      )}
      {params.error === "invalid_email" && (
        <p role="alert" className="mt-4 text-sm text-[#D30005]">
          {t(locale, "account.invalid_email")}
        </p>
      )}
      <form action={requestReset} className="mt-6 space-y-4 max-w-md">
        <div>
          <label htmlFor="forgot-email" className="font-semibold text-sm">
            {t(locale, "account.email")}
          </label>
          <input
            id="forgot-email"
            name="email"
            type="email"
            autoComplete="email"
            required
            aria-describedby={params.error ? "forgot-error" : undefined}
            className="mt-1 w-full border border-[#E5E5E5] rounded px-3 py-2"
          />
        </div>
        <button type="submit" className="btn w-full">
          {t(locale, "account.reset_password")}
        </button>
      </form>
      <p className="mt-4 text-sm">
        <Link href="/account/signin" className="underline">
          {t(locale, "account.sign_in")}
        </Link>
      </p>
    </div>
  );
}
