"use client";
/** 301 redirects table (spec §13 Domains). */
import { useState } from "react";
import { createRedirectAction, deleteRedirectAction, setRedirectActiveAction } from "@/lib/admin-settings";
import type { RedirectView } from "@ecommerce/db/legal";

function Feedback({ message, error }: { message: string | null; error: string | null }) {
  if (message) return <p role="status" className="text-sm text-[#007D48]">{message}</p>;
  if (error) return <p role="alert" className="text-sm text-[#D30005]">{error}</p>;
  return null;
}

export function RedirectsManager({ redirects, canEdit }: { redirects: RedirectView[]; canEdit: boolean }) {
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [fromPath, setFromPath] = useState("");
  const [toPath, setToPath] = useState("");
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);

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
      {redirects.length === 0 ? (
        <p className="text-sm text-[var(--color-text-muted)]">No redirects yet.</p>
      ) : (
        <ul className="space-y-3">
          {redirects.map((r) => (
            <li key={r.id} className="border border-[#E5E5E5] rounded p-3 text-sm">
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <span>
                  <code className="font-semibold">{r.fromPath}</code> → <code>{r.toPath}</code>{" "}
                  {!r.isActive && <span className="text-xs bg-[#F5F5F5] rounded-full px-2 py-0.5">Inactive</span>}
                </span>
                {canEdit && (
                  <span className="flex gap-2">
                    <button type="button" disabled={busy} className="btn btn--secondary !py-1 !px-3" onClick={() => run(() => setRedirectActiveAction(r.id, !r.isActive))}>
                      {r.isActive ? "Deactivate" : "Activate"}
                    </button>
                    {confirmDelete === r.id ? (
                      <span className="flex gap-2 items-center">
                        <span>Delete?</span>
                        <button type="button" disabled={busy} className="btn !py-1 !px-3" onClick={() => { setConfirmDelete(null); run(() => deleteRedirectAction(r.id)); }}>Yes</button>
                        <button type="button" disabled={busy} className="btn btn--secondary !py-1 !px-3" onClick={() => setConfirmDelete(null)}>Cancel</button>
                      </span>
                    ) : (
                      <button type="button" disabled={busy} className="btn btn--secondary !py-1 !px-3" onClick={() => setConfirmDelete(r.id)}>Delete</button>
                    )}
                  </span>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      <Feedback message={message} error={error} />
      {canEdit && (
        <form
          className="mt-6 border-t border-[#E5E5E5] pt-4"
          onSubmit={async (e) => {
            e.preventDefault();
            await run(() => createRedirectAction({ fromPath, toPath }));
            setFromPath("");
            setToPath("");
          }}
        >
          <h3 className="font-bold">Add a 301 redirect</h3>
          <p className="text-sm text-[var(--color-text-muted)] mt-1">Active redirects are enforced by the storefront middleware (301, permanent).</p>
          <div className="flex gap-2 mt-3 flex-wrap">
            <label className="sr-only" htmlFor="redir-from">Source path</label>
            <input id="redir-from" value={fromPath} onChange={(e) => setFromPath(e.target.value)} placeholder="/old-path" required className="border border-[#E5E5E5] rounded px-3 py-2 bg-white" />
            <span className="self-center">→</span>
            <label className="sr-only" htmlFor="redir-to">Destination</label>
            <input id="redir-to" value={toPath} onChange={(e) => setToPath(e.target.value)} placeholder="/new-path or https://…" required className="border border-[#E5E5E5] rounded px-3 py-2 bg-white flex-1" />
            <button type="submit" disabled={busy} className="btn !py-2">Add redirect</button>
          </div>
        </form>
      )}
    </div>
  );
}
