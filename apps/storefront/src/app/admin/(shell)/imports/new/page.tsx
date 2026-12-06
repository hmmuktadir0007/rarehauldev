import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { hasPermission } from "@ecommerce/core/rbac";
import ImportUploadForm from "./ImportUploadForm";

/** New import (spec §6.2) — upload form; parsing runs in the background. */
export default async function AdminImportNewPage() {
  const session = await auth();
  const role = (session?.user as unknown as { role?: string } | undefined)?.role;
  if (!session?.user) redirect("/admin/login");
  if (!role || !hasPermission(role as never, "imports.run")) {
    return (
      <div>
        <h1 className="text-2xl font-extrabold">New import</h1>
        <div className="bg-white border border-[#E5E5E5] rounded-lg p-5 mt-6 text-sm">
          <p>You do not have permission to run imports.</p>
        </div>
      </div>
    );
  }
  return (
    <div>
      <h1 className="text-2xl font-extrabold">New import</h1>
      <p className="text-[var(--color-text-muted)] mt-1 text-sm">Upload a CSV or XLSX file to create or update products in bulk.</p>
      <ImportUploadForm />
    </div>
  );
}
