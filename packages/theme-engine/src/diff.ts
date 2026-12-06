/**
 * Version diff — a small line-based diff for theme version history
 * (§3A.11). Returns per-file added/removed line counts plus a unified
 * text preview for the diff view. Not a full Myers diff; it is enough
 * for short theme files and is fully tested.
 */

export interface FileDiff {
  path: string;
  status: "added" | "removed" | "changed" | "unchanged";
  addedLines: number;
  removedLines: number;
  preview: string[];
}

export function diffFiles(
  before: Record<string, string>,
  after: Record<string, string>,
  maxPreviewLines = 40,
): FileDiff[] {
  const paths = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
  const out: FileDiff[] = [];
  for (const path of paths) {
    const a = before[path];
    const b = after[path];
    if (a === undefined) {
      out.push({
        path, status: "added",
        addedLines: b.split("\n").length, removedLines: 0,
        preview: b.split("\n").slice(0, maxPreviewLines).map((l) => `+ ${l}`),
      });
      continue;
    }
    if (b === undefined) {
      out.push({
        path, status: "removed",
        addedLines: 0, removedLines: a.split("\n").length,
        preview: a.split("\n").slice(0, maxPreviewLines).map((l) => `- ${l}`),
      });
      continue;
    }
    if (a === b) {
      out.push({ path, status: "unchanged", addedLines: 0, removedLines: 0, preview: [] });
      continue;
    }
    const aLines = a.split("\n");
    const bLines = b.split("\n");
    const aSet = new Set(aLines);
    const bSet = new Set(bLines);
    const added = bLines.filter((l) => !aSet.has(l));
    const removed = aLines.filter((l) => !bSet.has(l));
    const preview: string[] = [];
    for (const l of removed.slice(0, 20)) preview.push(`- ${l}`);
    for (const l of added.slice(0, 20)) preview.push(`+ ${l}`);
    out.push({
      path, status: "changed",
      addedLines: added.length, removedLines: removed.length,
      preview: preview.slice(0, maxPreviewLines),
    });
  }
  return out;
}

/** One-line summary of changed files for a version record. */
export function summarizeChanges(before: Record<string, string>, after: Record<string, string>): string {
  const diffs = diffFiles(before, after).filter((d) => d.status !== "unchanged");
  if (diffs.length === 0) return "No file changes";
  const parts = diffs.slice(0, 5).map((d) => `${d.path} (${d.status})`);
  const extra = diffs.length > 5 ? ` +${diffs.length - 5} more` : "";
  return parts.join(", ") + extra;
}
