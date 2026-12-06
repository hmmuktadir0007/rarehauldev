"use client";
/** Minimal customer-group management (Phase 8, spec §11): create /
 *  rename / deactivate groups. Assignment happens on the customer
 *  detail page. */
import { useState } from "react";
import { saveCustomerGroupAction, setCustomerGroupActiveAction } from "@/lib/admin-settings";
import type { CustomerGroupView } from "@ecommerce/db/customer-groups";

export function CustomerGroupsManager({ groups }: { groups: CustomerGroupView[] }) {
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [editing, setEditing] = useState<Record<string, { name: string; description: string }>>({});

  async function run(fn: () => Promise<{ ok: boolean; errors?: string[]; message?: string }>) {
    setBusy(true);
    setMessage(null);
    setError(null);
    const result = await fn();
    setBusy(false);
    if (result.ok) setMessage(result.message ?? "Saved");
    else setError(result.errors?.join(" ") ?? "Save failed.");
  }

  return (
    <div>
      {groups.length === 0 ? (
        <p className="text-sm text-[var(--color-text-muted)]">No groups yet — the “all customers” discount condition works without any group.</p>
      ) : (
        <ul className="space-y-3">
          {groups.map((g) => {
            const edit = editing[g.id];
            return (
              <li key={g.id} className="border border-[#E5E5E5] rounded p-3 text-sm">
                <div className="flex items-center justify-between gap-3 flex-wrap">
                  <span>
                    <span className="font-semibold">{g.name}</span>{" "}
                    {!g.isActive && <span className="text-xs bg-[#F5F5F5] rounded-full px-2 py-0.5">Deactivated</span>}
                    <span className="text-[var(--color-text-muted)]"> — {g.customerCount} customer{g.customerCount === 1 ? "" : "s"}</span>
                    {g.description && <span className="text-[var(--color-text-muted)]"> · {g.description}</span>}
                  </span>
                  <span className="flex gap-2">
                    <button type="button" disabled={busy} className="btn btn--secondary !py-1 !px-3" onClick={() => setEditing((e) => ({ ...e, [g.id]: { name: g.name, description: g.description ?? "" } }))}>Edit</button>
                    <button type="button" disabled={busy} className="btn btn--secondary !py-1 !px-3" onClick={() => run(() => setCustomerGroupActiveAction(g.id, !g.isActive))}>
                      {g.isActive ? "Deactivate" : "Activate"}
                    </button>
                  </span>
                </div>
                {edit && (
                  <form
                    className="mt-3 flex gap-2 flex-wrap"
                    onSubmit={async (e) => {
                      e.preventDefault();
                      await run(() => saveCustomerGroupAction(g.id, { name: edit.name, description: edit.description || null }));
                      setEditing((prev) => {
                        const next = { ...prev };
                        delete next[g.id];
                        return next;
                      });
                    }}
                  >
                    <label className="sr-only" htmlFor={`grp-name-${g.id}`}>Group name</label>
                    <input id={`grp-name-${g.id}`} value={edit.name} onChange={(e) => setEditing((prev) => ({ ...prev, [g.id]: { ...edit, name: e.target.value } }))} className="border border-[#E5E5E5] rounded px-3 py-2 bg-white" />
                    <label className="sr-only" htmlFor={`grp-desc-${g.id}`}>Description</label>
                    <input id={`grp-desc-${g.id}`} value={edit.description} placeholder="Description" onChange={(e) => setEditing((prev) => ({ ...prev, [g.id]: { ...edit, description: e.target.value } }))} className="border border-[#E5E5E5] rounded px-3 py-2 bg-white flex-1" />
                    <button type="submit" disabled={busy} className="btn !py-2">Save</button>
                  </form>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {message && <p role="status" className="text-sm text-[#007D48] mt-3">{message}</p>}
      {error && <p role="alert" className="text-sm text-[#D30005] mt-3">{error}</p>}
      <form
        className="mt-4 flex gap-2 flex-wrap"
        onSubmit={async (e) => {
          e.preventDefault();
          await run(() => saveCustomerGroupAction(null, { name, description: description || null }));
          setName("");
          setDescription("");
        }}
      >
        <label className="sr-only" htmlFor="grp-new-name">Group name</label>
        <input id="grp-new-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="New group name" required className="border border-[#E5E5E5] rounded px-3 py-2 bg-white" />
        <label className="sr-only" htmlFor="grp-new-desc">Description</label>
        <input id="grp-new-desc" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Description (optional)" className="border border-[#E5E5E5] rounded px-3 py-2 bg-white flex-1" />
        <button type="submit" disabled={busy} className="btn !py-2">Add group</button>
      </form>
    </div>
  );
}
