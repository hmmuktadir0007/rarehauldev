import Link from "next/link";
import { auth } from "@/lib/auth";
import { hasPermission } from "@ecommerce/core/rbac";
import {
  getImportSettingsAction,
  getSourceCredentialStatusesAction,
} from "@/lib/admin-source-imports";
import NewSourceImportForm from "./NewSourceImportForm";

/** Start a source import (spec §8.3). */
export default async function NewSourceImportPage() {
  const session = await auth();
  const role = (session?.user as unknown as { role?: string } | undefined)?.role;
  if (!session?.user || !role || !hasPermission(role as never, "imports.run")) {
    return (
      <div>
        <h1 className="text-2xl font-extrabold">New source import</h1>
        <div className="bg-white border border-[#E5E5E5] rounded-lg p-5 mt-6 text-sm">
          <p>You do not have permission to run imports. Ask an admin for the Catalogue Manager role.</p>
        </div>
      </div>
    );
  }
  const [settingsResult, credResult] = await Promise.all([
    getImportSettingsAction(),
    getSourceCredentialStatusesAction(),
  ]);
  const defaultAdapter = "settings" in settingsResult ? settingsResult.settings.defaultAdapter : "manual-paste";
  const credentialStatuses = "statuses" in credResult ? credResult.statuses : [];
  return (
    <div>
      <Link href="/admin/imports/sources" className="text-sm underline text-[var(--color-text-muted)]">← Import sources</Link>
      <h1 className="text-2xl font-extrabold mt-1">New source import</h1>
      <NewSourceImportForm defaultAdapter={defaultAdapter} credentialStatuses={credentialStatuses} />
    </div>
  );
}
