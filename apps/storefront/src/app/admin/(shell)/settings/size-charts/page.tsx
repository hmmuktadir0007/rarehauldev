import Link from "next/link";
import { hasPermission } from "@ecommerce/core/rbac";
import { getSizeChartSettings } from "@ecommerce/db/settings";
import { auth } from "@/lib/auth";
import { saveSizeChartSettingsAction } from "@/lib/admin-settings";
import { SettingsSectionForm, type SettingsField } from "../SettingsSectionForm";

const FIELDS: SettingsField[] = [
  { name: "defaultUnit", label: "Default unit", type: "select", options: [
    { value: "cm", label: "Centimetres (cm)" },
    { value: "in", label: "Inches (in)" },
  ], help: "Charts always store centimetres; this is the unit the editor and PDP start from." },
  { name: "defaultHowToMeasure", label: "Default “how to measure” text", type: "textarea", help: "Used as the starting text for new size charts." },
  { name: "showFitGuide", label: "Show the Fit guide tab on the PDP", type: "checkbox" },
  { name: "contactChannel", label: "“Not sure?” contact channel", type: "select", options: [
    { value: "whatsapp", label: "WhatsApp" },
    { value: "email", label: "Email" },
    { value: "phone", label: "Phone" },
  ] },
];

export default async function SizeChartSettingsPage() {
  const session = await auth();
  const role = (session?.user as unknown as { role?: string } | undefined)?.role as never;
  const canEdit = hasPermission(role, "settings.edit");
  const settings = await getSizeChartSettings();
  return (
    <div className="bg-white border border-[#E5E5E5] rounded-lg p-5">
      <h2 className="font-bold text-lg">Size charts</h2>
      <p className="text-sm text-[var(--color-text-muted)] mt-1">
        Defaults for new charts. Manage the charts themselves in{" "}
        <Link href="/admin/size-charts" className="underline">Size Charts</Link>.
      </p>
      <div className="mt-4">
        <SettingsSectionForm fields={FIELDS} initial={settings as unknown as Record<string, unknown>} save={saveSizeChartSettingsAction} disabled={!canEdit} />
      </div>
    </div>
  );
}
