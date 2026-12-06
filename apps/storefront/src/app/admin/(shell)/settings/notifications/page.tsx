import Link from "next/link";
import { hasPermission } from "@ecommerce/core/rbac";
import { getNotificationSettings } from "@ecommerce/db/settings";
import { listNotificationTemplates } from "@ecommerce/db/themes";
import { auth } from "@/lib/auth";
import { NotificationSettingsSection, TemplateTestRender } from "../SettingsForms";

export default async function NotificationsSettingsPage() {
  const session = await auth();
  const role = (session?.user as unknown as { role?: string } | undefined)?.role as never;
  const canEdit = hasPermission(role, "settings.edit");
  const [notifications, templates] = await Promise.all([
    getNotificationSettings(),
    listNotificationTemplates().catch(() => []),
  ]);
  return (
    <div className="bg-white border border-[#E5E5E5] rounded-lg p-5">
      <h2 className="font-bold text-lg">Notifications</h2>
      <p className="text-sm text-[var(--color-text-muted)] mt-1">
        Sender details and admin alert recipients. Email/SMS sending is not connected yet — templates render
        and are logged as not sent, never faked as sent.
      </p>
      <div className="mt-4">
        <NotificationSettingsSection settings={notifications} canEdit={canEdit} />
      </div>
      <h3 className="font-bold mt-6">Templates</h3>
      <p className="text-sm text-[var(--color-text-muted)] mt-1">
        Order placed, payment confirmed, shipped, delivered, cancelled and refunded (email + SMS), plus the
        low-stock alert. Edit the Liquid in{" "}
        <Link href="/admin/online-store/notifications" className="underline">Online Store → Notifications</Link>.
      </p>
      <ul className="mt-3 space-y-3">
        {templates.map((tpl) => (
          <li key={tpl.key} className="border border-[#E5E5E5] rounded p-3 text-sm">
            <span className="font-semibold">{tpl.key}</span>{" "}
            <span className="text-[var(--color-text-muted)]">({tpl.channel}{tpl.subject ? ` — ${tpl.subject}` : ""})</span>
            <TemplateTestRender templateKey={tpl.key} />
          </li>
        ))}
        {templates.length === 0 && (
          <li className="text-sm text-[var(--color-text-muted)]">No templates yet — they are seeded when the first order notification is triggered.</li>
        )}
      </ul>
    </div>
  );
}
