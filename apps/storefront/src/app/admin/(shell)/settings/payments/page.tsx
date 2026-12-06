import { hasPermission } from "@ecommerce/core/rbac";
import { getPaymentSettings } from "@ecommerce/db/settings";
import { auth } from "@/lib/auth";
import { PaymentsSection } from "../SettingsForms";

export default async function PaymentsSettingsPage() {
  const session = await auth();
  const role = (session?.user as unknown as { role?: string } | undefined)?.role as never;
  const canEditPayments = hasPermission(role, "settings.payments");
  const payment = await getPaymentSettings();
  return (
    <div className="bg-white border border-[#E5E5E5] rounded-lg p-5">
      <h2 className="font-bold text-lg">Payments</h2>
      <p className="text-sm text-[var(--color-text-muted)] mt-1">
        Credentials are encrypted at rest and never shown in full afterwards — only a masked preview. A gateway
        with no credentials runs in labelled sandbox simulation. Gateway credentials are Owner-only
        (settings.payments); other settings editors cannot see or change them.
      </p>
      <div className="mt-4">
        <PaymentsSection payment={payment} canEditPayments={canEditPayments} />
      </div>
    </div>
  );
}
