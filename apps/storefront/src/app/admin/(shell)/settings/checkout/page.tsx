import { hasPermission } from "@ecommerce/core/rbac";
import { getCheckoutSettings } from "@ecommerce/db/settings";
import { auth } from "@/lib/auth";
import { CheckoutSection } from "../SettingsForms";

export default async function CheckoutSettingsPage() {
  const session = await auth();
  const role = (session?.user as unknown as { role?: string } | undefined)?.role as never;
  const canEdit = hasPermission(role, "settings.edit");
  const checkout = await getCheckoutSettings();
  return (
    <div className="bg-white border border-[#E5E5E5] rounded-lg p-5">
      <h2 className="font-bold text-lg">Checkout</h2>
      <p className="text-sm text-[var(--color-text-muted)] mt-1">Guest checkout, required fields, order note, minimum order, maximum quantity per item and reservation expiry.</p>
      <div className="mt-4">
        <CheckoutSection checkout={checkout} canEdit={canEdit} />
      </div>
    </div>
  );
}
