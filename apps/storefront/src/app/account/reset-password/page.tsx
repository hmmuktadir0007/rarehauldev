import Link from "next/link";
import { t } from "@/lib/i18n";
import { getLocale } from "@/lib/theme";

/**
 * Reset password (Phase 3). Reset links are not active yet — password-reset
 * email is wired up in a later phase, so no token is accepted here and no
 * password is changed. The ?token= parameter, when present, is ignored.
 */
export default async function ResetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string }>;
}) {
  await searchParams; // read for the type only: the token is not usable yet
  const locale = await getLocale();
  return (
    <div>
      <h1 className="text-3xl font-extrabold uppercase">
        {t(locale, "account.reset_password")}
      </h1>
      <p role="status" className="mt-4 border border-[#E5E5E5] rounded p-4 max-w-md">
        {t(locale, "account.reset_not_connected")}
      </p>
      <p className="mt-4 text-sm max-w-md">{t(locale, "account.reset_sent")}</p>
      <p className="mt-4">
        <Link href="/account/signin" className="btn">
          {t(locale, "account.sign_in")}
        </Link>
      </p>
    </div>
  );
}
