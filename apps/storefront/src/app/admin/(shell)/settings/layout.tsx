import Link from "next/link";
import { actor } from "@/lib/admin-actions";

/**
 * Settings sub-menu (spec §13): every section is its own page with a
 * left sub-menu. The old single-page settings view now redirects to
 * the Store details section.
 */
const SECTIONS: Array<{ href: string; label: string }> = [
  { href: "/admin/settings/store", label: "Store details" },
  { href: "/admin/settings/currency", label: "Currency & formats" },
  { href: "/admin/settings/locations", label: "Locations" },
  { href: "/admin/settings/shipping", label: "Shipping & delivery" },
  { href: "/admin/settings/taxes", label: "Taxes" },
  { href: "/admin/settings/payments", label: "Payments" },
  { href: "/admin/settings/checkout", label: "Checkout" },
  { href: "/admin/settings/notifications", label: "Notifications" },
  { href: "/admin/settings/staff", label: "Staff & permissions" },
  { href: "/admin/settings/catalogue", label: "Products & catalogue" },
  { href: "/admin/settings/size-charts", label: "Size charts" },
  { href: "/admin/settings/import-sources", label: "Import sources" },
  { href: "/admin/settings/online-store", label: "Online Store" },
  { href: "/admin/settings/legal", label: "Legal pages" },
  { href: "/admin/settings/seo", label: "SEO & analytics" },
  { href: "/admin/settings/domains", label: "Domains" },
  { href: "/admin/settings/data", label: "Data & privacy" },
  { href: "/admin/settings/backups", label: "Backups & audit" },
  { href: "/admin/settings/security", label: "Security" },
  { href: "/admin/settings/mcp", label: "MCP server" },
];

export default async function SettingsLayout({ children }: { children: React.ReactNode }) {
  const gate = await actor("settings.view");
  if ("error" in gate) {
    return (
      <div>
        <h1 className="text-2xl font-extrabold">Settings</h1>
        <p role="alert" className="mt-4 text-[#D30005]">{gate.error.errors?.join(" ") ?? "You do not have permission to view settings."}</p>
      </div>
    );
  }
  return (
    <div>
      <h1 className="text-2xl font-extrabold">Settings</h1>
      <p className="text-[var(--color-text-muted)] mt-1">Every settings change is validated, confirmed and written to the audit log.</p>
      <div className="flex gap-6 mt-6 items-start">
        <nav aria-label="Settings sections" className="w-56 shrink-0 bg-white border border-[#E5E5E5] rounded-lg p-3 sticky top-20">
          <ul className="space-y-1 text-[15px]">
            {SECTIONS.map((s) => (
              <li key={s.href}>
                <Link href={s.href} className="block px-3 py-2 rounded hover:bg-[#F5F5F5]">{s.label}</Link>
              </li>
            ))}
          </ul>
        </nav>
        <div className="flex-1 min-w-0">{children}</div>
      </div>
    </div>
  );
}
