"use client";
/**
 * Themes library (Phase 3A): list live/draft/archived themes with actions —
 * preview, duplicate, rename, edit code, edit in theme editor, download ZIP,
 * upload ZIP, publish (with validation results), delete, archive.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  api,
  formatDhaka,
  whoLabel,
  type CheckResult,
  type FileDiff,
  type ThemeDetail,
  type ThemeSummary,
} from "./theme-lib";
import { CheckResults, Modal, Notice, StatusBadge } from "./ui-bits";

type PublishState =
  | { kind: "idle" }
  | { kind: "confirm"; theme: ThemeSummary; summary: string; version: number; changedFiles: number | null }
  | { kind: "checking"; theme: ThemeSummary }
  | { kind: "failed"; theme: ThemeSummary; check: CheckResult }
  | { kind: "done"; theme: ThemeSummary; previousLive: string | null };

export default function ThemesLibrary() {
  const router = useRouter();
  const [themes, setThemes] = useState<ThemeSummary[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  // Upload ZIP
  const [uploadName, setUploadName] = useState("");
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Inline rename
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");

  // Dialogs
  const [confirmDelete, setConfirmDelete] = useState<ThemeSummary | null>(null);
  const [confirmArchive, setConfirmArchive] = useState<ThemeSummary | null>(null);
  const [publish, setPublish] = useState<PublishState>({ kind: "idle" });
  const [previewLink, setPreviewLink] = useState<{ name: string; url: string; expiresAt: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await api<{ themes: ThemeSummary[] }>("/api/admin/themes");
      setThemes(data.themes);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load themes.");
      setThemes([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const mutate = async (id: string, fn: () => Promise<void>, okMsg: string) => {
    setBusyId(id);
    setError(null);
    setNotice(null);
    try {
      await fn();
      setNotice(okMsg);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setBusyId(null);
    }
  };

  const doPreview = async (theme: ThemeSummary) => {
    setBusyId(theme.id);
    setError(null);
    try {
      const data = await api<{ token: string; expiresAt: string; url: string }>(
        `/api/admin/themes/${theme.id}/preview-token`,
        { method: "POST" }
      );
      const fullUrl = `${window.location.origin}${data.url}`;
      setPreviewLink({ name: theme.name, url: fullUrl, expiresAt: data.expiresAt });
      window.open(data.url, "_blank", "noopener");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create a preview link.");
    } finally {
      setBusyId(null);
    }
  };

  const doDuplicate = (theme: ThemeSummary) =>
    mutate(theme.id, async () => {
      const data = await api<{ id: string }>(`/api/admin/themes/${theme.id}/duplicate`, {
        method: "POST",
        body: JSON.stringify({ name: `${theme.name} copy` }),
      });
      router.push(`/admin/online-store/${data.id}/editor`);
    }, `“${theme.name}” duplicated.`);

  const doRename = async (theme: ThemeSummary) => {
    const name = renameValue.trim();
    if (!name) {
      setError("Enter a name for the theme.");
      return;
    }
    if (name.length > 100) {
      setError("Theme name must be 100 characters or fewer.");
      return;
    }
    setRenamingId(null);
    await mutate(theme.id, async () => {
      await api(`/api/admin/themes/${theme.id}`, { method: "PATCH", body: JSON.stringify({ name }) });
    }, `Renamed to “${name}”.`);
  };

  const openPublish = async (theme: ThemeSummary) => {
    setPublish({ kind: "checking", theme });
    setError(null);
    try {
      const detail = await api<{ theme: ThemeDetail }>(`/api/admin/themes/${theme.id}`);
      const versions = detail.theme.versions ?? [];
      const latest = versions[0];
      let changedFiles: number | null = null;
      if (latest && versions[1]) {
        try {
          const diff = await api<{ diffs: FileDiff[] }>(
            `/api/admin/themes/${theme.id}/diff?from=${versions[1].version}&to=${latest.version}`
          );
          changedFiles = diff.diffs.length;
        } catch {
          changedFiles = null;
        }
      } else if (latest) {
        changedFiles = detail.theme.files ? Object.keys(detail.theme.files).length : null;
      }
      setPublish({
        kind: "confirm",
        theme,
        summary: latest?.summary ?? "No versions yet.",
        version: latest?.version ?? 0,
        changedFiles,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load theme details.");
      setPublish({ kind: "idle" });
    }
  };

  const doPublish = async (theme: ThemeSummary) => {
    setPublish({ kind: "checking", theme });
    try {
      const res = await fetch(`/api/admin/themes/${theme.id}/publish`, { method: "POST", credentials: "same-origin" });
      const body = (await res.json().catch(() => null)) as { ok?: boolean; check?: CheckResult; previousLive?: string | null; error?: string } | null;
      if (res.status === 422 && body?.check) {
        setPublish({ kind: "failed", theme, check: body.check });
        return;
      }
      if (!res.ok || !body?.ok) {
        throw new Error(body?.error ?? `Publish failed (${res.status}).`);
      }
      setPublish({ kind: "done", theme, previousLive: body.previousLive ?? null });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Publish failed.");
      setPublish({ kind: "idle" });
    }
  };

  const doUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    setUploadError(null);
    setNotice(null);
    if (!uploadFile) {
      setUploadError("Choose a theme ZIP file first.");
      return;
    }
    if (!/\.zip$/i.test(uploadFile.name)) {
      setUploadError("The file must be a .zip archive.");
      return;
    }
    if (uploadFile.size > 10 * 1024 * 1024) {
      setUploadError("The ZIP is larger than 10 MB.");
      return;
    }
    const name = uploadName.trim();
    if (name && name.length > 100) {
      setUploadError("Theme name must be 100 characters or fewer.");
      return;
    }
    setUploading(true);
    try {
      const form = new FormData();
      form.append("name", name || uploadFile.name.replace(/\.zip$/i, ""));
      form.append("zip", uploadFile);
      const res = await fetch("/api/admin/themes", { method: "POST", credentials: "same-origin", body: form });
      const body = (await res.json().catch(() => null)) as { id?: string; name?: string; error?: string; errors?: string[] } | null;
      if (!res.ok) {
        throw new Error(body?.errors?.join(" ") ?? body?.error ?? `Upload failed (${res.status}).`);
      }
      setNotice(`Theme “${body?.name ?? "Uploaded theme"}” imported.`);
      setUploadName("");
      setUploadFile(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
      await load();
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : "Upload failed.");
    } finally {
      setUploading(false);
    }
  };

  return (
    <div>
      {notice && <Notice kind="ok">{notice}</Notice>}
      {error && <Notice kind="error">{error}</Notice>}

      {/* Upload ZIP */}
      <form onSubmit={doUpload} className="bg-white border border-[#E5E5E5] rounded-lg p-5 mt-6">
        <h2 className="font-bold">Upload a theme ZIP</h2>
        <p className="text-sm text-[var(--color-text-muted)] mt-1">
          The ZIP is validated before import (required theme files, Liquid syntax, size limits). A failed upload changes nothing.
        </p>
        <div className="flex gap-3 mt-3 flex-wrap items-end">
          <label className="flex flex-col gap-1 text-sm font-semibold">
            Theme name
            <input
              value={uploadName}
              onChange={(e) => setUploadName(e.target.value)}
              placeholder="Defaults to the ZIP file name"
              maxLength={100}
              className="border border-[#E5E5E5] rounded px-3 py-2 bg-white font-normal min-w-56"
            />
          </label>
          <label className="flex flex-col gap-1 text-sm font-semibold">
            ZIP file
            <input
              ref={fileInputRef}
              type="file"
              accept=".zip,application/zip"
              onChange={(e) => setUploadFile(e.target.files?.[0] ?? null)}
              className="border border-[#E5E5E5] rounded px-3 py-2 bg-white font-normal"
            />
          </label>
          <button type="submit" disabled={uploading} className="btn !py-2.5">
            {uploading ? "Uploading…" : "Upload theme"}
          </button>
        </div>
        {uploadError && (
          <p role="alert" className="text-sm text-[#D30005] mt-3 break-words">{uploadError}</p>
        )}
      </form>

      {/* Theme list */}
      {loading ? (
        <div className="bg-white border border-[#E5E5E5] rounded-lg p-10 mt-6 text-center" role="status">
          <p className="font-semibold">Loading themes…</p>
        </div>
      ) : themes && themes.length === 0 ? (
        <div className="bg-white border border-[#E5E5E5] rounded-lg p-10 mt-6 text-center">
          <p className="font-semibold text-lg">No themes yet</p>
          <p className="text-[var(--color-text-muted)] mt-1">Upload a theme ZIP above to get started.</p>
        </div>
      ) : (
        <div className="space-y-4 mt-6">
          {(themes ?? []).map((t) => (
            <article key={t.id} className="bg-white border border-[#E5E5E5] rounded-lg p-5">
              <div className="flex items-start justify-between gap-4 flex-wrap">
                <div>
                  {renamingId === t.id ? (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        void doRename(t);
                      }}
                      className="flex gap-2 items-center"
                    >
                      <label htmlFor={`rename-${t.id}`} className="sr-only">Theme name</label>
                      <input
                        id={`rename-${t.id}`}
                        value={renameValue}
                        onChange={(e) => setRenameValue(e.target.value)}
                        maxLength={100}
                        autoFocus
                        className="border border-[#E5E5E5] rounded px-3 py-1.5 bg-white font-semibold"
                      />
                      <button type="submit" className="btn !py-1.5 !px-4">Save</button>
                      <button type="button" onClick={() => setRenamingId(null)} className="btn btn--secondary !py-1.5 !px-4">Cancel</button>
                    </form>
                  ) : (
                    <h2 className="font-bold text-lg">
                      {t.name} <StatusBadge status={t.status} />
                    </h2>
                  )}
                  <p className="text-sm text-[var(--color-text-muted)] mt-1">
                    Last updated {formatDhaka(t.updatedAt)} · by {whoLabel(t.updatedBy)} · {t.versionCount} version{t.versionCount === 1 ? "" : "s"} · {t.fileCount} files
                  </p>
                  <p className="text-sm text-[var(--color-text-muted)]">Created {formatDhaka(t.createdAt)}</p>
                </div>
                <div className="flex gap-2 flex-wrap">
                  <button type="button" disabled={busyId === t.id} onClick={() => void doPreview(t)} className="btn btn--secondary !py-2 !px-4">
                    Preview
                  </button>
                  <Link href={`/admin/online-store/${t.id}/editor`} className="btn btn--secondary !py-2 !px-4">Edit in theme editor</Link>
                  <Link href={`/admin/online-store/${t.id}/code`} className="btn btn--secondary !py-2 !px-4">Edit code</Link>
                  <Link href={`/admin/online-store/${t.id}/versions`} className="btn btn--secondary !py-2 !px-4">Versions</Link>
                </div>
              </div>
              <div className="flex gap-2 flex-wrap mt-4">
                <button
                  type="button"
                  disabled={busyId === t.id}
                  onClick={() => {
                    setRenamingId(t.id);
                    setRenameValue(t.name);
                  }}
                  className="text-sm underline"
                >
                  Rename
                </button>
                <button type="button" disabled={busyId === t.id} onClick={() => void doDuplicate(t)} className="text-sm underline">
                  Duplicate
                </button>
                <a href={`/api/admin/themes/${t.id}/download`} className="text-sm underline">
                  Download ZIP
                </a>
                {t.status !== "LIVE" && (
                  <button type="button" disabled={busyId === t.id} onClick={() => void openPublish(t)} className="text-sm underline font-semibold">
                    Publish
                  </button>
                )}
                {t.status === "DRAFT" && (
                  <button type="button" disabled={busyId === t.id} onClick={() => setConfirmArchive(t)} className="text-sm underline">
                    Archive
                  </button>
                )}
                {t.status === "LIVE" ? (
                  <span className="text-sm text-[var(--color-text-muted)]" title="The live theme cannot be deleted. Duplicate it or publish another theme first.">
                    Delete unavailable — this theme is live
                  </span>
                ) : (
                  <button type="button" disabled={busyId === t.id} onClick={() => setConfirmDelete(t)} className="text-sm underline text-[#D30005]">
                    Delete
                  </button>
                )}
              </div>
            </article>
          ))}
        </div>
      )}

      {/* Preview link notice */}
      {previewLink && (
        <div role="status" className="bg-white border border-[#E5E5E5] rounded-lg p-4 mt-6 text-sm">
          <p className="font-semibold">Preview link for “{previewLink.name}” (opened in a new tab)</p>
          <p className="mt-1 break-all font-mono text-xs">{previewLink.url}</p>
          <p className="text-[var(--color-text-muted)] mt-1">Expires {formatDhaka(previewLink.expiresAt)} (Asia/Dhaka).</p>
          <button
            type="button"
            className="underline mt-2"
            onClick={() => {
              void navigator.clipboard?.writeText(previewLink.url).catch(() => undefined);
              setNotice("Preview link copied.");
            }}
          >
            Copy link
          </button>
        </div>
      )}

      {/* Delete confirm */}
      {confirmDelete && (
        <Modal title={`Delete “${confirmDelete.name}”?`} onClose={() => setConfirmDelete(null)}>
          <p className="text-sm text-[var(--color-text-muted)] mt-2">
            This permanently deletes the theme and all {confirmDelete.versionCount} version{confirmDelete.versionCount === 1 ? "" : "s"}. This cannot be undone.
            {confirmDelete.status === "ARCHIVED" ? " It is archived, so it is not live on the storefront." : ""}
          </p>
          <div className="flex gap-3 mt-5 justify-end">
            <button type="button" onClick={() => setConfirmDelete(null)} className="btn btn--secondary">Cancel</button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                const t = confirmDelete;
                setConfirmDelete(null);
                void mutate(t.id, async () => {
                  await api(`/api/admin/themes/${t.id}`, { method: "DELETE" });
                }, `“${t.name}” deleted.`);
              }}
            >
              Delete theme
            </button>
          </div>
        </Modal>
      )}

      {/* Archive confirm */}
      {confirmArchive && (
        <Modal title={`Archive “${confirmArchive.name}”?`} onClose={() => setConfirmArchive(null)}>
          <p className="text-sm text-[var(--color-text-muted)] mt-2">
            Archived themes stay in the library but cannot be edited or published until duplicated. The live theme is not affected.
          </p>
          <div className="flex gap-3 mt-5 justify-end">
            <button type="button" onClick={() => setConfirmArchive(null)} className="btn btn--secondary">Cancel</button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                const t = confirmArchive;
                setConfirmArchive(null);
                void mutate(t.id, async () => {
                  await api(`/api/admin/themes/${t.id}/archive`, { method: "POST" });
                }, `“${t.name}” archived.`);
              }}
            >
              Archive theme
            </button>
          </div>
        </Modal>
      )}

      {/* Publish flow */}
      {publish.kind === "checking" && (
        <Modal title={`Publish “${publish.theme.name}”`} onClose={() => setPublish({ kind: "idle" })}>
          <p className="text-sm text-[var(--color-text-muted)] mt-2" role="status">Working…</p>
        </Modal>
      )}
      {publish.kind === "confirm" && (
        <Modal title={`Publish “${publish.theme.name}”?`} onClose={() => setPublish({ kind: "idle" })}>
          <div className="text-sm mt-2 space-y-2">
            <p>
              This makes “{publish.theme.name}” the <strong>live theme</strong> on the storefront. The current live theme becomes a draft.
              Shoppers immediately see this version.
            </p>
            <p>
              <strong>Latest version:</strong> v{publish.version}
              {publish.changedFiles !== null && <> · {publish.changedFiles} file{publish.changedFiles === 1 ? "" : "s"} changed since the previous version</>}
            </p>
            <p className="text-[var(--color-text-muted)] break-words"><strong>Version summary:</strong> {publish.summary}</p>
            <p className="text-[var(--color-text-muted)]">Publishing runs the full theme check first — if it fails, nothing goes live.</p>
          </div>
          <div className="flex gap-3 mt-5 justify-end">
            <button type="button" onClick={() => setPublish({ kind: "idle" })} className="btn btn--secondary">Cancel</button>
            <button type="button" className="btn" onClick={() => void doPublish(publish.theme)}>Publish now</button>
          </div>
        </Modal>
      )}
      {publish.kind === "failed" && (
        <Modal title={`“${publish.theme.name}” did not pass the theme check`} onClose={() => setPublish({ kind: "idle" })} wide>
          <p className="text-sm text-[var(--color-text-muted)] mt-2">Nothing went live. Fix the errors below and try again.</p>
          <CheckResults check={publish.check} />
          <div className="flex gap-3 mt-5 justify-end">
            <button type="button" onClick={() => setPublish({ kind: "idle" })} className="btn btn--secondary">Close</button>
            <Link href={`/admin/online-store/${publish.theme.id}/code`} className="btn">Open code editor</Link>
          </div>
        </Modal>
      )}
      {publish.kind === "done" && (
        <Modal title={`“${publish.theme.name}” is now live`} onClose={() => setPublish({ kind: "idle" })}>
          <p className="text-sm mt-2">
            The theme passed the theme check and is live on the storefront.
            {publish.previousLive ? <> The previous live theme (“{publish.previousLive}”) is now a draft.</> : ""}
          </p>
          <div className="flex gap-3 mt-5 justify-end">
            <button type="button" onClick={() => setPublish({ kind: "idle" })} className="btn">Done</button>
          </div>
        </Modal>
      )}
    </div>
  );
}
