import { hasPermission } from "@ecommerce/core/rbac";
import { getSecuritySettings } from "@ecommerce/db/settings";
import { auth } from "@/lib/auth";
import { saveSecuritySettingsAction } from "@/lib/admin-settings";
import { SettingsSectionForm, type SettingsField } from "../SettingsSectionForm";

const FIELDS: SettingsField[] = [
  {
    name: "captchaProvider",
    label: "CAPTCHA provider",
    type: "select",
    options: [{ value: "none", label: "Not configured — no CAPTCHA provider" }],
    help: "No CAPTCHA provider is connected. Repeated failed logins are rate-limited instead (5 failures per 15 minutes per account and per IP). To enable CAPTCHA, connect a provider (hCaptcha or reCAPTCHA) first — until then this stays “Not configured” and no CAPTCHA is shown to customers.",
  },
  { name: "loginMaxFailures", label: "Failed logins before lockout", type: "number", min: 1, max: 20, help: "Spec §14 default: 5 failures per 15 minutes, per account and per IP." },
  { name: "loginLockoutMinutes", label: "Lockout window (minutes)", type: "number", min: 1, max: 120, help: "How long a locked-out account or IP must wait. Default 15 minutes." },
  { name: "autoRollbackEnabled", label: "Theme auto-rollback enabled", type: "checkbox", help: "When the live storefront error rate exceeds the threshold within 5 minutes of publishing, revert to the previous theme version and alert the admin (§3A.11)." },
  { name: "autoRollbackThresholdPct", label: "Auto-rollback error threshold (%)", type: "number", min: 0.1, max: 50, step: 0.1, help: "Default 2% of page renders in 5 minutes." },
];

export default async function SecuritySettingsPage() {
  const session = await auth();
  const role = (session?.user as unknown as { role?: string } | undefined)?.role as never;
  const canEdit = hasPermission(role, "settings.edit");
  const settings = await getSecuritySettings();
  return (
    <div className="space-y-6">
      <div className="bg-white border border-[#E5E5E5] rounded-lg p-5">
        <h2 className="font-bold text-lg">Security</h2>
        <p className="text-sm text-[var(--color-text-muted)] mt-1">
          Login rate limiting, CAPTCHA status and theme auto-rollback. Passwords are Argon2id-hashed with a
          10-character minimum for staff; sessions are HTTP-only, secure, same-site cookies — 60 minutes for
          staff, 30 days for customers. Every settings change here is validated and written to the audit log.
        </p>
        <div className="mt-4">
          <SettingsSectionForm fields={FIELDS} initial={settings as unknown as Record<string, unknown>} save={saveSecuritySettingsAction} disabled={!canEdit} />
        </div>
      </div>
      <div className="bg-white border border-[#E5E5E5] rounded-lg p-5">
        <h2 className="font-bold text-lg">Content Security Policy</h2>
        <p className="text-sm text-[var(--color-text-muted)] mt-1">
          Every page is served with a strict Content-Security-Policy: scripts load only from this site with a
          per-request nonce — inline scripts and external script domains are blocked. The policy is set by the
          app middleware (see DECISIONS.md); an allow-list for analytics or pixel domains can be added with the{" "}
          <code>RAREHAUL_CSP_ALLOWED_DOMAINS</code> environment variable.
        </p>
      </div>
    </div>
  );
}
