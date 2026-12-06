import { hasPermission } from "@ecommerce/core/rbac";
import { getStoreDetails } from "@ecommerce/db/settings";
import { auth } from "@/lib/auth";
import { saveStoreDetailsAction } from "@/lib/admin-settings";
import { SettingsSectionForm, type SettingsField } from "../SettingsSectionForm";

const FIELDS: SettingsField[] = [
  { name: "businessName", label: "Store name", type: "text", help: "Shown on the storefront and invoices." },
  { name: "legalName", label: "Legal name", type: "text", help: "The registered business name, used on invoices." },
  { name: "logoUrl", label: "Logo URL", type: "url", help: "Leave blank until a logo asset is uploaded; the wordmark is used meanwhile." },
  { name: "faviconUrl", label: "Favicon URL", type: "url" },
  { name: "email", label: "Contact email", type: "email" },
  { name: "phone", label: "Phone", type: "text" },
  { name: "whatsapp", label: "WhatsApp number", type: "text", help: "Used by the PDP “Not sure?” line and the size guide." },
  { name: "address", label: "Business address", type: "textarea" },
  { name: "socialLinks.facebook", label: "Facebook URL", type: "url" },
  { name: "socialLinks.instagram", label: "Instagram URL", type: "url" },
  { name: "socialLinks.threads", label: "Threads URL", type: "url" },
  { name: "socialLinks.youtube", label: "YouTube URL", type: "url" },
  { name: "timezone", label: "Timezone", type: "select", options: [{ value: "Asia/Dhaka", label: "Asia/Dhaka (UTC+6)" }], help: "All times are stored in UTC and displayed in this timezone." },
  { name: "defaultLanguage", label: "Default language", type: "select", options: [{ value: "en", label: "English" }, { value: "bn", label: "Bengali (বাংলা)" }] },
];

export default async function StoreDetailsSettingsPage() {
  const session = await auth();
  const role = (session?.user as unknown as { role?: string } | undefined)?.role as never;
  const canEdit = hasPermission(role, "settings.edit");
  const details = await getStoreDetails();
  return (
    <div className="bg-white border border-[#E5E5E5] rounded-lg p-5">
      <h2 className="font-bold text-lg">Store details</h2>
      <p className="text-sm text-[var(--color-text-muted)] mt-1">Name, contact details, social links, timezone and default language.</p>
      <div className="mt-4">
        <SettingsSectionForm fields={FIELDS} initial={details as unknown as Record<string, unknown>} save={saveStoreDetailsAction} disabled={!canEdit} />
      </div>
    </div>
  );
}
