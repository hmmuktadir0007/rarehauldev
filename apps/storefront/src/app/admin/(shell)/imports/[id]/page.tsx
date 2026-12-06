import Link from "next/link";
import { notFound } from "next/navigation";
import { auth } from "@/lib/auth";
import { hasPermission } from "@ecommerce/core/rbac";
import { getImportJobAction } from "@/lib/admin-imports";
import ImportJobDetail from "./ImportJobDetail";

/** Import job detail (spec §6.2) — preview / commit / report / rollback. */
export default async function AdminImportJobPage({ params }: { params: Promise<{ id: string }> }) {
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
  const result = await getImportJobAction(id);
  if ("error" in result) notFound();
  const job = result.job;
  return (
    <div>
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <div>
          <Link href="/admin/imports" className="text-sm underline text-[var(--color-text-muted)]">← All imports</Link>
          <h1 className="text-2xl font-extrabold break-all">{job.fileName}</h1>
        </div>
      </div>
      <ImportJobDetail initialJob={job} />
    </div>
  );
}
