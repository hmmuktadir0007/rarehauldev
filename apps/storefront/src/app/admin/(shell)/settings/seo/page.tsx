import { hasPermission } from "@ecommerce/core/rbac";
import { getSeoSettings } from "@ecommerce/db/settings";
import { auth } from "@/lib/auth";
import { saveSeoSettingsAction } from "@/lib/admin-settings";
import { SettingsSectionForm, type SettingsField } from "../SettingsSectionForm";

const FIELDS: SettingsField[] = [
  { name: "defaultMetaTitle", label: "Default meta title", type: "text", help: "Used when a product, collection or page has no SEO title of its own (max 70 characters)." },
  { name: "defaultMetaDescription", label: "Default meta description", type: "textarea", help: "Max 160 characters." },
  { name: "searchConsoleVerification", label: "Google Search Console verification", type: "text", help: "The content of the google-site-verification meta tag, without the tag itself." },
  { name: "analyticsId", label: "Analytics ID (GA4 or equivalent)", type: "text", help: "Leave blank to disable analytics tracking." },
  { name: "trackingPixels", label: "Tracking pixels (optional, one URL per line)", type: "lines", help: "Only allow-listed analytics/pixel domains are loaded; anything else is blocked by the Content Security Policy." },
];

export default async function SeoSettingsPage() {
  const session = await auth();
  const role = (session?.user as unknown as { role?: string } | undefined)?.role as never;
  const canEdit = hasPermission(role, "settings.edit");
  const settings = await getSeoSettings();
  return (
    <div className="bg-white border border-[#E5E5E5] rounded-lg p-5">
      <h2 className="font-bold text-lg">SEO &amp; analytics</h2>
      <p className="text-sm text-[var(--color-text-muted)] mt-1">Default meta tags, verification and analytics. Per-product SEO is edited on the product itself.</p>
      <div className="mt-4">
        <SettingsSectionForm fields={FIELDS} initial={settings as unknown as Record<string, unknown>} save={saveSeoSettingsAction} disabled={!canEdit} />
      </div>
    </div>
  );
}
