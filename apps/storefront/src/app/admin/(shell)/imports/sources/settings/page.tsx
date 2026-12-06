import Link from "next/link";
import { auth } from "@/lib/auth";
import { hasPermission } from "@ecommerce/core/rbac";
import {
  getImportSettingsAction,
  getSourceCredentialStatusesAction,
} from "@/lib/admin-source-imports";
import SourceSettingsForm from "./SourceSettingsForm";

/** Import sources settings (spec §8.4/§13). */
export default async function AdminSourceSettingsPage() {
  const session = await auth();
  const role = (session?.user as unknown as { role?: string } | undefined)?.role;
  if (!session?.user || !role || !hasPermission(role as never, "settings.view")) {
    return (
      <div>
        <h1 className="text-2xl font-extrabold">Import sources settings</h1>
        <div className="bg-white border border-[#E5E5E5] rounded-lg p-5 mt-6 text-sm">
          <p>You do not have permission to view settings.</p>
        </div>
      </div>
    );
  }
  const [settingsResult, credResult] = await Promise.all([
    getImportSettingsAction(),
    getSourceCredentialStatusesAction(),
  ]);
  if ("error" in settingsResult) {
    return (
      <div>
        <h1 className="text-2xl font-extrabold">Import sources settings</h1>
        <div role="alert" className="bg-[#D30005]/5 border border-[#D30005] rounded p-3 mt-6 text-sm">{settingsResult.error}</div>
      </div>
    );
  }
  const credentials = "statuses" in credResult ? credResult.statuses : [];
  const canEditPricing = hasPermission(role as never, "settings.edit");
  const canEditCredentials = hasPermission(role as never, "settings.payments");
  return (
    <div>
      <Link href="/admin/imports/sources" className="text-sm underline text-[var(--color-text-muted)]">← Import sources</Link>
      <h1 className="text-2xl font-extrabold mt-1">Import sources settings</h1>
      <div className="mt-6">
        <SourceSettingsForm
          initialSettings={settingsResult.settings}
          initialCredentials={credentials}
          canEditPricing={canEditPricing}
          canEditCredentials={canEditCredentials}
        />
      </div>
    </div>
  );
}
