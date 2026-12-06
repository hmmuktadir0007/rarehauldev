import { redirect } from "next/navigation";
import { AuthError } from "next-auth";
import { auth, signIn } from "@/lib/auth";
import { t } from "@/lib/i18n";
import { getLocale } from "@/lib/theme";
import SignInForm, { type SignInState } from "./SignInForm";

/** Customer sign-in (Phase 3). Staff keep using /admin/login. */
export default async function SignInPage() {
  const session = await auth();
  if (session?.user) redirect("/account");
  const locale = await getLocale();

  async function signInAction(_prev: SignInState, formData: FormData): Promise<SignInState> {
    "use server";
    const email = String(formData.get("email") ?? "").trim();
    const password = String(formData.get("password") ?? "");
    try {
      await signIn("credentials", { email, password, redirectTo: "/account" });
    } catch (error) {
      // A successful sign-in throws NEXT_REDIRECT — let it through.
      if (error instanceof AuthError) return { error: "sign_in_failed" };
      throw error;
    }
    return {};
  }

  return (
    <div>
      <h1 className="text-3xl font-extrabold uppercase">{t(locale, "account.sign_in")}</h1>
      <SignInForm action={signInAction} locale={locale} />
    </div>
  );
}
