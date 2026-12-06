import Link from "next/link";
import { hasPermission } from "@ecommerce/core/rbac";
import { getImportSettings } from "@ecommerce/db/settings";
import { auth } from "@/lib/auth";
import { saveImportSettingsAction } from "@/lib/admin-settings";
import { SettingsSectionForm, type SettingsField } from "../SettingsSectionForm";

const FIELDS: SettingsField[] = [
  { name: "markupPct", label: "Markup (%)", type: "number", min: 0, max: 1000, step: 0.5, help: "Applied to the converted source price before the fixed fee." },
  { name: "fixedFeePaisa", label: "Fixed fee (৳)", type: "moneyBdt", help: "Added per variant after the markup." },
  { name: "rounding", label: "Rounding rule", type: "select", options: [
    { value: "nearest10-end9", label: "Round up to nearest ৳10, ending in 9 (৳1,250 → ৳1,259)" },
    { value: "nearest10-end0", label: "Round up to nearest ৳10, ending in 0 (৳1,250 → ৳1,250)" },
    { value: "none", label: "No rounding" },
  ] },
  { name: "crawlerContact", label: "Crawler contact email", type: "email", help: "Included in the user-agent for permitted-page fetches." },
  { name: "defaultAdapter", label: "Default adapter", type: "select", options: [
    { value: "manual-paste", label: "Manual paste" },
    { value: "manual-csv", label: "Manual CSV" },
    { value: "generic-page", label: "Generic page (permitted sources only)" },
    { value: "amazon-spapi", label: "Amazon SP-API (needs credentials)" },
    { value: "1688-open", label: "1688 open platform (needs credentials)" },
  ] },
];

export default async function ImportSourcesSettingsPage() {
  const session = await auth();
  const role = (session?.user as unknown as { role?: string } | undefined)?.role as never;
  const canEdit = hasPermission(role, "settings.edit");
  const settings = await getImportSettings();
  return (
    <div className="space-y-6">
      <div className="bg-white border border-[#E5E5E5] rounded-lg p-5">
        <h2 className="font-bold text-lg">Import sources</h2>
        <p className="text-sm text-[var(--color-text-muted)] mt-1">
          Pricing rules for imported products. Exchange rates are manual only (no rate-provider integration) and
          are edited with the credentials on the{" "}
          <Link href="/admin/imports/sources/settings" className="underline">Import Sources settings page</Link>,
          where API credentials per source are stored encrypted.
        </p>
        <div className="mt-4">
          <SettingsSectionForm fields={FIELDS} initial={settings as unknown as Record<string, unknown>} save={saveImportSettingsAction} disabled={!canEdit} />
        </div>
      </div>
      <div className="bg-white border border-[#E5E5E5] rounded-lg p-5">
        <h2 className="font-bold text-lg">Credentials &amp; exchange rates</h2>
        <p className="text-sm text-[var(--color-text-muted)] mt-1">
          Source API credentials (Amazon SP-API, 1688) are stored encrypted and never shown in full. Manual
          exchange rates are set per currency with their date.
        </p>
        <Link href="/admin/imports/sources/settings" className="btn btn--secondary mt-4 inline-block">Open Import Sources settings</Link>
      </div>
    </div>
  );
}
