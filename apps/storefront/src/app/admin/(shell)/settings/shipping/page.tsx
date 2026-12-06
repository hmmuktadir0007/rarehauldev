import { hasPermission } from "@ecommerce/core/rbac";
import { getAllShippingZones } from "@ecommerce/db/settings";
import { auth } from "@/lib/auth";
import { ShippingSection } from "../SettingsForms";

export default async function ShippingSettingsPage() {
  const session = await auth();
  const role = (session?.user as unknown as { role?: string } | undefined)?.role as never;
  const canEdit = hasPermission(role, "settings.edit");
  const zones = await getAllShippingZones();
  return (
    <div className="bg-white border border-[#E5E5E5] rounded-lg p-5">
      <h2 className="font-bold text-lg">Shipping &amp; delivery</h2>
      <p className="text-sm text-[var(--color-text-muted)] mt-1">Zones and rates. Amounts are in taka (৳); the checkout quotes them live from these rates. Weight-based rates use the variant weight in grams.</p>
      <div className="mt-4">
        <ShippingSection zones={zones} canEdit={canEdit} />
      </div>
    </div>
  );
}
