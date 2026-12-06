import Link from "next/link";
import { hasPermission } from "@ecommerce/core/rbac";
import { getBackupsSettings } from "@ecommerce/db/settings";
import { auth } from "@/lib/auth";
import { saveBackupsSettingsAction } from "@/lib/admin-settings";
import { SettingsSectionForm, type SettingsField } from "../SettingsSectionForm";

const FIELDS: SettingsField[] = [
  { name: "schedule", label: "Backup schedule", type: "text", help: "Backups run OUTSIDE the app (pg_dump on a schedule, e.g. a VPS cron). This records the schedule so staff can see it here." },
  { name: "retentionDays", label: "Backup retention (days)", type: "number", min: 1, max: 365 },
];

export default async function BackupsSettingsPage() {
  const session = await auth();
  const role = (session?.user as unknown as { role?: string } | undefined)?.role as never;
  const canEdit = hasPermission(role, "settings.edit");
  const settings = await getBackupsSettings();
  return (
    <div className="space-y-6">
      <div className="bg-white border border-[#E5E5E5] rounded-lg p-5">
        <h2 className="font-bold text-lg">Backups &amp; audit</h2>
        <p className="text-sm text-[var(--color-text-muted)] mt-1">
          Backups themselves run outside the app. The documented procedure is in the README (pg_dump nightly,
          verify by restoring to a scratch database, keep 30 days). This page records the schedule that is
          actually configured.
        </p>
        <div className="mt-4">
          <SettingsSectionForm fields={FIELDS} initial={settings as unknown as Record<string, unknown>} save={saveBackupsSettingsAction} disabled={!canEdit} />
        </div>
      </div>
      <div className="bg-white border border-[#E5E5E5] rounded-lg p-5">
        <h2 className="font-bold text-lg">Audit log</h2>
        <p className="text-sm text-[var(--color-text-muted)] mt-1">
          Every create, update, delete, publish, import, price change, stock adjustment, refund, theme publish
          and settings change is logged with user, time (Asia/Dhaka), action, entity and before/after values.
          Logs are searchable and cannot be edited or deleted from the UI.
        </p>
        <Link href="/admin/audit" className="btn btn--secondary mt-4 inline-block">Open the audit log</Link>
      </div>
    </div>
  );
}
