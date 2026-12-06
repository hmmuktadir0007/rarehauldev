import Link from "next/link";
import { auth } from "@/lib/auth";
import { hasPermission } from "@ecommerce/core/rbac";
import { listAttributeMappingsAction } from "@/lib/admin-source-imports";
import MappingsEditor from "./MappingsEditor";

/** Attribute mapping dictionary (spec §8.5). */
export default async function AdminMappingsPage({
  searchParams,
}: {
  searchParams: Promise<{ adapter?: string; attribute?: string; value?: string }>;
}) {
  const params = await searchParams;
  const session = await auth();
  const role = (session?.user as unknown as { role?: string } | undefined)?.role;
  if (!session?.user || !role || !hasPermission(role as never, "imports.review")) {
    return (
      <div>
        <h1 className="text-2xl font-extrabold">Mapping dictionary</h1>
        <div className="bg-white border border-[#E5E5E5] rounded-lg p-5 mt-6 text-sm">
          <p>You do not have permission to view imports.</p>
        </div>
      </div>
    );
  }
  const result = await listAttributeMappingsAction();
  const mappings = "mappings" in result ? result.mappings : [];
  const canRun = hasPermission(role as never, "imports.run");
  return (
    <div>
      <Link href="/admin/imports/sources" className="text-sm underline text-[var(--color-text-muted)]">← Import sources</Link>
      <h1 className="text-2xl font-extrabold mt-1">Mapping dictionary</h1>
      <div className="mt-6">
        <MappingsEditor
          initialMappings={mappings}
          prefill={{
            adapterId: params.adapter ?? "",
            sourceAttribute: params.attribute ?? "",
            sourceValue: params.value ?? "",
          }}
          canRun={canRun}
        />
      </div>
    </div>
  );
}
