import Link from "next/link";
import { notFound } from "next/navigation";
import { auth } from "@/lib/auth";
import { hasPermission } from "@ecommerce/core/rbac";
import { getSourceImportJobAction } from "@/lib/admin-source-imports";
import SourceJobDetail from "./SourceJobDetail";

/** Source-import job detail (spec §8.3/§8.6) — progress + report + items. */
export default async function AdminSourceJobPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await auth();
  const role = (session?.user as unknown as { role?: string } | undefined)?.role;
  if (!session?.user || !role || !hasPermission(role as never, "imports.review")) {
    return (
      <div>
        <h1 className="text-2xl font-extrabold">Import job</h1>
        <div className="bg-white border border-[#E5E5E5] rounded-lg p-5 mt-6 text-sm">
          <p>You do not have permission to view imports.</p>
        </div>
      </div>
    );
  }
  const result = await getSourceImportJobAction(id);
  if ("error" in result) notFound();
  const canRun = hasPermission(role as never, "imports.run");
  return (
    <div>
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <div>
          <Link href="/admin/imports/sources" className="text-sm underline text-[var(--color-text-muted)]">← Import sources</Link>
          <h1 className="text-2xl font-extrabold">Source import job</h1>
        </div>
      </div>
      <div className="mt-6">
        <SourceJobDetail initial={result} canRun={canRun} />
      </div>
    </div>
  );
}
