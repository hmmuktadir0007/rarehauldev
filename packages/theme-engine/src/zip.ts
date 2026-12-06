/**
 * Theme ZIP import/export — spec §3A.10 / §3A.11.
 * Upload validation: structure (required files), size, file types
 * (no executables or disallowed types), schema validity, no forbidden
 * files (no .env, no credentials, nothing outside the theme tree).
 * Export produces a ZIP of the theme files.
 */
import JSZip from "jszip";
import { findMissingThemeFiles, REQUIRED_THEME_FILES } from "./index";
import { validateSectionSchema } from "./schema";
import { splitSchema } from "./engine";

export const MAX_ZIP_BYTES = 10 * 1024 * 1024;
export const MAX_FILE_BYTES = 512 * 1024;

const ALLOWED_EXTENSIONS = new Set([
  ".liquid", ".json", ".css", ".js", ".svg", ".png", ".jpg", ".jpeg",
  ".webp", ".avif", ".gif", ".woff", ".woff2", ".ttf", ".otf", ".md",
]);

const FORBIDDEN_NAMES = new Set([
  ".env", ".env.local", "credentials.json", "id_rsa", "id_ed25519",
  ".gitignore", ".gitmodules",
]);

export interface ZipValidationResult {
  ok: boolean;
  errors: string[];
  files?: Record<string, string>;
}

/** Validate an uploaded theme ZIP (buffer). Text files are returned as strings. */
export async function validateThemeZip(buffer: Buffer): Promise<ZipValidationResult> {
  const errors: string[] = [];
  if (buffer.length > MAX_ZIP_BYTES) {
    return { ok: false, errors: [`ZIP exceeds the ${MAX_ZIP_BYTES / 1024 / 1024} MB limit`] };
  }
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(buffer);
  } catch {
    return { ok: false, errors: ["File is not a valid ZIP archive"] };
  }
  const files: Record<string, string> = {};
  const textPaths: string[] = [];
  // Theme ZIPs are usually wrapped in a single top-level folder
  // (exportThemeZip does this); strip it so paths match the theme tree.
  const entryPaths = Object.keys(zip.files).filter((p) => !zip.files[p].dir);
  const firstSegments = new Set(entryPaths.map((p) => p.split("/")[0]));
  const stripPrefix =
    entryPaths.length > 0 &&
    entryPaths.every((p) => p.includes("/")) &&
    firstSegments.size === 1
      ? `${[...firstSegments][0]}/`
      : "";
  for (const [rawPath, entry] of Object.entries(zip.files)) {
    if (entry.dir) continue;
    const path = stripPrefix && rawPath.startsWith(stripPrefix) ? rawPath.slice(stripPrefix.length) : rawPath;
    const base = path.split("/").pop() ?? "";
    if (FORBIDDEN_NAMES.has(base) || path.includes("..") || path.startsWith("/")) {
      errors.push(`Forbidden file in ZIP: ${path}`);
      continue;
    }
    const ext = base.includes(".") ? base.slice(base.lastIndexOf(".")) : "";
    if (!ALLOWED_EXTENSIONS.has(ext.toLowerCase())) {
      errors.push(`Disallowed file type in ZIP: ${path} (${ext || "no extension"})`);
      continue;
    }
    const data = await entry.async("nodebuffer");
    if (data.length > MAX_FILE_BYTES) {
      errors.push(`File exceeds the ${MAX_FILE_BYTES / 1024} KB limit: ${path}`);
      continue;
    }
    if ([".liquid", ".json", ".css", ".js", ".svg", ".md"].includes(ext.toLowerCase())) {
      textPaths.push(path);
      files[path] = data.toString("utf8");
    } else {
      // Binary assets (images/fonts) are stored as base64 placeholders in
      // the file map — the service layer rejects binary uploads for now.
      errors.push(`Binary asset not supported in ZIP import (upload images via the editor instead): ${path}`);
    }
  }
  void textPaths;
  if (errors.length) return { ok: false, errors };

  const missing = findMissingThemeFiles(Object.keys(files));
  if (missing.length) {
    return {
      ok: false,
      errors: [`ZIP is missing required files: ${missing.join(", ")}`],
    };
  }
  // Schema validity for every section.
  for (const [path, content] of Object.entries(files)) {
    if (!path.startsWith("sections/") || !path.endsWith(".liquid")) continue;
    const { schemaJson, schemaError } = splitSchema(content);
    if (schemaError) {
      errors.push(`${path}: schema is not valid JSON (${schemaError})`);
    } else if (schemaJson) {
      const r = validateSectionSchema(schemaJson);
      if (!r.ok) errors.push(...r.errors.map((e) => `${path}: ${e}`));
    }
  }
  if (errors.length) return { ok: false, errors };
  return { ok: true, errors: [], files };
}

/** Export a theme file map as a ZIP buffer. */
export async function exportThemeZip(
  files: Record<string, string>,
  themeName: string,
): Promise<Buffer> {
  const zip = new JSZip();
  const root = zip.folder(themeName.replace(/[^a-z0-9-]/gi, "-").toLowerCase() || "theme");
  if (!root) throw new Error("Could not create ZIP folder");
  for (const [path, content] of Object.entries(files)) {
    root.file(path, content);
  }
  return zip.generateAsync({ type: "nodebuffer" });
}

export { REQUIRED_THEME_FILES };
