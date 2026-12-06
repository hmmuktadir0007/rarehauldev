"use client";
/**
 * Theme versions (Phase 3A): version history (timestamp Asia/Dhaka, user,
 * summary), diff between any two versions, rollback (creates a new version
 * — history is preserved), and per-version file listing.
 */
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { api, formatDhaka, whoLabel, type FileDiff, type ThemeDetail, type ThemeVersion } from "../../theme-lib";
import { Modal, Notice } from "../../ui-bits";

const MAX_DIFF_LINES = 200;

export default function VersionsView({ themeId }: { themeId: string }) {
  const [theme, setTheme] = useState<ThemeDetail | null>(null);
  const [versions, setVersions] = useState<ThemeVersion[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [fromVersion, setFromVersion] = useState<number | "">("");
  const [toVersion, setToVersion] = useState<number | "">("");
  const [diffs, setDiffs] = useState<FileDiff[] | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);

  const [viewFiles, setViewFiles] = useState<{ version: number; files: string[] } | null>(null);
  const [viewLoading, setViewLoading] = useState(false);
  const [confirmRollback, setConfirmRollback] = useState<ThemeVersion | null>(null);
  const [rollbackBusy, setRollbackBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await api<{ theme: ThemeDetail }>(`/api/admin/themes/${themeId}`);
      setTheme(data.theme);
      const vs = [...(data.theme.versions ?? [])].sort((a, b) => b.version - a.version);
      setVersions(vs);
      if (vs.length >= 2) {
        setFromVersion(vs[1].version);
        setToVersion(vs[0].version);
      } else if (vs.length === 1) {
        setFromVersion(vs[0].version);
        setToVersion(vs[0].version);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load versions.");
    } finally {
      setLoading(false);
    }
  }, [themeId]);

  useEffect(() => {
    void load();
  }, [load]);

  const runDiff = async () => {
    if (fromVersion === "" || toVersion === "") {
      setError("Choose two versions to compare.");
      return;
    }
    if (fromVersion === toVersion) {
      setError("Choose two different versions to compare.");
      return;
    }
    setDiffLoading(true);
    setError(null);
    try {
      const data = await api<{ diffs: FileDiff[] }>(`/api/admin/themes/${themeId}/diff?from=${fromVersion}&to=${toVersion}`);
      setDiffs(data.diffs);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Diff failed.");
      setDiffs(null);
    } finally {
      setDiffLoading(false);
    }
  };

  const viewVersionFiles = async (v: ThemeVersion) => {
    setViewLoading(true);
    setError(null);
    try {
      const data = await api<{ version: number; files: Record<string, string> }>(`/api/admin/themes/${themeId}/versions/${v.version}`);
      setViewFiles({ version: v.version, files: Object.keys(data.files).sort() });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load that version.");
    } finally {
      setViewLoading(false);
    }
  };

  const doRollback = async (v: ThemeVersion) => {
    setRollbackBusy(true);
    setError(null);
    try {
      const res = await api<{ version: number }>(`/api/admin/themes/${themeId}/rollback`, {
        method: "POST",
        body: JSON.stringify({ version: v.version }),
      });
      setConfirmRollback(null);
      setNotice(`Rolled back to version ${v.version} — saved as new version ${res.version}. History is preserved.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Rollback failed.");
    } finally {
      setRollbackBusy(false);
    }
  };

  if (loading) {
    return <div className="bg-white border border-[#E5E5E5] rounded-lg p-10 text-center" role="status"><p className="font-semibold">Loading versions…</p></div>;
  }
  if (!theme) {
    return <div>{error && <Notice kind="error">{error}</Notice>}<p className="mt-4"><Link href="/admin/online-store" className="underline">← Back to themes</Link></p></div>;
  }

  return (
    <div>
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-2xl font-extrabold">Versions — {theme.name}</h1>
          <p className="text-[var(--color-text-muted)] mt-1">{theme.status} theme · {versions.length} version{versions.length === 1 ? "" : "s"}</p>
        </div>
        <div className="flex gap-2 flex-wrap">
          <Link href="/admin/online-store" className="btn btn--secondary !py-2">← Themes</Link>
          <Link href={`/admin/online-store/${themeId}/editor`} className="btn btn--secondary !py-2">Theme editor</Link>
          <Link href={`/admin/online-store/${themeId}/code`} className="btn btn--secondary !py-2">Edit code</Link>
        </div>
      </div>

      {notice && <Notice kind="ok">{notice}</Notice>}
      {error && <Notice kind="error">{error}</Notice>}

      {versions.length === 0 ? (
        <div className="bg-white border border-[#E5E5E5] rounded-lg p-10 mt-6 text-center">
          <p className="font-semibold text-lg">No versions yet</p>
          <p className="text-[var(--color-text-muted)] mt-1">Versions are created whenever the theme is saved.</p>
        </div>
      ) : (
        <>
          {/* Compare */}
          <div className="bg-white border border-[#E5E5E5] rounded-lg p-5 mt-6">
            <h2 className="font-bold">Compare two versions</h2>
            <div className="flex gap-3 mt-3 flex-wrap items-end">
              <label className="flex flex-col gap-1 text-sm font-semibold">
                From
                <select
                  value={fromVersion}
                  onChange={(e) => setFromVersion(e.target.value === "" ? "" : Number(e.target.value))}
                  className="border border-[#E5E5E5] rounded px-3 py-2 bg-white font-normal"
                >
                  {versions.map((v) => (
                    <option key={v.version} value={v.version}>v{v.version} — {formatDhaka(v.createdAt)}</option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1 text-sm font-semibold">
                To
                <select
                  value={toVersion}
                  onChange={(e) => setToVersion(e.target.value === "" ? "" : Number(e.target.value))}
                  className="border border-[#E5E5E5] rounded px-3 py-2 bg-white font-normal"
                >
                  {versions.map((v) => (
                    <option key={v.version} value={v.version}>v{v.version} — {formatDhaka(v.createdAt)}</option>
                  ))}
                </select>
              </label>
              <button type="button" onClick={() => void runDiff()} disabled={diffLoading} className="btn !py-2">
                {diffLoading ? "Comparing…" : "Compare"}
              </button>
            </div>

            {diffs && (
              <div className="mt-4">
                {diffs.length === 0 ? (
                  <p className="text-sm text-[#007D48] font-semibold" role="status">No differences — the two versions are identical.</p>
                ) : (
                  <p className="text-sm text-[var(--color-text-muted)]">{diffs.length} file{diffs.length === 1 ? "" : "s"} differ between v{fromVersion} and v{toVersion}.</p>
                )}
                {diffs.map((d) => {
                  const lines = [
                    ...d.removed.map((l) => ({ kind: "removed" as const, text: l })),
                    ...d.added.map((l) => ({ kind: "added" as const, text: l })),
                  ];
                  const shown = lines.slice(0, MAX_DIFF_LINES);
                  return (
                    <details key={d.path} className="border border-[#E5E5E5] rounded-lg mt-3 overflow-hidden" open>
                      <summary className="px-3 py-2 bg-[#F5F5F5] font-mono text-xs cursor-pointer flex gap-2">
                        <span
                          className={`px-2 py-0.5 rounded-full font-bold ${
                            d.status === "added" ? "bg-[#007D48]/10 text-[#007D48]" : d.status === "removed" ? "bg-[#D30005]/10 text-[#D30005]" : "bg-[#FFB703]/15"
                          }`}
                        >
                          {d.status}
                        </span>
                        {d.path}
                        <span className="text-[var(--color-text-muted)]">+{d.added.length} −{d.removed.length}</span>
                      </summary>
                      <div className="font-mono text-xs overflow-x-auto">
                        {shown.map((l, i) => (
                          <div
                            key={i}
                            className={`px-3 py-0.5 whitespace-pre ${l.kind === "added" ? "bg-[#007D48]/10" : "bg-[#D30005]/10"}`}
                          >
                            {l.kind === "added" ? "+" : "−"} {l.text}
                          </div>
                        ))}
                        {lines.length > MAX_DIFF_LINES && (
                          <p className="px-3 py-1 text-[var(--color-text-muted)]">Showing the first {MAX_DIFF_LINES} of {lines.length} changed lines.</p>
                        )}
                      </div>
                    </details>
                  );
                })}
              </div>
            )}
          </div>

          {/* History list */}
          <div className="bg-white border border-[#E5E5E5] rounded-lg mt-6 overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-[#E5E5E5] text-left text-[var(--color-text-muted)]">
                  <th className="p-3">Version</th>
                  <th className="p-3">Summary</th>
                  <th className="p-3">By</th>
                  <th className="p-3">When (Asia/Dhaka)</th>
                  <th className="p-3">Actions</th>
                </tr>
              </thead>
              <tbody>
                {versions.map((v, i) => (
                  <tr key={v.id} className="border-b border-[#E5E5E5] last:border-0">
                    <td className="p-3 font-bold">v{v.version}{i === 0 ? " (current)" : ""}</td>
                    <td className="p-3 break-words">{v.summary || "—"}</td>
                    <td className="p-3">{whoLabel(v.createdBy)}</td>
                    <td className="p-3 whitespace-nowrap">{formatDhaka(v.createdAt)}</td>
                    <td className="p-3 whitespace-nowrap">
                      <button type="button" disabled={viewLoading} onClick={() => void viewVersionFiles(v)} className="underline mr-3">Files</button>
                      {i !== 0 && (
                        <button type="button" onClick={() => setConfirmRollback(v)} className="underline text-[#D30005]">
                          Roll back to this version
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {viewFiles && (
            <div className="bg-white border border-[#E5E5E5] rounded-lg p-5 mt-6">
              <div className="flex justify-between items-center">
                <h2 className="font-bold">Files in version {viewFiles.version} ({viewFiles.files.length})</h2>
                <button type="button" onClick={() => setViewFiles(null)} className="text-sm underline">Close</button>
              </div>
              <ul className="mt-2 font-mono text-xs columns-2 gap-6">
                {viewFiles.files.map((f) => (
                  <li key={f} className="py-0.5 break-all">{f}</li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}

      {confirmRollback && (
        <Modal title={`Roll back to version ${confirmRollback.version}?`} onClose={() => setConfirmRollback(null)}>
          <p className="text-sm text-[var(--color-text-muted)] mt-2">
            The files from version {confirmRollback.version} (“{confirmRollback.summary || "no summary"}”) are restored as a <strong>new version</strong> — history is preserved and
            nothing is deleted. {theme.status === "LIVE" ? "This theme is live, so the storefront changes immediately." : ""}
          </p>
          <div className="flex gap-3 mt-5 justify-end">
            <button type="button" onClick={() => setConfirmRollback(null)} className="btn btn--secondary">Cancel</button>
            <button type="button" disabled={rollbackBusy} onClick={() => void doRollback(confirmRollback)} className="btn">
              {rollbackBusy ? "Rolling back…" : "Roll back"}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
