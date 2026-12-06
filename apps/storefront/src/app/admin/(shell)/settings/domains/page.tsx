import { hasPermission } from "@ecommerce/core/rbac";
import { getDomainsSettings } from "@ecommerce/db/settings";
import { listRedirects } from "@ecommerce/db/legal";
import { auth } from "@/lib/auth";
import { saveDomainsSettingsAction } from "@/lib/admin-settings";
import { SettingsSectionForm, type SettingsField } from "../SettingsSectionForm";
import { RedirectsManager } from "./DomainsClient";

const FIELDS: SettingsField[] = [
  { name: "primaryDomain", label: "Primary domain", type: "text", help: "The canonical storefront domain. DNS and deployment are outside the app — changing this only changes what the store reports as canonical." },
  { name: "httpsEnforced", label: "Enforce HTTPS", type: "checkbox", help: "When on, the storefront redirects http to https (production). Local development stays on http." },
];

export default async function DomainsSettingsPage() {
  const session = await auth();
  const role = (session?.user as unknown as { role?: string } | undefined)?.role as never;
  const canEdit = hasPermission(role, "settings.edit");
  const [settings, redirects] = await Promise.all([getDomainsSettings(), listRedirects()]);
  return (
    <div className="space-y-6">
      <div className="bg-white border border-[#E5E5E5] rounded-lg p-5">
        <h2 className="font-bold text-lg">Domains</h2>
        <div className="mt-4">
          <SettingsSectionForm fields={FIELDS} initial={settings as unknown as Record<string, unknown>} save={saveDomainsSettingsAction} disabled={!canEdit} />
        </div>
      </div>
      <div className="bg-white border border-[#E5E5E5] rounded-lg p-5">
        <h2 className="font-bold text-lg">301 redirects</h2>
        <div className="mt-4">
          <RedirectsManager redirects={redirects} canEdit={canEdit} />
        </div>
      </div>
    </div>
  );
}
