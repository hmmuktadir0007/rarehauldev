"use client";
/**
 * "Notify me" for an out-of-stock size (spec §3.5): validates the email
 * and stores the request via POST /api/notify-me (real storage in
 * Postgres; no email is sent yet — email sending arrives in a later
 * phase, and the success copy says we will email you when it is back).
 */
import { useState } from "react";
import { useT } from "./LocaleProvider";

export default function NotifyMeForm({ variantId, productHandle }: { variantId: string; productHandle: string }) {
  const t = useT();
  const [email, setEmail] = useState("");
  const [state, setState] = useState<"idle" | "saving" | "done" | "error">("idle");
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const value = email.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value) || value.length > 254) {
      setError(t("newsletter.invalid_email"));
      return;
    }
    setError(null);
    setState("saving");
    try {
      const res = await fetch("/api/notify-me", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: value, variantId, productHandle }),
      });
      if (!res.ok) throw new Error("notify failed");
      setState("done");
    } catch {
      setState("error");
      setError(t("newsletter.invalid_email"));
    }
  };

  if (state === "done") {
    return <p role="status" className="text-sm font-semibold text-[var(--color-success)]">{t("product.notify_me_success")}</p>;
  }

  return (
    <form onSubmit={submit} className="mt-2" noValidate>
      <p className="text-sm text-[var(--color-text-muted)]">{t("product.notify_me_prompt")}</p>
      <div className="flex gap-2 mt-2">
        <label htmlFor="notify-email" className="sr-only">{t("product.notify_me_email")}</label>
        <input
          id="notify-email"
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder={t("product.notify_me_email")}
          aria-describedby={error ? "notify-error" : undefined}
          aria-invalid={error ? true : undefined}
          className="border border-[var(--color-border)] rounded-full px-4 py-2 flex-1 min-w-0 text-sm"
        />
        <button type="submit" className="btn btn--secondary !py-2 !px-4 text-sm" disabled={state === "saving"}>
          {t("product.notify_me")}
        </button>
      </div>
      {error && <p id="notify-error" role="alert" className="text-sm text-[var(--color-sale)] mt-1">{error}</p>}
    </form>
  );
}
