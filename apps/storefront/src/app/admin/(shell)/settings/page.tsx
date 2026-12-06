import Link from "next/link";
import { hasPermission } from "@ecommerce/core/rbac";
import {
  getAllShippingZones,
  getCheckoutSettings,
  getNotificationSettings,
  getPaymentSettings,
  getTaxSettings,
} from "@ecommerce/db/settings";
import { listNotificationTemplates } from "@ecommerce/db/themes";
import { auth } from "@/lib/auth";
import { actor } from "@/lib/admin-actions";
import {
  CheckoutSection,
  NotificationSettingsSection,
  PaymentsSection,
  ShippingSection,
  TaxSection,
  TemplateTestRender,
} from "./SettingsForms";

/**
 * Settings (spec §13) — Phase 6 owns these five editable sections:
 * Payments, Shipping, Taxes, Checkout, Notifications. Everything
 * else on this page stays read-only until Phase 8.
 */
export default async function AdminSettingsPage() {
  const gate = await actor("settings.view");
  if ("error" in gate) {
    return (
      <div>
        <h1 className="text-2xl font-extrabold">Settings</h1>
        <p role="alert" className="mt-4 text-[#D30005]">{gate.error.errors?.join(" ") ?? "You do not have permission to view settings."}</p>
      </div>
    );
  }
  const session = await auth();
  const role = (session?.user as unknown as { role?: string } | undefined)?.role as never;
  const canEdit = hasPermission(role, "settings.edit");
  const canEditPayments = hasPermission(role, "settings.payments");

  const [payment, zones, tax, checkout, notifications, templates] = await Promise.all([
    getPaymentSettings(),
    getAllShippingZones(),
    getTaxSettings(),
    getCheckoutSettings(),
    getNotificationSettings(),
    listNotificationTemplates().catch(() => []),
  ]);

  return (
    <div>
      <h1 className="text-2xl font-extrabold">Settings</h1>
      <p className="text-[#757575] mt-1">
        Every settings change is validated, confirmed and written to the audit log. Other sections (store details, locations, staff, discounts, legal pages, domains) arrive with the full settings panel in Phase 8.
      </p>

      <div className="bg-white border border-[#E5E5E5] rounded-lg p-5 mt-6">
        <h2 className="font-bold">Payments</h2>
        <p className="text-sm text-[#757575] mt-1">
          Credentials are encrypted at rest and never shown in full afterwards — only a masked preview. A gateway with no credentials runs in labelled sandbox simulation.
        </p>
        <div className="mt-4">
          <PaymentsSection payment={payment} canEditPayments={canEditPayments} />
        </div>
      </div>

      <div className="bg-white border border-[#E5E5E5] rounded-lg p-5 mt-6">
        <h2 className="font-bold">Shipping &amp; delivery</h2>
        <p className="text-sm text-[#757575] mt-1">Zones and rates. Amounts are in taka (৳); the checkout quotes them live from these rates.</p>
        <div className="mt-4">
          <ShippingSection zones={zones} canEdit={canEdit} />
        </div>
      </div>

      <div className="bg-white border border-[#E5E5E5] rounded-lg p-5 mt-6">
        <h2 className="font-bold">Taxes</h2>
        <div className="mt-4">
          <TaxSection tax={tax} canEdit={canEdit} />
        </div>
      </div>

      <div className="bg-white border border-[#E5E5E5] rounded-lg p-5 mt-6">
        <h2 className="font-bold">Checkout</h2>
        <div className="mt-4">
          <CheckoutSection checkout={checkout} canEdit={canEdit} />
        </div>
      </div>

      <div className="bg-white border border-[#E5E5E5] rounded-lg p-5 mt-6">
        <h2 className="font-bold">Notifications</h2>
        <div className="mt-4">
          <NotificationSettingsSection settings={notifications} canEdit={canEdit} />
        </div>
        <h3 className="font-bold mt-6">Templates</h3>
        <p className="text-sm text-[#757575] mt-1">
          Order placed, payment confirmed, shipped, delivered, cancelled and refunded (email + SMS), plus the low-stock alert. Edit the Liquid in{" "}
          <Link href="/admin/online-store/notifications" className="underline">Online Store → Notifications</Link>.
        </p>
        <ul className="mt-3 space-y-3">
          {templates.map((tpl) => (
            <li key={tpl.key} className="border border-[#E5E5E5] rounded p-3 text-sm">
              <span className="font-semibold">{tpl.key}</span>{" "}
              <span className="text-[#757575]">({tpl.channel}{tpl.subject ? ` — ${tpl.subject}` : ""})</span>
              <TemplateTestRender templateKey={tpl.key} />
            </li>
          ))}
          {templates.length === 0 && (
            <li className="text-sm text-[#757575]">No templates yet — they are seeded when the first order notification is triggered.</li>
          )}
        </ul>
      </div>
    </div>
  );
}
