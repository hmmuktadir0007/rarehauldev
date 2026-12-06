import Link from "next/link";
import { hasPermission } from "@ecommerce/core/rbac";
import { getPrivacySettings } from "@ecommerce/db/settings";
import { auth } from "@/lib/auth";
import { savePrivacySettingsAction } from "@/lib/admin-settings";
import { SettingsSectionForm, type SettingsField } from "../SettingsSectionForm";

const FIELDS: SettingsField[] = [
  { name: "cookieBannerText", label: "Cookie consent banner text", type: "textarea" },
  { name: "cookieCategories", label: "Cookie categories (one per line)", type: "lines", help: "“necessary” is always on; the others are opt-in." },
  { name: "dataRetentionDays", label: "Data retention (days)", type: "number", min: 0, max: 3650, help: "0 keeps data indefinitely. Order records are financial records and are always kept, even after a deletion request unlinks them." },
];

export default async function DataPrivacySettingsPage() {
  const session = await auth();
  const role = (session?.user as unknown as { role?: string } | undefined)?.role as never;
  const canEdit = hasPermission(role, "settings.edit");
  const settings = await getPrivacySettings();
  return (
    <div className="space-y-6">
      <div className="bg-white border border-[#E5E5E5] rounded-lg p-5">
        <h2 className="font-bold text-lg">Data &amp; privacy</h2>
        <p className="text-sm text-[var(--color-text-muted)] mt-1">Cookie consent and retention.</p>
        <div className="mt-4">
          <SettingsSectionForm fields={FIELDS} initial={settings as unknown as Record<string, unknown>} save={savePrivacySettingsAction} disabled={!canEdit} />
        </div>
      </div>
      <div className="bg-white border border-[#E5E5E5] rounded-lg p-5">
        <h2 className="font-bold text-lg">Customer data requests</h2>
        <p className="text-sm text-[var(--color-text-muted)] mt-1">
          Export and deletion are per-customer actions on the{" "}
          <Link href="/admin/customers" className="underline">customer record</Link>: export returns the
          customer, addresses, orders and store-credit ledger as JSON; deletion anonymises the customer
          (email, name, phone, addresses) and unlinks their orders, which are kept as financial records.
          The store-credit balance is forfeited on deletion. Both actions are written to the audit log.
        </p>
      </div>
    </div>
  );
}
