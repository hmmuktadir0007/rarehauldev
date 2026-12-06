import { hasPermission } from "@ecommerce/core/rbac";
import { getTaxSettings } from "@ecommerce/db/settings";
import { auth } from "@/lib/auth";
import { TaxSection } from "../SettingsForms";

export default async function TaxSettingsPage() {
  const session = await auth();
  const role = (session?.user as unknown as { role?: string } | undefined)?.role as never;
  const canEdit = hasPermission(role, "settings.edit");
  const tax = await getTaxSettings();
  return (
    <div className="bg-white border border-[#E5E5E5] rounded-lg p-5">
      <h2 className="font-bold text-lg">Taxes</h2>
      <p className="text-sm text-[var(--color-text-muted)] mt-1">VAT rate and whether prices include tax. Tax is shown on checkout and invoices.</p>
      <div className="mt-4">
        <TaxSection tax={tax} canEdit={canEdit} />
      </div>
    </div>
  );
}
