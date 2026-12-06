import Link from "next/link";
import { hasPermission } from "@ecommerce/core/rbac";
import { LEGAL_PAGE_KEYS, LEGAL_PAGE_TITLES, getLegalPage, listLegalPageVersions, type LegalPageKey } from "@ecommerce/db/legal";
import { auth } from "@/lib/auth";
import { LegalPageEditor } from "./LegalClient";

export default async function LegalSettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string }>;
}) {
  const { page = "privacy" } = await searchParams;
  const key: LegalPageKey = (LEGAL_PAGE_KEYS as readonly string[]).includes(page) ? (page as LegalPageKey) : "privacy";
  const session = await auth();
  const role = (session?.user as unknown as { role?: string } | undefined)?.role as never;
  const canEdit = hasPermission(role, "settings.edit");
  const [pageData, versions] = await Promise.all([getLegalPage(key), listLegalPageVersions(key)]);
  return (
    <div className="bg-white border border-[#E5E5E5] rounded-lg p-5">
      <h2 className="font-bold text-lg">Legal pages</h2>
      <p className="text-sm text-[var(--color-text-muted)] mt-1">Rich text with version history. Every save creates a new version; restoring writes the old content back as a new version, never rewriting history.</p>
      <div className="flex gap-2 mt-4 flex-wrap" role="tablist" aria-label="Legal pages">
        {LEGAL_PAGE_KEYS.map((k) => (
          <Link
            key={k}
            href={`/admin/settings/legal?page=${k}`}
            role="tab"
            aria-selected={k === key}
            className={`px-3 py-1.5 rounded-full border text-sm ${k === key ? "bg-[#111] text-white border-[#111]" : "border-[#E5E5E5]"}`}
          >
            {LEGAL_PAGE_TITLES[k]}
          </Link>
        ))}
      </div>
      <div className="mt-5">
        <LegalPageEditor pageKey={key} title={pageData.title} bodyHtml={pageData.bodyHtml} version={pageData.version} versions={versions} canEdit={canEdit} />
      </div>
    </div>
  );
}
