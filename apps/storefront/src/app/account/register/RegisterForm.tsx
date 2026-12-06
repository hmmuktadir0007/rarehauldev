"use client";
import { useActionState } from "react";
import Link from "next/link";
import { t, type Locale } from "@/lib/i18n";

export interface RegisterState {
  error?: string;
}

type RegisterAction = (
  state: RegisterState,
  formData: FormData
) => Promise<RegisterState>;

const KEYED_ERRORS = new Set([
  "invalid_email",
  "password_too_short",
  "email_in_use",
  "password_mismatch",
]);

function errorMessage(code: string, locale: Locale): string {
  if (KEYED_ERRORS.has(code)) return t(locale, `account.${code}`);
  if (code === "invalid_phone") {
    return locale === "bn"
      ? "সঠিক বাংলাদেশি ফোন নম্বর দিন।"
      : "Please enter a valid Bangladesh phone number.";
  }
  return code;
}

export default function RegisterForm({
  action,
  locale,
}: {
  action: RegisterAction;
  locale: Locale;
}) {
  const [state, formAction, pending] = useActionState(action, {});
  return (
    <form action={formAction} className="mt-6 space-y-4 max-w-md">
      <div>
        <label htmlFor="register-first-name" className="font-semibold text-sm">
          {t(locale, "account.first_name")}
        </label>
        <input
          id="register-first-name"
          name="firstName"
          type="text"
          autoComplete="given-name"
          className="mt-1 w-full border border-[#E5E5E5] rounded px-3 py-2"
        />
      </div>
      <div>
        <label htmlFor="register-last-name" className="font-semibold text-sm">
          {t(locale, "account.last_name")}
        </label>
        <input
          id="register-last-name"
          name="lastName"
          type="text"
          autoComplete="family-name"
          className="mt-1 w-full border border-[#E5E5E5] rounded px-3 py-2"
        />
      </div>
      <div>
        <label htmlFor="register-email" className="font-semibold text-sm">
          {t(locale, "account.email")}
        </label>
        <input
          id="register-email"
          name="email"
          type="email"
          autoComplete="email"
          required
          aria-describedby={state.error ? "register-error" : undefined}
          className="mt-1 w-full border border-[#E5E5E5] rounded px-3 py-2"
        />
      </div>
      <div>
        <label htmlFor="register-phone" className="font-semibold text-sm">
          {t(locale, "account.phone")}
        </label>
        <input
          id="register-phone"
          name="phone"
          type="tel"
          autoComplete="tel"
          placeholder="01XXXXXXXXX"
          aria-describedby={state.error ? "register-error" : undefined}
          className="mt-1 w-full border border-[#E5E5E5] rounded px-3 py-2"
        />
      </div>
      <div>
        <label htmlFor="register-password" className="font-semibold text-sm">
          {t(locale, "account.password")}
        </label>
        <input
          id="register-password"
          name="password"
          type="password"
          autoComplete="new-password"
          required
          minLength={8}
          aria-describedby={state.error ? "register-error" : undefined}
          className="mt-1 w-full border border-[#E5E5E5] rounded px-3 py-2"
        />
      </div>
      <div>
        <label htmlFor="register-confirm-password" className="font-semibold text-sm">
          {t(locale, "account.confirm_password")}
        </label>
        <input
          id="register-confirm-password"
          name="confirmPassword"
          type="password"
          autoComplete="new-password"
          required
          minLength={8}
          aria-describedby={state.error ? "register-error" : undefined}
          className="mt-1 w-full border border-[#E5E5E5] rounded px-3 py-2"
        />
      </div>
      {state.error && (
        <p id="register-error" role="alert" className="text-sm text-[#D30005]">
          {errorMessage(state.error, locale)}
        </p>
      )}
      <button type="submit" className="btn w-full" disabled={pending}>
        {pending ? "…" : t(locale, "account.create_account")}
      </button>
      <p className="text-sm">
        <Link href="/account/signin" className="underline">
          {t(locale, "account.already_have_account")}
        </Link>
      </p>
    </form>
  );
}
