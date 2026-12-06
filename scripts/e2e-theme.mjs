#!/usr/bin/env node
/**
 * Scripted end-to-end check for Phase 3A (theme engine), Playwright-free,
 * like scripts/e2e-storefront.mjs.
 *
 * Against a running storefront (default http://localhost:3000), as the
 * seed admin (ADMIN_EMAIL / ADMIN_PASSWORD):
 *   1. Themes library seeds the Default theme.
 *   2. Duplicate it to a draft; edit the draft via the API (the editor
 *      flow): reorder the home sections, change a hero slide headline,
 *      change the primary colour, change the product-card badge style.
 *   3. Preview the draft (preview token) — the changes show.
 *   4. Publish — the live home page reflects the changes and renders
 *      through the Liquid engine (data-section-type markers).
 *   5. Break a Liquid file in a new draft copy — publishing is blocked
 *      (422) and the live site is unchanged.
 *   6. Linter: the live theme validates with zero errors.
 *   7. Roll back the published theme to version 1 — the live home shows
 *      the original headline again.
 *   8. Cleanup: publish the original Default theme again and delete the
 *      test drafts, so the live theme is Default as before.
 *
 * What this does NOT cover: dragging sections in the visual editor UI
 * or typing in the code editor in a real browser — those flows are
 * exercised at the API level here (the editor UI calls the same
 * endpoints), and the manual acceptance flow covers the browser
 * click-through. The linter, schema validation, ZIP validation and
 * §3A.14 edge cases are unit/integration-tested in
 * packages/theme-engine and packages/db.
 *
 * Usage:
 *   ADMIN_EMAIL=admin@store.local ADMIN_PASSWORD=$ADMIN_SEED_PASSWORD \
 *   node scripts/e2e-theme.mjs [http://localhost:3000]
 */
const BASE = process.argv[2] ?? "http://localhost:3000";
const EMAIL = process.env.ADMIN_EMAIL ?? "admin@store.local";
const PASSWORD = process.env.ADMIN_PASSWORD;
if (!PASSWORD) {
  console.error("Set ADMIN_PASSWORD (the seed admin password) before running.");
  process.exit(2);
}

const NEW_HEADLINE = "E2E Theme Test Headline";
const NEW_COLOUR = "#0E7C7B";
const ORIGINAL_HEADLINE = "Wear it your way.";
const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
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
  check("credentials login returns a session cookie", loginRes.status === 302 && sessionCookie.length > 0, `HTTP ${loginRes.status}`);
  if (!sessionCookie) process.exit(1);
  return { Cookie: sessionCookie };
}

async function api(headers, method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { ...headers, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON (should not happen) */ }
  return { status: res.status, json, text };
}

async function main() {
  const headers = await login();
  let draftId = null;
  let brokenId = null;
  let defaultId = null;

  // --- 1. Library seeds Default ------------------------------------------
  const list = await api(headers, "GET", "/api/admin/themes");
  check("themes library lists themes", list.status === 200 && Array.isArray(list.json?.themes), `HTTP ${list.status}`);
  const def = (list.json?.themes ?? []).find((t) => t.name === "Default");
  check("Default theme seeded in the library", Boolean(def), def ? `id ${def.id}` : "missing");
  if (!def) process.exit(1);
  defaultId = def.id;

  const detail = await api(headers, "GET", `/api/admin/themes/${defaultId}`);
  const files = detail.json?.theme?.files ?? {};
  check("Default theme files load", Object.keys(files).length > 40, `${Object.keys(files).length} files`);

  // --- 2. Duplicate + edit the draft (editor flow, API level) ------------
  const dup = await api(headers, "POST", `/api/admin/themes/${defaultId}/duplicate`, { name: "E2E Theme Draft" });
  check("duplicate Default to a draft", dup.status === 201 && Boolean(dup.json?.id), `HTTP ${dup.status}`);
  draftId = dup.json?.id;
  if (!draftId) process.exit(1);

  // Reorder home sections: newsletter first, hero last; new headline,
  // new primary colour, square badges.
  const settings = JSON.parse(files["config/settings_data.json"]);
  settings.hero_slides[0].headline = NEW_HEADLINE;
  settings.color_primary = NEW_COLOUR;
  settings.card_badge_style = "square";
  const indexTemplate = JSON.parse(files["templates/index.json"]);
  indexTemplate.order = ["newsletter", "rail-new", "tiles", "rail-sale", "hero", "announcement-bar"];
  const edited = {
    ...files,
    "config/settings_data.json": JSON.stringify(settings, null, 2),
    "templates/index.json": JSON.stringify(indexTemplate, null, 2),
  };
  const save = await api(headers, "PUT", `/api/admin/themes/${draftId}/files`, { files: edited, summary: "E2E: reorder + hero + colour + badges" });
  check("save draft files creates version 2", save.status === 200 && save.json?.version === 2, `HTTP ${save.status} v${save.json?.version}`);

  // --- 3. Preview the draft ----------------------------------------------
  const tokenRes = await api(headers, "POST", `/api/admin/themes/${draftId}/preview-token`, {});
  check("preview token created", tokenRes.status === 200 && Boolean(tokenRes.json?.token), `HTTP ${tokenRes.status}`);
  const token = tokenRes.json?.token;
  const preview = await fetch(`${BASE}/?preview_theme=${token}`);
  const previewText = await preview.text();
  check("preview home returns 200", preview.status === 200, `HTTP ${preview.status}`);
  check("preview shows the new hero headline", previewText.includes(NEW_HEADLINE));
  check("preview renders through Liquid (section markers)", previewText.includes('data-section-type="hero-carousel"'));
  const newsletterIdx = previewText.indexOf("newsletter");
  const heroIdx = previewText.indexOf(NEW_HEADLINE);
  check("preview respects the new section order (newsletter before hero)", newsletterIdx > -1 && heroIdx > -1 && newsletterIdx < heroIdx);

  // --- 4. Publish — live site reflects it ---------------------------------
  const validate = await api(headers, "POST", `/api/admin/themes/${draftId}/validate`, {});
  check("draft passes the publish validation", validate.status === 200 && validate.json?.ok === true, `errors: ${(validate.json?.errors ?? []).join("; ") || "none"}`);
  const publish = await api(headers, "POST", `/api/admin/themes/${draftId}/publish`, {});
  check("publish succeeds", publish.status === 200 && publish.json?.ok === true, `HTTP ${publish.status}`);
  const live = await fetch(`${BASE}/`);
  const liveText = await live.text();
  check("live home returns 200 after publish", live.status === 200, `HTTP ${live.status}`);
  check("live home shows the new hero headline", liveText.includes(NEW_HEADLINE));
  check("live home uses the new primary colour", liveText.includes(NEW_COLOUR));
  check("live home renders through Liquid", liveText.includes('data-section-type="hero-carousel"'));
  check("live home uses the square badge style", liveText.includes("badge--square"));

  // --- 5. Broken Liquid blocks publishing; live site unchanged ------------
  const brokenDup = await api(headers, "POST", `/api/admin/themes/${defaultId}/duplicate`, { name: "E2E Broken Draft" });
  brokenId = brokenDup.json?.id;
  const brokenFiles = { ...files, "sections/hero-carousel.liquid": "{{ x | nosuchfilter }}\n{% schema %}{\"name\": \"Hero\", \"settings\": []}{% endschema %}" };
  await api(headers, "PUT", `/api/admin/themes/${brokenId}/files`, { files: brokenFiles, summary: "E2E: broken Liquid" });
  const brokenPublish = await api(headers, "POST", `/api/admin/themes/${brokenId}/publish`, {});
  check("broken Liquid blocks publishing (422)", brokenPublish.status === 422 && brokenPublish.json?.ok === false, `HTTP ${brokenPublish.status}`);
  check("publish failure names the error", JSON.stringify(brokenPublish.json?.check?.errors ?? []).includes("nosuchfilter"));
  const liveAfterBreak = await fetch(`${BASE}/`);
  const liveAfterBreakText = await liveAfterBreak.text();
  check("live site unchanged after blocked publish", liveAfterBreakText.includes(NEW_HEADLINE) && liveAfterBreakText.includes(NEW_COLOUR));

  // --- 6. Linter: zero errors on the live theme ---------------------------
  const liveValidate = await api(headers, "POST", `/api/admin/themes/${draftId}/validate`, {});
  check("live theme passes the linter with zero errors", liveValidate.json?.ok === true && (liveValidate.json?.errors ?? []).length === 0, `errors: ${(liveValidate.json?.errors ?? []).join("; ") || "none"}`);

  // --- 7. Rollback restores the original headline -------------------------
  const rollback = await api(headers, "POST", `/api/admin/themes/${draftId}/rollback`, { version: 1 });
  check("rollback to version 1 succeeds", rollback.status === 200 && rollback.json?.ok === true, `HTTP ${rollback.status}`);
  const liveAfterRollback = await fetch(`${BASE}/`);
  const liveAfterRollbackText = await liveAfterRollback.text();
  check("live home shows the original headline after rollback", liveAfterRollbackText.includes(ORIGINAL_HEADLINE) && !liveAfterRollbackText.includes(NEW_HEADLINE));

  // --- 8. Cleanup: Default live again, test drafts deleted ----------------
  const republish = await api(headers, "POST", `/api/admin/themes/${defaultId}/publish`, {});
  check("original Default theme published again", republish.status === 200 && republish.json?.ok === true, `HTTP ${republish.status}`);
  const delDraft = await api(headers, "DELETE", `/api/admin/themes/${draftId}`);
  check("test draft deleted", delDraft.status === 200, `HTTP ${delDraft.status}`);
  const delBroken = await api(headers, "DELETE", `/api/admin/themes/${brokenId}`);
  check("broken test draft deleted", delBroken.status === 200, `HTTP ${delBroken.status}`);
  const finalHome = await fetch(`${BASE}/`);
  const finalHomeText = await finalHome.text();
  check("final live home is the original Default theme", finalHome.status === 200 && finalHomeText.includes(ORIGINAL_HEADLINE));

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);
  if (failed.length) {
    console.log("FAILED:", failed.map((f) => f.name).join("; "));
    process.exit(1);
  }
}

main().catch((err) => {
  console.error("E2E crashed:", err);
  process.exit(1);
});
