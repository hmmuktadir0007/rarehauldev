import Link from "next/link";
import { notFound } from "next/navigation";
import { auth } from "@/lib/auth";
import { hasPermission } from "@ecommerce/core/rbac";
import { getSourceImportItemAction } from "@/lib/admin-source-imports";
import SourceItemReview from "./SourceItemReview";

/** Review-queue item detail (spec §8.3–§8.5). */
export default async function AdminSourceItemPage({ params }: { params: Promise<{ itemId: string }> }) {
  const { itemId } = await params;
  const session = await auth();
  const role = (session?.user as unknown as { role?: string } | undefined)?.role;
  if (!session?.user || !role || !hasPermission(role as never, "imports.review")) {
    return (
      <div>
        <h1 className="text-2xl font-extrabold">Review import</h1>
        <div className="bg-white border border-[#E5E5E5] rounded-lg p-5 mt-6 text-sm">
          <p>You do not have permission to view imports.</p>
        </div>
      </div>
    );
  }
  const result = await getSourceImportItemAction(itemId);
  if ("error" in result) notFound();
  const canRun = hasPermission(role as never, "imports.run");
  return (
    <div>
      <div>
        <Link href="/admin/imports/sources" className="text-sm underline text-[var(--color-text-muted)]">← Import sources</Link>
        <h1 className="text-2xl font-extrabold mt-1 break-words">{result.item.draft?.title ?? result.item.ref}</h1>
      </div>
      <div className="mt-6">
        <SourceItemReview
          initialItem={result.item}
          sizeCharts={result.sizeCharts}
          autoSyncPrices={result.autoSyncPrices}
          translationConnected={result.translationConnected}
          canRun={canRun}
          jobId={result.item.jobId}
        />
      </div>
    </div>
  );
}
