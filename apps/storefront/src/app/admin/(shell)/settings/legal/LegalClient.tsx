"use client";
/** Legal page editor (spec §13): rich text with version history. */
import { useState } from "react";
import { saveLegalPageAction, restoreLegalPageAction } from "@/lib/admin-settings";
import type { LegalPageVersionView } from "@ecommerce/db/legal";

export function LegalPageEditor({
  pageKey,
  title,
  bodyHtml,
  version,
  versions,
  canEdit,
}: {
  pageKey: string;
  title: string;
  bodyHtml: string;
  version: number;
  versions: LegalPageVersionView[];
  canEdit: boolean;
}) {
  const [editTitle, setEditTitle] = useState(title);
  const [editBody, setEditBody] = useState(bodyHtml);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  return (
    <div>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setMessage(null);
          setError(null);
          const result = await saveLegalPageAction(pageKey, { title: editTitle, bodyHtml: editBody });
          setBusy(false);
          if (result.ok) setMessage(result.message ?? "Saved");
          else setError(result.errors?.join(" ") ?? "Save failed.");
        }}
        className="space-y-4"
      >
        <div>
          <label htmlFor="legal-title" className="block text-sm font-semibold">Title</label>
          <input id="legal-title" value={editTitle} onChange={(e) => setEditTitle(e.target.value)} disabled={!canEdit || busy} className="mt-1 w-full border border-[#E5E5E5] rounded px-3 py-2 bg-white" />
        </div>
        <div>
          <label htmlFor="legal-body" className="block text-sm font-semibold">Content (rich text — basic HTML allowed)</label>
          <textarea id="legal-body" value={editBody} onChange={(e) => setEditBody(e.target.value)} disabled={!canEdit || busy} rows={14} className="mt-1 w-full border border-[#E5E5E5] rounded px-3 py-2 bg-white font-mono text-sm" />
          <p className="text-sm text-[var(--color-text-muted)] mt-1">Saved HTML is sanitised with the shared allow-list (scripts and unsafe tags are stripped). Current version: {version === 0 ? "not saved yet" : `v${version}`}.</p>
        </div>
        {message && <p role="status" className="text-sm text-[#007D48]">{message}</p>}
        {error && <p role="alert" className="text-sm text-[#D30005]">{error}</p>}
        <button type="submit" disabled={!canEdit || busy} className="btn">{busy ? "Saving…" : "Save new version"}</button>
      </form>

      <h3 className="font-bold mt-8">Version history</h3>
      {versions.length === 0 ? (
        <p className="text-sm text-[var(--color-text-muted)] mt-2">No previous versions yet — the first save creates version 1.</p>
      ) : (
        <ul className="mt-3 space-y-3">
          {versions.map((v) => (
            <li key={v.version} className="border border-[#E5E5E5] rounded p-3 text-sm">
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <span>
                  <strong>Version {v.version}</strong> — {v.title}{" "}
                  <span className="text-[var(--color-text-muted)]">{new Date(v.createdAt).toLocaleString("en-GB", { timeZone: "Asia/Dhaka" })} Dhaka</span>
                </span>
                {canEdit && (
                  <button
                    type="button"
                    disabled={busy}
                    className="btn btn--secondary !py-1 !px-3"
                    onClick={async () => {
                      setBusy(true);
                      setMessage(null);
                      setError(null);
                      const result = await restoreLegalPageAction(pageKey, v.version);
                      setBusy(false);
                      if (result.ok) setMessage(result.message ?? "Restored");
                      else setError(result.errors?.join(" ") ?? "Restore failed.");
                    }}
                  >
                    Restore as new version
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
