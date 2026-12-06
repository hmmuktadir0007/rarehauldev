/**
 * Hardening E2E — spec §14 (security) + §17 auto-rollback, against a freshly
 * started production server (cold-start discipline).
 *
 * Covers, over real HTTP where the behaviour lives:
 *  1. CSP headers on home / PDP / admin login (nonce, no unsafe-inline in
 *     script-src), plus the x-nonce header Next.js applies to its scripts.
 *  2. CSRF origin check on a mutating admin API route (evil Origin → 403,
 *     same-origin unauthenticated → 401, i.e. CSRF passed, auth gate hit).
 *  3. Login rate limiting: 5 failed logins then a 6th is rate-limited
 *     (distinguishable from a wrong password), per-account AND per-IP, while
 *     the seed admin from the real IP still logs in. Uses a fresh throwaway
 *     email + a random documentation IP each run so it can never lock the
 *     seed admin or contaminate another run.
 *  4. Session expiry per account type, by decoding the real session cookie
 *     with @auth/core/jwt: staff exp-iat = 3600, customer exp-iat = 30 days.
 *  5. Security settings page renders and states the CAPTCHA position honestly.
 *  6. Auto-rollback end to end: a published test theme, a simulated 30%
 *     render-error spike, the rollback + its audit entry, then restore the
 *     real live theme. (The db test proves the same logic with the
 *     Security-settings threshold; this proves it through the live stack.)
 *
 * Usage:
 *   ADMIN_PASSWORD=<seed admin password> npx tsx --env-file=.env scripts/e2e-hardening.mjs [http://localhost:3000]
 * ADMIN_PASSWORD defaults to ADMIN_SEED_PASSWORD from .env.
 */
import { decode } from "@auth/core/jwt";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { prisma } from "@ecommerce/db/client";
import {
  createTheme,
  publishTheme,
  saveThemeFiles,
  getLiveTheme,
  logRender,
  checkAutoRollback,
  rollbackTheme,
  deleteTheme,
} from "@ecommerce/db/themes";
import { getSecuritySettings } from "@ecommerce/db/settings";
import { hashPassword } from "@ecommerce/core/password";

const BASE = process.argv[2] ?? "http://localhost:3000";
const REPO_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

let passed = 0;
let failed = 0;
function check(ok, name, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
}

async function envValue(key) {
  const text = await readFile(path.join(REPO_ROOT, ".env"), "utf-8").catch(() => "");
  const m = text.match(new RegExp(`^${key}="([^"]*)"`, "m")) ?? text.match(new RegExp(`^${key}=([^\n]*)`, "m"));
  return m ? m[1].trim() : "";
}
async function appEnvValue(key) {
  const text = await readFile(path.join(REPO_ROOT, "apps", "storefront", ".env"), "utf-8").catch(() => "");
  const m = text.match(new RegExp(`^${key}="([^"]*)"`, "m")) ?? text.match(new RegExp(`^${key}=([^\n]*)`, "m"));
  return m ? m[1].trim() : "";
}

async function credentialsLogin(email, password, extraHeaders = {}) {
  const csrfRes = await fetch(`${BASE}/api/auth/csrf`);
  const { csrfToken } = await csrfRes.json();
  const csrfCookie = (csrfRes.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).join("; ");
  const res = await fetch(`${BASE}/api/auth/callback/credentials`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Cookie: csrfCookie, ...extraHeaders },
    body: new URLSearchParams({ csrfToken, email, password }),
    redirect: "manual",
  });
  const sessionCookie = (res.headers.getSetCookie?.() ?? []).find((c) => c.startsWith("authjs.session-token="));
  return {
    status: res.status,
    location: res.headers.get("location") ?? "",
    sessionToken: sessionCookie?.split(";")[0].split("=")[1] ?? null,
    cookieHeader: sessionCookie?.split(";")[0] ?? "",
  };
}

async function readThemeDir(dir, base = "") {
  const out = {};
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const rel = base ? `${base}/${entry.name}` : entry.name;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) Object.assign(out, await readThemeDir(full, rel));
    else out[rel] = await readFile(full, "utf8");
  }
  return out;
}

async function main() {
  const adminPassword = process.env.ADMIN_PASSWORD ?? (await envValue("ADMIN_SEED_PASSWORD"));
  const secret = await appEnvValue("NEXTAUTH_SECRET");
  if (!adminPassword || !secret) throw new Error("Need ADMIN_PASSWORD (or ADMIN_SEED_PASSWORD in .env) and NEXTAUTH_SECRET in apps/storefront/.env");

  // --- 1. CSP headers -----------------------------------------------------
  for (const [name, url] of [["home", "/"], ["PDP", "/products/classic-cotton-tee"], ["admin login", "/admin/login"]]) {
    const res = await fetch(`${BASE}${url}`);
    const csp = res.headers.get("content-security-policy") ?? "";
    check(res.status === 200, `CSP: ${name} returns 200`, `got ${res.status}`);
    check(csp.length > 0, `CSP: ${name} sends a Content-Security-Policy header`);
    const scriptSrc = (csp.match(/script-src[^;]*/) ?? [""])[0];
    check(scriptSrc.includes("'nonce-"), `CSP: ${name} script-src carries a nonce`, scriptSrc);
    check(!scriptSrc.includes("unsafe-inline"), `CSP: ${name} script-src has no 'unsafe-inline'`, scriptSrc);
    check(!csp.includes("unsafe-eval"), `CSP: ${name} policy has no 'unsafe-eval'`);
    check(csp.includes("object-src 'none'"), `CSP: ${name} blocks plugins (object-src 'none')`);
    check((res.headers.get("x-nonce") ?? "").length > 0, `CSP: ${name} sends x-nonce for Next.js scripts`);
    check(csp.includes("frame-ancestors 'none'"), `CSP: ${name} forbids framing (frame-ancestors 'none')`);
  }
  // No disallowed external domain may appear in script-src at all.
  const homeCsp = (await fetch(`${BASE}/`)).headers.get("content-security-policy") ?? "";
  check(!/script-src[^;]*https?:\/\//.test(homeCsp), "CSP: script-src allows no external domains");

  // --- 2. CSRF ------------------------------------------------------------
  const evil = await fetch(`${BASE}/api/admin/discounts`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://evil.example.com" },
    body: JSON.stringify({}),
  });
  check(evil.status === 403, "CSRF: cross-origin POST to an admin API route is rejected (403)", `got ${evil.status}`);
  const sameOrigin = await fetch(`${BASE}/api/admin/discounts`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: BASE },
    body: JSON.stringify({}),
  });
  check(sameOrigin.status === 401, "CSRF: same-origin unauthenticated POST passes CSRF and hits the auth gate (401)", `got ${sameOrigin.status}`);

  // --- 3. Login rate limiting ----------------------------------------------
  const probeEmail = `ratelimit-${Math.random().toString(36).slice(2, 10)}@example.com`;
  const probeIp = `203.0.113.${1 + Math.floor(Math.random() * 250)}`;
  const attempts = [];
  for (let i = 0; i < 5; i++) {
    const r = await credentialsLogin(probeEmail, "wrong-password-1", { "X-Forwarded-For": probeIp });
    attempts.push(r.location.includes("CredentialsSignin"));
  }
  check(attempts.every(Boolean), "Rate limit: first 5 failed logins return a wrong-password error", `${attempts.filter(Boolean).length}/5`);
  const sixth = await credentialsLogin(probeEmail, "wrong-password-1", { "X-Forwarded-For": probeIp });
  check(sixth.location.includes("error=Configuration"), "Rate limit: 6th failed login is rate-limited (distinguishable from wrong password)", sixth.location);
  const otherIpSameAccount = await credentialsLogin(probeEmail, "wrong-password-1", { "X-Forwarded-For": "203.0.113.250" });
  check(otherIpSameAccount.location.includes("error=Configuration"), "Rate limit: per-account limit holds from a different IP");
  const blockedIpOtherAccount = await credentialsLogin(`ratelimit-other-${Math.random().toString(36).slice(2, 8)}@example.com`, "wrong-password-1", { "X-Forwarded-For": probeIp });
  check(blockedIpOtherAccount.location.includes("error=Configuration"), "Rate limit: per-IP limit holds for a different account");
  const adminControl = await credentialsLogin("admin@store.local", adminPassword);
  check(adminControl.status === 302 && (adminControl.location === BASE || adminControl.location === `${BASE}/`) && Boolean(adminControl.sessionToken), "Rate limit: seed admin still logs in from the real IP", adminControl.location);

  // --- 4. Session expiry ----------------------------------------------------
  const staffPayload = await decode({ token: adminControl.sessionToken, secret, salt: "authjs.session-token" });
  check(staffPayload?.accountType === "staff", "Session: staff token carries accountType=staff", String(staffPayload?.accountType));
  check(staffPayload && staffPayload.exp - staffPayload.iat === 3600, "Session: staff token expires after 60 minutes", `exp-iat=${staffPayload ? staffPayload.exp - staffPayload.iat : "?"}`);

  const customerEmail = `e2e-hardening-${Date.now()}@example.com`;
  const customerPassword = "CustomerPass123";
  await prisma.customer.create({ data: { email: customerEmail, passwordHash: await hashPassword(customerPassword), firstName: "Hardening", lastName: "E2E" } });
  try {
    const customerLogin = await credentialsLogin(customerEmail, customerPassword);
    check(Boolean(customerLogin.sessionToken), "Session: throwaway customer can sign in");
    const customerPayload = customerLogin.sessionToken
      ? await decode({ token: customerLogin.sessionToken, secret, salt: "authjs.session-token" })
      : null;
    check(customerPayload?.accountType === "customer", "Session: customer token carries accountType=customer", String(customerPayload?.accountType));
    check(customerPayload && customerPayload.exp - customerPayload.iat === 30 * 24 * 3600, "Session: customer token expires after 30 days", `exp-iat=${customerPayload ? customerPayload.exp - customerPayload.iat : "?"}`);
  } finally {
    await prisma.customer.delete({ where: { email: customerEmail } });
  }

  // --- 5. Security settings page ---------------------------------------------
  const adminHeaders = { Cookie: adminControl.cookieHeader };
  const securityPage = await fetch(`${BASE}/admin/settings/security`, { headers: adminHeaders });
  const securityHtml = await securityPage.text();
  check(securityPage.status === 200, "Security settings: page renders for the admin", `got ${securityPage.status}`);
  check(securityHtml.includes("Not configured"), "Security settings: CAPTCHA provider honestly shown as not configured");
  check(securityHtml.includes("autoRollback") || securityHtml.includes("Auto-rollback") || securityHtml.includes("auto-rollback"), "Security settings: auto-rollback controls present");
  const security = await getSecuritySettings();
  check(security.captchaProvider === "none" && security.loginMaxFailures === 5 && security.loginLockoutMinutes === 15, "Security settings: defaults are 5 failures / 15 min lockout, no CAPTCHA provider", JSON.stringify(security));

  // --- 6. Auto-rollback end to end --------------------------------------------
  const liveBefore = await getLiveTheme();
  check(Boolean(liveBefore), "Auto-rollback: a live theme exists before the spike test", liveBefore ? liveBefore.name : "none");
  const actor = { id: "user-admin", name: "Admin" };
  const files = await readThemeDir(path.join(REPO_ROOT, "themes", "default"));
  const testThemeId = await createTheme("E2E Hardening Spike", files, actor);
  try {
    await saveThemeFiles(testThemeId, { ...files, "config/settings_data.json": JSON.stringify({ color_primary: "#00FF00" }) }, actor);
    const published = await publishTheme(testThemeId, actor);
    check(published.ok, "Auto-rollback: test theme publishes (live theme demoted)");
    for (let i = 0; i < 7; i++) await logRender(testThemeId, "index", true, null, 12);
    for (let i = 0; i < 3; i++) await logRender(testThemeId, "index", false, "boom", 5);
    const result = await checkAutoRollback(testThemeId, actor);
    check(result.rolledBack === true, "Auto-rollback: 30% error spike rolls the theme back", JSON.stringify(result));
    const audit = await prisma.auditLog.findFirst({ where: { action: "themes.auto_rollback", entityId: testThemeId }, orderBy: { createdAt: "desc" } });
    check(Boolean(audit), "Auto-rollback: an audit entry records the rollback", audit ? String(audit.id) : "none");
    const after = await prisma.theme.findUnique({ where: { id: testThemeId } });
    check(JSON.stringify((after?.files ?? {})["config/settings_data.json"] ?? "").includes("announcement_dismissible"), "Auto-rollback: live files reverted to the previous version");
  } finally {
    // Restore the real live theme and remove the test theme.
    if (liveBefore) {
      const restored = await publishTheme(liveBefore.id, actor);
      check(restored.ok, "Auto-rollback: real live theme restored after the spike");
    }
    const testTheme = await prisma.theme.findUnique({ where: { id: testThemeId } });
    if (testTheme?.status === "LIVE") await prisma.theme.update({ where: { id: testThemeId }, data: { status: "DRAFT" } });
    await deleteTheme(testThemeId, actor).catch(() => undefined);
  }

  await prisma.$disconnect();
  console.log(`\nHardening E2E: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error("Hardening E2E crashed:", err);
  process.exit(2);
});
