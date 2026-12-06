import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { hasPermission } from "@ecommerce/core/rbac";
import ImageBatchForm from "./ImageBatchForm";

/** Batch image upload (spec §6.2) — files are matched to SKUs/handles,
 *  then confirmed on the job page. */
export default async function AdminImportImagesPage() {
  const session = await auth();
  const role = (session?.user as unknown as { role?: string } | undefined)?.role;
  if (!session?.user) redirect("/admin/login");
  if (!role || !hasPermission(role as never, "imports.run")) {
    return (
      <div>
        <h1 className="text-2xl font-extrabold">Batch images</h1>
        <div className="bg-white border border-[#E5E5E5] rounded-lg p-5 mt-6 text-sm">
          <p>You do not have permission to run imports.</p>
        </div>
      </div>
    );
  }
  return (
    <div>
      <h1 className="text-2xl font-extrabold">Batch images</h1>
      <p className="text-[var(--color-text-muted)] mt-1 text-sm">Upload many product images at once — they are matched by file name and attached after your review.</p>
      <ImageBatchForm />
    </div>
  );
}
