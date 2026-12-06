"use client";
import { useActionState } from "react";
import Link from "next/link";
import { t, type Locale } from "@/lib/i18n";

export interface SignInState {
  error?: string;
}

type SignInAction = (
  state: SignInState,
  formData: FormData
) => Promise<SignInState>;

export default function SignInForm({
  action,
  locale,
}: {
  action: SignInAction;
  locale: Locale;
}) {
  const [state, formAction, pending] = useActionState(action, {});
  return (
    <form action={formAction} className="mt-6 space-y-4 max-w-md">
      <div>
        <label htmlFor="signin-email" className="font-semibold text-sm">
          {t(locale, "account.email")}
        </label>
        <input
          id="signin-email"
          name="email"
          type="email"
          autoComplete="email"
          required
          aria-describedby={state.error ? "signin-error" : undefined}
          className="mt-1 w-full border border-[#E5E5E5] rounded px-3 py-2"
        />
      </div>
      <div>
        <label htmlFor="signin-password" className="font-semibold text-sm">
          {t(locale, "account.password")}
        </label>
        <input
          id="signin-password"
          name="password"
          type="password"
          autoComplete="current-password"
          required
          aria-describedby={state.error ? "signin-error" : undefined}
          className="mt-1 w-full border border-[#E5E5E5] rounded px-3 py-2"
        />
      </div>
      {state.error && (
        <p id="signin-error" role="alert" className="text-sm text-[#D30005]">
          {t(locale, "account.sign_in_failed")}
        </p>
      )}
      <button type="submit" className="btn w-full" disabled={pending}>
        {pending ? "…" : t(locale, "account.sign_in")}
      </button>
      <p className="text-sm">
        <Link href="/account/forgot-password" className="underline">
          {t(locale, "account.forgot_password")}
        </Link>
      </p>
      <p className="text-sm">
        <Link href="/account/register" className="underline">
          {t(locale, "account.no_account")}
        </Link>
      </p>
    </form>
  );
}
