/**
 * Dev workflow: sync the repo theme (themes/default) into the live
 * "Default" theme in Postgres, as a new version (with an audit entry).
 *
 * Why this exists: the storefront renders from the live theme's file map
 * in Postgres, not from the repo. Editing a theme file in the repo does
 * not change the live theme. On a fresh database the library seeds Default
 * from the repo on first use, but once a live theme exists you need this
 * sync (or a ZIP upload / the code editor) to push repo edits live.
 *
 * Flow (the live theme can never be edited in place): create a new draft
 * from the repo files, publish it (the old live theme is demoted to a
 * draft), then delete the old theme so the library stays tidy.
 *
 * Usage:
 *   ADMIN_EMAIL=admin@store.local ADMIN_PASSWORD=$ADMIN_SEED_PASSWORD \
 *   node scripts/reseed-theme.mjs [http://localhost:3000]
 */
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const BASE = process.argv[2] ?? "http://localhost:3000";
const EMAIL = process.env.ADMIN_EMAIL ?? "admin@store.local";
const PASSWORD = process.env.ADMIN_PASSWORD;
if (!PASSWORD) {
  console.error("Set ADMIN_PASSWORD (the seed admin password) before running.");
  process.exit(2);
}

const THEME_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "themes", "default");

async function readThemeDir(dir, base = "") {
  const out = {};
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const rel = base ? `${base}/${entry.name}` : entry.name;
    if (entry.isDirectory()) Object.assign(out, await readThemeDir(full, rel));
    else out[rel] = await readFile(full, "utf8");
  }
  return out;
}

async function login() {
  const csrfRes = await fetch(`${BASE}/api/auth/csrf`);
  const { csrfToken } = await csrfRes.json();
  const csrfCookie = (csrfRes.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).join("; ");
  const loginRes = await fetch(`${BASE}/api/auth/callback/credentials`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Cookie: csrfCookie },
    body: new URLSearchParams({ csrfToken, email: EMAIL, password: PASSWORD }),
    redirect: "manual",
  });
  const sessionCookie = (loginRes.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).join("; ");
  if (loginRes.status !== 302 || !sessionCookie) {
    console.error(`Login failed: HTTP ${loginRes.status}`);
    process.exit(1);
  }
  return { Cookie: sessionCookie };
}

async function api(headers, method, p, body) {
  const res = await fetch(`${BASE}${p}`, {
    method,
    headers: { ...headers, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON */ }
  return { status: res.status, json, text };
}

async function main() {
  const headers = await login();
  const list = await api(headers, "GET", "/api/admin/themes");
  if (list.status !== 200) {
    console.error(`Themes list failed: HTTP ${list.status} ${list.text.slice(0, 200)}`);
    process.exit(1);
  }
  const def = (list.json?.themes ?? []).find((t) => t.name === "Default");
  if (!def) {
    console.error("No Default theme found (seeding should have created one).");
    process.exit(1);
  }
  const files = await readThemeDir(THEME_DIR);
  console.log(`Read ${Object.keys(files).length} repo theme files.`);
  // The live theme cannot be edited in place: create a draft from the repo
  // files, publish it, then delete the old live theme (now a draft).
  const created = await api(headers, "POST", "/api/admin/themes", { name: "Default", files });
  if (created.status !== 201 || !created.json?.id) {
    console.error(`Create draft failed: HTTP ${created.status} ${created.text.slice(0, 300)}`);
    process.exit(1);
  }
  const published = await api(headers, "POST", `/api/admin/themes/${created.json.id}/publish`, {});
  if (published.status !== 200 || published.json?.ok !== true) {
    console.error(`Publish failed: HTTP ${published.status} ${published.text.slice(0, 300)}`);
    process.exit(1);
  }
  const removed = await api(headers, "DELETE", `/api/admin/themes/${def.id}`);
  if (removed.status !== 200) {
    console.warn(`Published, but the old theme could not be deleted (HTTP ${removed.status}) — remove it in the library.`);
  }
  console.log(`OK — live theme "Default" now matches the repo files (new id ${created.json.id}).`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
