import { readdir } from "node:fs/promises";
import path from "node:path";
import { findMissingThemeFiles } from "@ecommerce/theme-engine";

/** Online Store (spec §3A): validates the default theme structure (§3A.12). */
async function listThemeFiles(dir: string, base = ""): Promise<string[]> {
  let out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const rel = base ? `${base}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out = out.concat(await listThemeFiles(path.join(dir, entry.name), rel));
    else out.push(rel);
  }
  return out;
}

export default async function AdminOnlineStorePage() {
  const themeDir = path.join(process.cwd(), "..", "..", "themes", "default");
  let files: string[] = [];
  let error: string | null = null;
  try {
    files = await listThemeFiles(themeDir);
  } catch {
    error = "Theme directory not found on this machine (themes/default).";
  }
  const missing = findMissingThemeFiles(files);
  return (
    <div>
      <h1 className="text-2xl font-extrabold">Online Store</h1>
      <p className="text-[#757575] mt-1">Theme editor, code editor, versions and ZIP import/export arrive in Phase 3A.</p>
      <div className="bg-white border border-[#E5E5E5] rounded-lg p-5 mt-6">
        <h2 className="font-bold">Default theme — structure check (§3A.12)</h2>
        {error ? (
          <p role="alert" className="text-sm text-[#D30005] mt-2">{error}</p>
        ) : missing.length === 0 ? (
          <p role="status" className="text-sm text-[#007D48] font-semibold mt-2">All required theme files are present ({files.length} files).</p>
        ) : (
          <div role="alert" className="mt-2 text-sm">
            <p className="text-[#D30005] font-semibold">Missing required files — theme cannot be published:</p>
            <ul className="list-disc pl-5 mt-1">{missing.map((f) => <li key={f} className="font-mono text-xs">{f}</li>)}</ul>
          </div>
        )}
        <p className="text-sm text-[#757575] mt-3">Live theme: <strong>Default</strong> (draft). Publishing flow arrives in Phase 3A.</p>
      </div>
    </div>
  );
}
