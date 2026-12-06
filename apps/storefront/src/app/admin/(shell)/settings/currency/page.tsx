import { hasPermission } from "@ecommerce/core/rbac";
import { getCurrencySettings } from "@ecommerce/db/settings";
import { auth } from "@/lib/auth";
import { saveCurrencySettingsAction } from "@/lib/admin-settings";
import { SettingsSectionForm, type SettingsField } from "../SettingsSectionForm";

const FIELDS: SettingsField[] = [
  { name: "baseCurrency", label: "Base currency", type: "select", options: [{ value: "BDT", label: "BDT — Bangladeshi taka" }], help: "Bangladesh-first per spec §2. Other currencies are a later phase, not a disabled fake choice." },
  { name: "displayFormat", label: "Display format", type: "select", options: [
    { value: "symbol", label: "৳1,250.00 (taka sign first)" },
    { value: "tk", label: "Tk 1,250.00" },
    { value: "code", label: "BDT 1,250.00" },
  ], help: "Display only — money is always stored as integer paisa." },
  { name: "decimalPlaces", label: "Decimal places", type: "select", options: [
    { value: "2", label: "2 (৳1,250.00)" },
    { value: "0", label: "0 (৳1,250)" },
  ] },
  { name: "numberFormat", label: "Number format", type: "select", options: [
    { value: "en-IN", label: "South Asian grouping (1,25,000)" },
    { value: "en-US", label: "Western grouping (125,000)" },
  ] },
  { name: "dateFormat", label: "Date format", type: "select", options: [
    { value: "DD MMM YYYY", label: "07 Dec 2026" },
    { value: "MMM DD, YYYY", label: "Dec 07, 2026" },
    { value: "YYYY-MM-DD", label: "2026-12-07" },
  ] },
];

export default async function CurrencySettingsPage() {
  const session = await auth();
  const role = (session?.user as unknown as { role?: string } | undefined)?.role as never;
  const canEdit = hasPermission(role, "settings.edit");
  const settings = await getCurrencySettings();
  // The form's select values are strings; normalise decimalPlaces for display.
  // The server action coerces it back to a number before validating.
  const initial = { ...settings, decimalPlaces: String(settings.decimalPlaces) };
  return (
    <div className="bg-white border border-[#E5E5E5] rounded-lg p-5">
      <h2 className="font-bold text-lg">Currency &amp; formats</h2>
      <p className="text-sm text-[var(--color-text-muted)] mt-1">Base currency is BDT. Display choices never change stored values.</p>
      <div className="mt-4">
        <SettingsSectionForm
          fields={FIELDS}
          initial={initial as unknown as Record<string, unknown>}
          save={saveCurrencySettingsAction}
          disabled={!canEdit}
        />
      </div>
    </div>
  );
}
