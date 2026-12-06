"use client";
/** Newsletter sign-up (spec §3.3): validates the email client-side,
 *  posts to /api/newsletter (stored in Postgres), shows a real success
 *  or error state. */
import { useState } from "react";
import { useT } from "./LocaleProvider";

export default function NewsletterForm({ compact = false }: { compact?: boolean }) {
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
      const res = await fetch("/api/newsletter", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: value }),
      });
      if (!res.ok) throw new Error("subscribe failed");
      setState("done");
    } catch {
      setState("error");
      setError(t("newsletter.invalid_email"));
    }
  };

  if (state === "done") {
    return <p role="status" className="text-sm font-semibold text-[var(--color-success)]">{t("newsletter.subscribed")}</p>;
  }

  return (
    <form onSubmit={submit} className={compact ? "flex gap-2" : "mt-4 flex gap-2 max-w-md mx-auto"} noValidate>
      <label htmlFor={`newsletter-${compact ? "footer" : "home"}`} className="sr-only">{t("newsletter.email_label")}</label>
      <input
        id={`newsletter-${compact ? "footer" : "home"}`}
        type="email"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        placeholder={t("newsletter.email_label")}
        aria-describedby={error ? `newsletter-error-${compact ? "footer" : "home"}` : undefined}
        aria-invalid={error ? true : undefined}
        className="border border-[var(--color-border)] rounded-full px-4 py-3 flex-1 min-w-0 bg-[var(--color-background)]"
      />
      <button type="submit" className="btn !py-2 !px-5" disabled={state === "saving"}>
        {t("newsletter.subscribe")}
      </button>
      {error && (
        <span id={`newsletter-error-${compact ? "footer" : "home"}`} role="alert" className="sr-only">{error}</span>
      )}
    </form>
  );
}
