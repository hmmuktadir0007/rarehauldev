import { redirect } from "next/navigation";
import { AuthError } from "next-auth";
import { auth, signIn } from "@/lib/auth";
import { t } from "@/lib/i18n";
import { getLocale } from "@/lib/theme";
import {
  CustomerValidationError,
  registerCustomer,
} from "@/lib/customers";
import RegisterForm, { type RegisterState } from "./RegisterForm";

/** Customer registration (Phase 3): creates the account and signs them in. */
export default async function RegisterPage() {
  const session = await auth();
  if (session?.user) redirect("/account");
  const locale = await getLocale();

  async function registerAction(_prev: RegisterState, formData: FormData): Promise<RegisterState> {
    "use server";
    const firstName = String(formData.get("firstName") ?? "").trim();
    const lastName = String(formData.get("lastName") ?? "").trim();
    const email = String(formData.get("email") ?? "").trim();
    const phone = String(formData.get("phone") ?? "").trim();
    const password = String(formData.get("password") ?? "");
    const confirmPassword = String(formData.get("confirmPassword") ?? "");
    if (password !== confirmPassword) return { error: "password_mismatch" };
    try {
      await registerCustomer({
        email,
        password,
        firstName: firstName || undefined,
        lastName: lastName || undefined,
        phone: phone || undefined,
      });
    } catch (error) {
      if (error instanceof CustomerValidationError) return { error: error.code };
      throw error;
    }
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
      <h1 className="text-3xl font-extrabold uppercase">{t(locale, "account.register")}</h1>
      <RegisterForm action={registerAction} locale={locale} />
    </div>
  );
}
