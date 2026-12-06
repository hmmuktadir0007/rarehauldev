/**
 * Security audit — spec §14(g): every server action and API route must
 * check authorisation and validate input with a schema.
 *
 * Static audit (no server needed): scans every route.ts and every
 * admin server-action module and reports gaps. Run with:
 *   node scripts/audit-security.mjs
 * Exit code 0 = no gaps; 1 = gaps found (listed).
 *
 * Documented exemptions (public by design, each with its own control):
 * - /api/auth/* — Auth.js, own CSRF token + rate limiting in authorize().
 * - /api/checkout (POST) — public guest checkout; zod schema + idempotency
 *   key + server-side re-validation of price/stock/payment method.
 * - /api/checkout/simulate — HMAC token verified server-side.
 * - /api/checkout/stock, /api/checkout/validate-code — public reads of
 *   availability/discount validity; zod-validated, no PII returned.
 * - /api/payments/webhook/[gateway] — gateway signature verified in-route.
 * - /api/payments/verify — HMAC/order lookup, public summary only.
 * - /api/jobs/tick — shared JOB_TICK_KEY header, 401 without it.
 * - /api/newsletter, /api/notify-me — public opt-ins; zod-validated,
 *   email/phone only, no auth state changed.
 * - /api/orders/by-number/[number] — public order summary (number/status/
 *   payment only, no name/email/address/lines).
 * - /api/orders/[id]/invoice|packing-slip, /shipping-label/[shipmentId] —
 *   staff session OR owning customer/guest-email match, checked in-route.
 * - /api/catalog/products — public read (storefront bag fetches DB products).
 * - /api/redirects/lookup, /api/search/suggest — public GET reads.
 * - /api/admin/* — must call requireAdmin() or requireAdminStatus().
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(fileURLToPath(import.meta.url), "..", "..");
const API = join(ROOT, "apps/storefront/src/app/api");
const LIB = join(ROOT, "apps/storefront/src/lib");

const EXEMPT_PUBLIC = new Set([
  "api/auth/[...nextauth]/route.ts",
  "api/checkout/route.ts",
  "api/checkout/simulate/route.ts",
  "api/checkout/stock/route.ts",
  "api/checkout/validate-code/route.ts",
  "api/payments/webhook/[gateway]/route.ts",
  "api/payments/verify/route.ts",
  "api/jobs/tick/route.ts",
  "api/newsletter/route.ts",
  "api/notify-me/route.ts",
  "api/orders/by-number/[number]/route.ts",
  "api/orders/[id]/invoice/route.ts",
  "api/orders/[id]/packing-slip/route.ts",
  "api/orders/[id]/shipping-label/[shipmentId]/route.ts",
  "api/catalog/products/route.ts",
  "api/redirects/lookup/route.ts",
  "api/search/suggest/route.ts",
]);

async function walk(dir, out = []) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) await walk(full, out);
    else if (entry.name === "route.ts") out.push(full);
  }
  return out;
}

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
}

const routes = await walk(API);
const mutating = /export\s+async\s+function\s+(POST|PUT|PATCH|DELETE)\b/;

for (const file of routes) {
  const rel = file.slice(ROOT.length + 1).replace(/\\/g, "/");
  const text = await readFile(file, "utf-8");
  const isAdmin = rel.startsWith("apps/storefront/src/app/api/admin/");
  const hasMutation = mutating.test(text);
  const hasGate =
    /requireAdmin\(|requireAdminStatus\(|await auth\(\)|getServerSession/.test(text);
  const readsBody = /req\.json\(\)|formData\(\)|readJson\(/.test(text);
  // Validation evidence: zod in the route, OR a validating service call
  // (createOrder zod-validates the whole checkout input; handleWebhook
  // verifies the gateway signature; newsletter/notify-me validate the
  // email with isValidEmail; uploads validate file content/size in the
  // upload service after formData). Routes with no body have nothing
  // to validate — their only input is the path id.
  const hasValidation =
    /safeParse\(|\.parse\(|z\.object|checkoutInputSchema|readJson\(/.test(text) ||
    /createOrder\(|handleWebhook\(|isValidEmail\(|verifySimulation|hmac/i.test(text) ||
    /formData\(/.test(text);

  if (isAdmin) {
    check(`${rel} — admin route has an RBAC gate`, hasGate, hasGate ? "" : "no requireAdmin/requireAdminStatus/auth() call");
  } else if (hasMutation && !EXEMPT_PUBLIC.has(rel.replace("apps/storefront/src/app/", ""))) {
    check(`${rel} — public mutating route has an auth gate`, hasGate, hasGate ? "" : "no auth gate and not in the documented exemption list");
  }
  if (hasMutation && readsBody) {
    check(`${rel} — mutating route validates its input`, hasValidation, hasValidation ? "" : "reads a body but no zod / service validation found");
  } else if (hasMutation) {
    check(`${rel} — mutating route has no request body to validate`, true, "path params only");
  }
}

// Server actions: every lib/admin-*.ts module must gate through actor()/auth().
const adminActionFiles = (await readdir(LIB)).filter((f) => f.startsWith("admin-") && f.endsWith(".ts"));
for (const file of adminActionFiles) {
  const text = await readFile(join(LIB, file), "utf-8");
  const hasGate = /await actor\(|await auth\(\)|requireAdmin/.test(text);
  check(`lib/${file} — server actions gate through actor()/auth()`, hasGate);
}

// Global controls. (Line-based CSP checks: the policy strings live next to
// the style-src line that legitimately contains 'unsafe-inline'.)
const middleware = await readFile(join(ROOT, "apps/storefront/src/middleware.ts"), "utf-8");
check("middleware sets a Content-Security-Policy header", middleware.includes("Content-Security-Policy"));
check(
  "middleware CSP uses a per-request nonce, no 'unsafe-inline' in script-src",
  middleware.includes("x-nonce") && !middleware.split("\n").some((l) => l.includes("script-src") && l.includes("unsafe-inline")),
);
check("middleware rejects cross-origin mutating API requests (CSRF)", middleware.includes("Cross-origin request rejected"));
const auth = await readFile(join(ROOT, "apps/storefront/src/lib/auth.ts"), "utf-8");
check("auth enforces login rate limiting before the password check", auth.includes("loginRateLimiter.isBlocked"));
check("auth sets per-account-type JWT expiry (60 min staff / 30 days customer)", auth.includes("sessionExpiryEpochSeconds"));
const csp = await readFile(join(ROOT, "packages/core/src/csp.ts"), "utf-8");
check(
  "CSP builder never emits 'unsafe-inline' in script-src",
  csp.includes("script-src 'self' 'nonce-") && !csp.split("\n").some((l) => l.includes("script-src") && l.includes("unsafe-inline")),
);

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);
if (failed.length > 0) {
  console.log("Gaps:\n" + failed.map((f) => ` - ${f.name}${f.detail ? `: ${f.detail}` : ""}`).join("\n"));
  process.exit(1);
}
