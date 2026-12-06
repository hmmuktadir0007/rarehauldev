"use client";
/**
 * Code editor (Phase 3A): file tree grouped by theme structure, tabs, a
 * plain monospace textarea with line numbers, find & replace, create /
 * rename / duplicate / delete files, save via PUT files, preview, and a
 * "Run theme check" lint (POST validate).
 *
 * Notes: syntax highlighting is not included — this is a plain text editor.
 * Format on save is not included. Local dev CLI is out of scope.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { api, formatDhaka, type CheckResult, type ThemeDetail, type ThemeFiles } from "../../theme-lib";
import { CheckResults, Modal, Notice } from "../../ui-bits";

const GROUPS = ["config", "layout", "templates", "sections", "snippets", "assets", "locales"] as const;
const PROTECTED_FILES = new Set(["config/settings_data.json", "config/settings_schema.json"]);

function groupOf(path: string): string {
  const top = path.split("/")[0];
  return GROUPS.includes(top as (typeof GROUPS)[number]) ? top : "other";
}

function validNewPath(path: string): string | null {
  if (path.includes("..") || path.startsWith("/")) return "Path must not contain “..” or start with “/”.";
  const [group, ...rest] = path.split("/");
  if (!GROUPS.includes(group as (typeof GROUPS)[number])) {
    return `Files must live under ${GROUPS.join(", ")} (or “other” is not creatable here).`;
  }
  if (rest.length !== 1 || !/^[a-z0-9][a-z0-9._-]*\.[a-z0-9]+$/i.test(rest[0])) {
    return "File name must be a single file, e.g. my-section.liquid, with a valid extension.";
  }
  return null;
}

function initialContent(path: string): string {
  if (path.startsWith("templates/") && path.endsWith(".json")) return '{\n  "sections": {},\n  "order": []\n}\n';
  if (path.startsWith("sections/") && path.endsWith(".liquid")) {
    const name = path.split("/").pop()?.replace(/\.liquid$/, "") ?? "section";
    return `{% schema %}\n{\n  "name": "${name}",\n  "settings": []\n}\n{% endschema %}\n`;
  }
  if (path.endsWith(".json")) return "{}\n";
  return "";
}

/** Find files that reference a section type or snippet name. */
function findReferences(files: ThemeFiles, kind: "section" | "snippet", name: string): string[] {
  const refs: string[] = [];
  if (kind === "section") {
    const patterns = [`"type": "${name}"`, `"type":"${name}"`, `{% section '${name}'`, `{% section "${name}"`];
    for (const [path, content] of Object.entries(files)) {
      if (patterns.some((p) => content.includes(p))) refs.push(path);
    }
  } else {
    const patterns = [`render '${name}'`, `render "${name}"`, `include '${name}'`, `include "${name}"`];
    for (const [path, content] of Object.entries(files)) {
      if (!path.endsWith(".liquid")) continue;
      if (patterns.some((p) => content.includes(p))) refs.push(path);
    }
  }
  return refs;
}

export default function CodeEditor({ themeId }: { themeId: string }) {
  const [theme, setTheme] = useState<ThemeDetail | null>(null);
  const [files, setFiles] = useState<ThemeFiles>({});
  const [savedFiles, setSavedFiles] = useState<ThemeFiles>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [openTabs, setOpenTabs] = useState<string[]>([]);
  const [activeTab, setActiveTab] = useState<string | null>(null);
  const [check, setCheck] = useState<CheckResult | null>(null);
  const [checking, setChecking] = useState(false);

  const [findText, setFindText] = useState("");
  const [replaceText, setReplaceText] = useState("");
  const [findNotice, setFindNotice] = useState<string | null>(null);

  const [showCreate, setShowCreate] = useState(false);
  const [createGroup, setCreateGroup] = useState<string>("sections");
  const [createName, setCreateName] = useState("");
  const [fileOpError, setFileOpError] = useState<string | null>(null);
  const [renameTarget, setRenameTarget] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [blockedDelete, setBlockedDelete] = useState<{ path: string; refs: string[] } | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const gutterRef = useRef<HTMLDivElement>(null);

  const readOnly = theme?.status === "LIVE";
  const dirty = useMemo(() => JSON.stringify(files) !== JSON.stringify(savedFiles), [files, savedFiles]);
  const activeContent = activeTab ? files[activeTab] ?? "" : "";
  const lineCount = activeContent.split("\n").length;

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await api<{ theme: ThemeDetail }>(`/api/admin/themes/${themeId}`);
      setTheme(data.theme);
      setFiles(data.theme.files);
      setSavedFiles(data.theme.files);
      const first = "templates/index.json" in data.theme.files ? "templates/index.json" : Object.keys(data.theme.files).sort()[0] ?? null;
      if (first) {
        setOpenTabs([first]);
        setActiveTab(first);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load theme.");
    } finally {
      setLoading(false);
    }
  }, [themeId]);

  useEffect(() => {
    void load();
  }, [load]);

  const grouped = useMemo(() => {
    const out = new Map<string, string[]>();
    for (const path of Object.keys(files).sort()) {
      const g = groupOf(path);
      const list = out.get(g) ?? [];
      list.push(path);
      out.set(g, list);
    }
    return [...GROUPS.map((g) => [g, out.get(g) ?? []] as [string, string[]]), ["other", out.get("other") ?? []] as [string, string[]]].filter(
      ([, list]) => list.length > 0
    );
  }, [files]);

  const openFile = (path: string) => {
    setOpenTabs((prev) => (prev.includes(path) ? prev : [...prev, path]));
    setActiveTab(path);
  };

  const closeTab = (path: string) => {
    setOpenTabs((prev) => {
      const next = prev.filter((p) => p !== path);
      if (activeTab === path) setActiveTab(next[next.length - 1] ?? null);
      return next;
    });
  };

  const editActive = (value: string) => {
    if (!activeTab || readOnly) return;
    setFiles((prev) => ({ ...prev, [activeTab]: value }));
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const res = await api<{ version: number; summary: string; changedFiles: number }>(`/api/admin/themes/${themeId}/files`, {
        method: "PUT",
        body: JSON.stringify({ files }),
      });
      setSavedFiles(files);
      setNotice(`Saved as version ${res.version} (${res.changedFiles} file${res.changedFiles === 1 ? "" : "s"} changed).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed.");
    } finally {
      setSaving(false);
    }
  };

  const doPreview = async () => {
    setError(null);
    try {
      if (dirty) await save();
      const tok = await api<{ token: string; expiresAt: string }>(`/api/admin/themes/${themeId}/preview-token`, { method: "POST" });
      window.open(`/?preview_theme=${tok.token}`, "_blank", "noopener");
      setNotice(`Preview opened in a new tab (expires ${formatDhaka(tok.expiresAt)}).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not open a preview.");
    }
  };

  const runCheck = async () => {
    setChecking(true);
    setError(null);
    try {
      const res = await api<CheckResult>(`/api/admin/themes/${themeId}/validate`, { method: "POST", body: JSON.stringify({}) });
      setCheck(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Theme check failed.");
    } finally {
      setChecking(false);
    }
  };

  const createFile = () => {
    setFileOpError(null);
    const name = createName.trim();
    if (!name) {
      setFileOpError("Enter a file name.");
      return;
    }
    const path = `${createGroup}/${name}`;
    const problem = validNewPath(path);
    if (problem) {
      setFileOpError(problem);
      return;
    }
    if (files[path] !== undefined) {
      setFileOpError(`“${path}” already exists.`);
      return;
    }
    if (path.endsWith(".json")) {
      try {
        JSON.parse(initialContent(path));
      } catch {
        setFileOpError("New JSON file would be invalid.");
        return;
      }
    }
    setFiles((prev) => ({ ...prev, [path]: initialContent(path) }));
    setShowCreate(false);
    setCreateName("");
    openFile(path);
    setNotice(`Created “${path}”. Save to persist it.`);
  };

  const renameFile = () => {
    if (!renameTarget) return;
    setFileOpError(null);
    const next = renameValue.trim();
    if (!next || next === renameTarget) {
      setFileOpError("Enter a different path.");
      return;
    }
    const problem = validNewPath(next);
    if (problem) {
      setFileOpError(problem);
      return;
    }
    if (files[next] !== undefined) {
      setFileOpError(`“${next}” already exists.`);
      return;
    }
    setFiles((prev) => {
      const copy = { ...prev };
      copy[next] = copy[renameTarget];
      delete copy[renameTarget];
      return copy;
    });
    setOpenTabs((prev) => prev.map((p) => (p === renameTarget ? next : p)));
    if (activeTab === renameTarget) setActiveTab(next);
    setRenameTarget(null);
    setNotice(`Renamed to “${next}”. Save to persist it.`);
  };

  const duplicateFile = (path: string) => {
    const dot = path.lastIndexOf(".");
    let next = dot > 0 ? `${path.slice(0, dot)}-copy${path.slice(dot)}` : `${path}-copy`;
    let n = 2;
    while (files[next] !== undefined) {
      next = dot > 0 ? `${path.slice(0, dot)}-copy-${n}${path.slice(dot)}` : `${path}-copy-${n}`;
      n += 1;
    }
    setFiles((prev) => ({ ...prev, [next]: prev[path] }));
    openFile(next);
    setNotice(`Duplicated as “${next}”. Save to persist it.`);
  };

  const requestDelete = (path: string) => {
    setFileOpError(null);
    if (PROTECTED_FILES.has(path)) {
      setBlockedDelete({ path, refs: ["This file is required by the theme engine — edit it instead of deleting it."] });
      return;
    }
    if (path.startsWith("sections/") && path.endsWith(".liquid")) {
      const type = path.slice("sections/".length, -".liquid".length);
      const refs = findReferences(files, "section", type);
      if (refs.length > 0) {
        setBlockedDelete({ path, refs });
        return;
      }
    }
    if (path.startsWith("snippets/") && path.endsWith(".liquid")) {
      const name = path.slice("snippets/".length, -".liquid".length);
      const refs = findReferences(files, "snippet", name);
      if (refs.length > 0) {
        setBlockedDelete({ path, refs });
        return;
      }
    }
    setConfirmDelete(path);
  };

  const doDelete = (path: string) => {
    setFiles((prev) => {
      const copy = { ...prev };
      delete copy[path];
      return copy;
    });
    closeTab(path);
    setConfirmDelete(null);
    setNotice(`Deleted “${path}”. Save to persist it.`);
  };

  const findNext = () => {
    if (!findText || !activeTab) return;
    const el = textareaRef.current;
    if (!el) return;
    const from = el.selectionEnd;
    const idx = activeContent.indexOf(findText, from);
    const at = idx >= 0 ? idx : activeContent.indexOf(findText);
    if (at < 0) {
      setFindNotice(`“${findText}” not found in this file.`);
      return;
    }
    setFindNotice(idx < 0 ? "Wrapped to the top of the file." : null);
    el.focus();
    el.setSelectionRange(at, at + findText.length);
  };

  const replaceAll = () => {
    if (!findText || !activeTab || readOnly) return;
    const count = activeContent.split(findText).length - 1;
    if (count === 0) {
      setFindNotice(`“${findText}” not found in this file.`);
      return;
    }
    editActive(activeContent.split(findText).join(replaceText));
    setFindNotice(`Replaced ${count} occurrence${count === 1 ? "" : "s"}.`);
  };

  if (loading) {
    return <div className="bg-white border border-[#E5E5E5] rounded-lg p-10 text-center" role="status"><p className="font-semibold">Loading theme…</p></div>;
  }
  if (!theme) {
    return <div>{error && <Notice kind="error">{error}</Notice>}<p className="mt-4"><Link href="/admin/online-store" className="underline">← Back to themes</Link></p></div>;
  }

  return (
    <div>
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-2xl font-extrabold">Code editor — {theme.name}</h1>
          <p className="text-[var(--color-text-muted)] mt-1">
            {theme.status} theme · {Object.keys(files).length} files · {dirty ? "Unsaved changes" : "All changes saved"}
          </p>
        </div>
        <div className="flex gap-2 flex-wrap">
          <Link href="/admin/online-store" className="btn btn--secondary !py-2">← Themes</Link>
          <Link href={`/admin/online-store/${themeId}/editor`} className="btn btn--secondary !py-2">Theme editor</Link>
          <Link href={`/admin/online-store/${themeId}/versions`} className="btn btn--secondary !py-2">Versions</Link>
        </div>
      </div>

      {notice && <Notice kind="ok">{notice}</Notice>}
      {error && <Notice kind="error">{error}</Notice>}
      {fileOpError && <Notice kind="error">{fileOpError}</Notice>}
      {readOnly && (
        <Notice kind="warn">
          This theme is <strong>live</strong> — code is read-only.{" "}
          <Link href="/admin/online-store" className="underline font-semibold">Duplicate it from the theme library</Link> to edit a draft copy.
        </Notice>
      )}
      <p className="text-xs text-[var(--color-text-muted)] mt-3">
        Plain text editor with line numbers — syntax highlighting is not included, and format on save is not included.
      </p>

      <div className="flex gap-2 mt-4 flex-wrap">
        <button type="button" onClick={() => void save()} disabled={!dirty || readOnly || saving} className="btn !py-2">
          {saving ? "Saving…" : "Save"}
        </button>
        <button type="button" onClick={() => void doPreview()} className="btn btn--secondary !py-2">Preview (saves first)</button>
        <button type="button" onClick={() => void runCheck()} disabled={checking} className="btn btn--secondary !py-2">
          {checking ? "Checking…" : "Run theme check"}
        </button>
        <button type="button" onClick={() => setShowCreate((v) => !v)} disabled={readOnly} className="btn btn--secondary !py-2">+ New file</button>
      </div>

      {showCreate && (
        <form
          className="bg-white border border-[#E5E5E5] rounded-lg p-4 mt-3 flex gap-3 flex-wrap items-end"
          onSubmit={(e) => {
            e.preventDefault();
            createFile();
          }}
        >
          <label className="flex flex-col gap-1 text-sm font-semibold">
            Folder
            <select value={createGroup} onChange={(e) => setCreateGroup(e.target.value)} className="border border-[#E5E5E5] rounded px-3 py-2 bg-white font-normal">
              {GROUPS.map((g) => (
                <option key={g} value={g}>{g}/</option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-sm font-semibold">
            File name
            <input value={createName} onChange={(e) => setCreateName(e.target.value)} placeholder="my-section.liquid" className="border border-[#E5E5E5] rounded px-3 py-2 bg-white font-normal min-w-56" />
          </label>
          <button type="submit" className="btn !py-2">Create file</button>
        </form>
      )}

      {check && (
        <div className="bg-white border border-[#E5E5E5] rounded-lg p-4 mt-3">
          <h2 className="font-bold">Theme check — {check.ok ? "passed" : "failed"}</h2>
          <CheckResults check={check} />
        </div>
      )}

      <div className="grid lg:grid-cols-[280px_1fr] gap-4 mt-4 items-start">
        {/* File tree */}
        <div className="bg-white border border-[#E5E5E5] rounded-lg p-4">
          <h2 className="font-bold text-sm">Files</h2>
          {grouped.map(([group, paths]) => (
            <div key={group} className="mt-3">
              <h3 className="text-xs font-bold uppercase tracking-wide text-[var(--color-text-muted)]">{group}/</h3>
              <ul className="mt-1 space-y-0.5">
                {paths.map((path) => (
                  <li key={path} className="group flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => openFile(path)}
                      className={`flex-1 text-left px-2 py-1 rounded text-sm font-mono truncate ${activeTab === path ? "bg-[#111] text-white" : "hover:bg-[#F5F5F5]"}`}
                      title={path}
                    >
                      {path.split("/").slice(1).join("/")}
                    </button>
                    {!readOnly && (
                      <span className="hidden group-hover:flex gap-1 text-xs">
                        <button type="button" title={`Rename ${path}`} onClick={() => { setRenameTarget(path); setRenameValue(path); }} className="underline">Rename</button>
                        <button type="button" title={`Duplicate ${path}`} onClick={() => duplicateFile(path)} className="underline">Copy</button>
                        <button type="button" title={`Delete ${path}`} onClick={() => requestDelete(path)} className="underline text-[#D30005]">Delete</button>
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>

        {/* Editor */}
        <div className="bg-white border border-[#E5E5E5] rounded-lg overflow-hidden">
          {openTabs.length > 0 && (
            <div className="flex gap-1 border-b border-[#E5E5E5] px-2 pt-2 flex-wrap" role="tablist" aria-label="Open files">
              {openTabs.map((path) => (
                <span
                  key={path}
                  role="tab"
                  aria-selected={activeTab === path}
                  className={`flex items-center gap-1 px-3 py-1.5 rounded-t text-xs font-mono ${activeTab === path ? "bg-[#F5F5F5] font-bold" : "hover:bg-[#F5F5F5]"}`}
                >
                  <button type="button" onClick={() => setActiveTab(path)}>{path}</button>
                  <button type="button" onClick={() => closeTab(path)} aria-label={`Close ${path}`} className="font-bold px-1">×</button>
                </span>
              ))}
            </div>
          )}

          {/* Find & replace */}
          <div className="flex gap-2 p-3 border-b border-[#E5E5E5] flex-wrap items-center">
            <label className="sr-only" htmlFor="find-text">Find</label>
            <input id="find-text" value={findText} onChange={(e) => setFindText(e.target.value)} placeholder="Find" className="border border-[#E5E5E5] rounded px-3 py-1.5 bg-white text-sm w-44" />
            <label className="sr-only" htmlFor="replace-text">Replace with</label>
            <input id="replace-text" value={replaceText} onChange={(e) => setReplaceText(e.target.value)} placeholder="Replace with" className="border border-[#E5E5E5] rounded px-3 py-1.5 bg-white text-sm w-44" />
            <button type="button" onClick={findNext} disabled={!findText || !activeTab} className="btn btn--secondary !py-1.5 !px-3 text-sm">Find next</button>
            <button type="button" onClick={replaceAll} disabled={!findText || !activeTab || readOnly} className="btn btn--secondary !py-1.5 !px-3 text-sm">Replace all</button>
            {findNotice && <span role="status" className="text-sm text-[var(--color-text-muted)]">{findNotice}</span>}
          </div>

          {activeTab ? (
            <div className="flex" style={{ height: 560 }}>
              <div
                ref={gutterRef}
                aria-hidden
                className="w-12 shrink-0 bg-[#F5F5F5] border-r border-[#E5E5E5] overflow-hidden py-3 text-right pr-2 font-mono text-sm leading-6 text-[var(--color-text-muted)] select-none"
              >
                {Array.from({ length: lineCount }, (_, i) => (
                  <div key={i + 1}>{i + 1}</div>
                ))}
              </div>
              <textarea
                ref={textareaRef}
                value={activeContent}
                onChange={(e) => editActive(e.target.value)}
                onScroll={(e) => {
                  if (gutterRef.current) gutterRef.current.scrollTop = e.currentTarget.scrollTop;
                }}
                readOnly={readOnly}
                spellCheck={false}
                wrap="off"
                aria-label={`Editing ${activeTab}`}
                className="flex-1 p-3 font-mono text-sm leading-6 outline-none resize-none whitespace-pre overflow-auto"
              />
            </div>
          ) : (
            <p className="p-10 text-center text-[var(--color-text-muted)]">Open a file from the tree to start editing.</p>
          )}
          {activeTab && (
            <p className="text-xs text-[var(--color-text-muted)] px-3 py-2 border-t border-[#E5E5E5]">
              {activeTab} · {lineCount} line{lineCount === 1 ? "" : "s"} · {new Blob([activeContent]).size.toLocaleString()} bytes
              {dirty ? " · unsaved changes" : ""}
            </p>
          )}
        </div>
      </div>

      {/* Rename dialog */}
      {renameTarget && (
        <Modal title={`Rename “${renameTarget}”`} onClose={() => setRenameTarget(null)}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              renameFile();
            }}
          >
            <label className="block text-sm font-semibold mt-2">
              New path
              <input value={renameValue} onChange={(e) => setRenameValue(e.target.value)} className="border border-[#E5E5E5] rounded px-3 py-2 bg-white w-full mt-1 font-mono text-sm" />
            </label>
            <p className="text-xs text-[var(--color-text-muted)] mt-2">References to this file in other files are not updated automatically — check them after renaming.</p>
            <div className="flex gap-3 mt-5 justify-end">
              <button type="button" onClick={() => setRenameTarget(null)} className="btn btn--secondary">Cancel</button>
              <button type="submit" className="btn">Rename</button>
            </div>
          </form>
        </Modal>
      )}

      {/* Delete confirm */}
      {confirmDelete && (
        <Modal title={`Delete “${confirmDelete}”?`} onClose={() => setConfirmDelete(null)}>
          <p className="text-sm text-[var(--color-text-muted)] mt-2">
            The file is removed from the theme on save. No template or snippet references this file, but the theme check will fail if a required file is missing — run “Run theme check” after saving.
          </p>
          <div className="flex gap-3 mt-5 justify-end">
            <button type="button" onClick={() => setConfirmDelete(null)} className="btn btn--secondary">Cancel</button>
            <button type="button" onClick={() => doDelete(confirmDelete)} className="btn">Delete file</button>
          </div>
        </Modal>
      )}

      {/* Blocked delete */}
      {blockedDelete && (
        <Modal title={`Cannot delete “${blockedDelete.path}”`} onClose={() => setBlockedDelete(null)}>
          <p className="text-sm text-[var(--color-text-muted)] mt-2">This file is still referenced:</p>
          <ul className="list-disc pl-5 mt-2 text-sm space-y-1">
            {blockedDelete.refs.map((r) => (
              <li key={r} className="font-mono text-xs break-all">{r}</li>
            ))}
          </ul>
          <p className="text-sm mt-3">Remove the references first, then delete the file.</p>
          <div className="flex gap-3 mt-5 justify-end">
            <button type="button" onClick={() => setBlockedDelete(null)} className="btn">Close</button>
          </div>
        </Modal>
      )}
    </div>
  );
}
