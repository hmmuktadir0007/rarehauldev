import Link from "next/link";
import { listAudit } from "@ecommerce/db/catalogue";

/** Audit log viewer (spec §4.3) — append-only, searchable by action,
 *  entity and user, timestamps in Asia/Dhaka. */
export default async function AdminAuditPage({
  searchParams,
}: {
  searchParams: Promise<{ action?: string; entity?: string; user?: string; page?: string }>;
}) {
  const { action = "", entity = "", user = "", page = "1" } = await searchParams;
  const { items, total, pages } = await listAudit({
    action: action || undefined,
    entity: entity || undefined,
    userId: user || undefined,
    page: Math.max(1, Number(page) || 1),
    pageSize: 50,
  }).catch(() => ({ items: [], total: 0, page: 1, pageSize: 50, pages: 1 }));

  const qs = (patch: Record<string, string>) => {
    const q = new URLSearchParams({ action, entity, user, page });
    for (const [k, v] of Object.entries(patch)) {
      if (v) q.set(k, v);
      else q.delete(k);
    }
    return `/admin/audit?${q.toString()}`;
  };

  return (
    <div>
      <h1 className="text-2xl font-extrabold">Audit Log</h1>
      <p className="text-[var(--color-text-muted)] mt-1">Append-only record of every create, update, publish, price and stock change. Times in Asia/Dhaka.</p>

      <form method="get" className="flex gap-3 mt-4 flex-wrap">
        <label htmlFor="audit-action" className="sr-only">Filter by action</label>
        <input id="audit-action" name="action" defaultValue={action} placeholder="Action, e.g. product.update"
          className="border border-[#E5E5E5] rounded-full px-4 py-2 bg-white flex-1 min-w-52" />
        <label htmlFor="audit-entity" className="sr-only">Filter by entity</label>
        <input id="audit-entity" name="entity" defaultValue={entity} placeholder="Entity, e.g. Product"
          className="border border-[#E5E5E5] rounded-full px-4 py-2 bg-white flex-1 min-w-40" />
        <label htmlFor="audit-user" className="sr-only">Filter by user ID</label>
        <input id="audit-user" name="user" defaultValue={user} placeholder="User ID"
          className="border border-[#E5E5E5] rounded-full px-4 py-2 bg-white flex-1 min-w-40" />
        <button type="submit" className="btn btn--secondary !py-2">Filter</button>
        {(action || entity || user) && <Link href="/admin/audit" className="btn btn--secondary !py-2">Clear</Link>}
      </form>

      {items.length === 0 ? (
        <div className="bg-white border border-[#E5E5E5] rounded-lg p-10 mt-6 text-center">
          <p className="font-semibold text-lg">No audit entries found</p>
          <p className="text-[var(--color-text-muted)] mt-1">Try a different filter — entries appear here as soon as catalogue changes are made.</p>
        </div>
      ) : (
        <div className="bg-white border border-[#E5E5E5] rounded-lg mt-6 overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-[#E5E5E5] text-left text-[var(--color-text-muted)]">
                <th className="p-3">Time</th><th className="p-3">Action</th><th className="p-3">Entity</th><th className="p-3">User</th><th className="p-3">Change</th>
              </tr>
            </thead>
            <tbody>
              {items.map((e) => (
                <tr key={e.id} className="border-b border-[#E5E5E5] last:border-0 align-top">
                  <td className="p-3 whitespace-nowrap">
                    {new Date(e.createdAt).toLocaleString("en-GB", { timeZone: "Asia/Dhaka", dateStyle: "medium", timeStyle: "short" })}
                  </td>
                  <td className="p-3 font-mono text-xs">{e.action}</td>
                  <td className="p-3">{e.entity} <span className="block text-[var(--color-text-muted)] font-mono text-xs">{e.entityId}</span></td>
                  <td className="p-3">{e.user?.name ?? e.user?.email ?? e.userId}</td>
                  <td className="p-3 font-mono text-xs whitespace-pre-wrap break-all">
                    {summarise(e.before as Record<string, unknown> | null, e.after as Record<string, unknown> | null)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="text-sm text-[var(--color-text-muted)] mt-3">
        {items.length} of {total} entries{pages > 1 ? ` · page ${page} of ${pages}` : ""}.
      </p>
      {pages > 1 && (
        <div className="flex gap-2 mt-2">
          {Number(page) > 1 && <Link href={qs({ page: String(Number(page) - 1) })} className="btn btn--secondary !py-1.5">← Previous</Link>}
          {Number(page) < pages && <Link href={qs({ page: String(Number(page) + 1) })} className="btn btn--secondary !py-1.5">Next →</Link>}
        </div>
      )}
    </div>
  );
}

function summarise(before: Record<string, unknown> | null, after: Record<string, unknown> | null): string {
  if (!before && !after) return "—";
  if (!before) return `→ ${JSON.stringify(after)}`;
  if (!after) return `${JSON.stringify(before)} → (deleted)`;
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])];
  const changed = keys.filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]));
  if (changed.length === 0) return "—";
  return changed.map((k) => `${k}: ${short(before[k])} → ${short(after[k])}`).join("\n");
}

function short(v: unknown): string {
  // A key can exist on only one side of a change (e.g. product.delete
  // writes before={title, status} and after={isDeleted: true}), so
  // v may be undefined — JSON.stringify(undefined) is undefined, not
  // a string, and reading .length on it crashed the page.
  if (v === undefined) return "—";
  const s = JSON.stringify(v) ?? "—";
  return s.length > 60 ? s.slice(0, 60) + "…" : s;
}
