/** Read a theme directory from disk into a file map (seed / ZIP import). */
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

export async function readThemeDir(dir: string, base = ""): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const rel = base ? `${base}/${entry.name}` : entry.name;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) Object.assign(out, await readThemeDir(full, rel));
    else out[rel] = await readFile(full, "utf8");
  }
  return out;
}

export function defaultThemeDir(): string {
  return path.join(process.cwd(), "..", "..", "themes", "default");
}
