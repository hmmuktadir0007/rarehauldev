#!/usr/bin/env node
/**
 * Scripted end-to-end check for Phase 7 (import from other websites).
 * Playwright-free, same shape as scripts/e2e-batch.mjs.
 *
 * Against a FRESHLY STARTED production server (default http://localhost:3000)
 * — start it fresh before running, because the Phase 4 verification found a
 * cold-start probe race that only shows on a fresh server:
 *   npm run build && npm start
 * then, in another shell:
 *   ADMIN_PASSWORD=$ADMIN_SEED_PASSWORD
 *
 * What it checks:
 *   1. Source routes reject unauthenticated requests (401 JSON / 307 to login).
 *   2. Admin source pages return 200 while signed in (list, new, mappings,
 *      settings, job detail, item review).
 *   3. Manual CSV import → review queue → edit (title/price) → publish
 *      without the rights tick fails → publish with the tick succeeds →
 *      product live on the PDP with converted + marked-up prices.
 *   4. Manual JSON paste import of the same product shape (USD price →
 *      converted at the manual rate + markup + end-9 rounding).
 *   5. Duplicate detection on re-import with the three choices: the live
 *      price does NOT change on the prices-only path until approved, and
 *      DOES change after approval; "skip" leaves the live price alone.
 *      The re-import carries a field-level diff and a price-change alert.
 *   6. A blocked source is reported as blocked without stopping the batch:
 *      a local test HTTP server disallows /product in robots.txt while
 *      /allowed is fetchable — the batch imports the allowed page and
 *      blocks the other item, and the error CSV lists the blocked ref.
 *   7. Retry-failed items: a deterministically failing ref is retried to
 *      the limit of 3 (retry delays are forced past in the DB so the run
 *      does not wait 60s/120s/240s), and the job report contents are
 *      verified (totals, counts, duration, per-item list, error CSV).
 *
 * What this does NOT cover: clicking through the admin UI in a browser
 * (manual acceptance flow). The pages call the same server actions and
 * service functions verified here. No live fetch is ever made against
 * amazon.com, 1688.com or shein.com — the blocked-source check uses
 * only the local test server.
 *
 * Local-test-host note: the generic-page adapter accepts any http(s)
 * URL that is not an Amazon/1688/Shein host, so the 127.0.0.1 test
 * server needs no test-only allowance in production code (and none was
 * added). The adapter's robots.txt, rate-limit and JSON-LD rules all
 * apply to it exactly as they would to a public host.
 *
 * All E2E products/jobs/files created here are deleted at the end,
 * unless E2E_KEEP=1 is set. Import settings changed for the run
 * (markup 10%, USD rate 120) are always restored to their prior values.
 *
 * Run with tsx and the repo env file (plain node cannot resolve the
 * extensionless .ts imports in packages/db):
 *   npx tsx --env-file=.env scripts/e2e-import.mjs
 */
import { createServer } from "node:http";
import { rm } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const BASE = process.argv.find((a) => a.startsWith("http")) ?? "http://localhost:3000";
const KEEP = process.env.E2E_KEEP === "1";
const KEEP_FILE = "/tmp/rh-e2e-import-keep.json";
const EMAIL = process.env.ADMIN_EMAIL ?? "admin@store.local";
const PASSWORD = process.env.ADMIN_PASSWORD;
if (!PASSWORD) {
  console.error("Set ADMIN_PASSWORD (the seed admin password) before running.");
  process.exit(2);
}

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

const HEADER = "product_handle,title,description,status,brand,category_path,tags,option1_name,option2_name,option3_name,option1_value,option2_value,option3_value,sku,price,compare_at_price,stock,location,barcode,weight_grams,image_urls,image_alt,size_chart_name,seo_title,seo_description";
function csvRow(values) {
  return HEADER.split(",").map((c) => {
    const v = values[c] ?? "";
    return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
  }).join(",");
}

async function waitForJob(H, id, statuses, timeoutMs = 90_000) {
  const started = Date.now();
  for (;;) {
    const res = await fetch(`${BASE}/api/admin/sources/jobs/${id}`, { headers: H });
    const view = await res.json().catch(() => ({}));
    if (view.job && statuses.includes(view.job.status)) return view;
    if (Date.now() - started > timeoutMs) throw new Error(`job ${id} stuck at ${view.job?.status}`);
    await sleep(1000);
  }
}

async function main() {
  // The service layer stores uploads under process.cwd() + "/public".
  // The production server runs with cwd = apps/storefront, so run this
  // script from there too — otherwise files land in the repo-root
  // public/ tree and the server 404s them.
  const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
  process.chdir(join(REPO_ROOT, "apps/storefront"));
  const PUBLIC = join(REPO_ROOT, "apps/storefront/public");

  const { PrismaClient } = await import("@prisma/client");
  const prisma = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL } } });
  const src = await import("@ecommerce/db/source-imports");
  const settings = await import("@ecommerce/db/settings");
  const { default: sharp } = await import("sharp");

  const admin = await prisma.user.findUnique({ where: { email: EMAIL }, select: { id: true } });
  if (!admin) throw new Error(`Seed admin user ${EMAIL} not found — run db:seed first.`);
  const ACTOR = { id: admin.id, email: EMAIL, role: "Owner" };

  // Local image server: serves one good PNG; everything else 404s.
  const png = await sharp({ create: { width: 900, height: 900, channels: 3, background: { r: 30, g: 120, b: 200 } } }).png().toBuffer();
  const imageServer = createServer((req, res) => {
    if (req.url === "/tee.png") { res.writeHead(200, { "Content-Type": "image/png", "Content-Length": png.length }); res.end(png); }
    else { res.writeHead(404); res.end(); }
  });
  await new Promise((r) => imageServer.listen(0, "127.0.0.1", r));
  const imageBase = `http://127.0.0.1:${imageServer.address().port}`;

  // Local "source website": robots.txt disallows /product, allows
  // /allowed. Both pages carry JSON-LD Product data; only /allowed may
  // be fetched.
  const robotsServer = createServer((req, res) => {
    if (req.url === "/robots.txt") {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("User-agent: *\nDisallow: /product\nAllow: /allowed\n");
      return;
    }
    if (req.url === "/allowed" || req.url === "/product") {
      const name = req.url === "/allowed" ? "E2E Allowed Tee" : "E2E Blocked Tee";
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end(`<!doctype html><html><head><script type="application/ld+json">${JSON.stringify({
        "@context": "https://schema.org", "@type": "Product", name,
        description: `${name} description.`, image: `${imageBase}/tee.png`, sku: "E2E-ALLOWED-001",
        offers: { "@type": "Offer", price: "999.00", priceCurrency: "BDT", availability: "https://schema.org/InStock" },
      })}</script></head><body><h1>${name}</h1></body></html>`);
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((r) => robotsServer.listen(0, "127.0.0.1", r));
  const robotsBase = `http://127.0.0.1:${robotsServer.address().port}`;

  const createdHandles = [];
  const createdJobIds = [];
  const createdProductIds = [];
  let originalSettings = null;
  const today = new Date().toISOString().slice(0, 10);

  async function purgeTestData() {
    // State-independent start: remove this script's own leftovers so
    // "create" expectations hold even after an earlier E2E_KEEP=1 run.
    const stale = await prisma.product.findMany({
      where: { handle: { startsWith: "e2e-import-" } },
      select: { id: true, handle: true },
    });
    for (const p of stale) await rm(join(PUBLIC, "uploads", "products", p.id), { recursive: true, force: true }).catch(() => undefined);
    if (stale.length > 0) await prisma.product.deleteMany({ where: { handle: { startsWith: "e2e-import-" } } });
    const staleItems = await prisma.sourceImportItem.findMany({
      where: { OR: [{ ref: { contains: "E2E-IMPORT" } }, { ref: { contains: "e2e-import" } }, { ref: { contains: robotsBase } }] },
      select: { id: true, jobId: true },
    });
    const staleJobIds = [...new Set(staleItems.map((i) => i.jobId).filter(Boolean))];
    if (staleItems.length > 0) await prisma.sourceImportItem.deleteMany({ where: { id: { in: staleItems.map((i) => i.id) } } });
    for (const jobId of staleJobIds) {
      const remaining = await prisma.sourceImportItem.count({ where: { jobId } });
      if (remaining === 0) await prisma.importJob.deleteMany({ where: { id: jobId, kind: "source-import" } }).catch(() => undefined);
    }
  }

  try {
    await purgeTestData();

    // --- 1. Unauthenticated ---------------------------------------------
    const unauth = await fetch(`${BASE}/api/admin/sources/jobs`);
    check("sources jobs route rejects unauthenticated requests (401)", unauth.status === 401, `HTTP ${unauth.status}`);
    const unauthPage = await fetch(`${BASE}/admin/imports/sources`, { redirect: "manual" });
    check("admin sources page redirects signed-out visitors to login (307)", unauthPage.status === 307, `HTTP ${unauthPage.status}`);

    // --- 2. Auth.js credentials login ------------------------------------
    const H = await login();

    // --- 3. Admin pages (signed in) ---------------------------------------
    for (const path of ["/admin/imports/sources", "/admin/imports/sources/new", "/admin/imports/sources/mappings", "/admin/imports/sources/settings"]) {
      const r = await fetch(`${BASE}${path}`, { headers: H });
      check(`signed-in GET ${path} returns 200`, r.status === 200, `HTTP ${r.status}`);
    }
    const unauthCreate = await fetch(`${BASE}/api/admin/sources/jobs`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ adapterId: "manual-paste", refs: ["x"], onDuplicate: "skip" }) });
    check("create-job route rejects unauthenticated requests (401)", unauthCreate.status === 401, `HTTP ${unauthCreate.status}`);
    const badCreate = await fetch(`${BASE}/api/admin/sources/jobs`, { method: "POST", headers: { ...H, "Content-Type": "application/json" }, body: JSON.stringify({ adapterId: "nope", refs: ["x"] }) });
    check("create-job route rejects an unknown adapter (422)", badCreate.status === 422, `HTTP ${badCreate.status}`);

    // --- 4. Import settings for the run (restored in finally) -------------
    originalSettings = await settings.getImportSettings();
    await settings.updateImportSettings(
      { markupPct: 10, fixedFeePaisa: 0, rounding: "nearest10-end9", exchangeRates: { USD: { rate: 120, date: today } }, defaultAdapter: "manual-paste" },
      ACTOR,
    );
    const settingsRes = await fetch(`${BASE}/api/admin/sources/settings`, { headers: H });
    const settingsJson = await settingsRes.json().catch(() => ({}));
    check("settings route returns the markup + USD rate", settingsRes.status === 200 && settingsJson.settings?.markupPct === 10 && settingsJson.settings?.exchangeRates?.USD?.rate === 120, `HTTP ${settingsRes.status}`);

    // --- 5. (a) Manual CSV import -----------------------------------------
    const importCsv = [
      HEADER,
      csvRow({ product_handle: "e2e-import-tee", title: "E2E Import Tee", description: "Imported tee.", status: "draft", option1_name: "Size", option1_value: "M", sku: "E2E-IMPORT-TEE-M", price: "1250.00", stock: "10", weight_grams: "180", image_urls: `${imageBase}/tee.png`, image_alt: "E2E Import Tee" }),
    ].join("\n");
    const createRes = await fetch(`${BASE}/api/admin/sources/jobs`, {
      method: "POST", headers: { ...H, "Content-Type": "application/json" },
      body: JSON.stringify({ adapterId: "manual-paste", refs: [`manual:${importCsv}`], onDuplicate: "skip" }),
    });
    const createJson = await createRes.json().catch(() => ({}));
    check("create-job route accepts a manual CSV import (201 + jobId)", createRes.status === 201 && typeof createJson.jobId === "string", `HTTP ${createRes.status}`);
    const jobId = createJson.jobId;
    createdJobIds.push(jobId);
    const done = await waitForJob(H, jobId, ["completed", "failed"]);
    check("CSV import job completes", done.job.status === "completed", done.job.status);
    check("CSV import report: 1 imported, 0 failed", done.report.totals.imported === 1 && done.report.totals.failed === 0, JSON.stringify(done.report.totals));
    const [csvItem] = done.items;
    check("CSV item is imported with a draft", csvItem.status === "imported" && !!csvItem.draft, csvItem.status);
    // ৳1,250.00 → 125000 paisa × 1.10 markup = 137500 → end-9 → ৳1,379.
    check("CSV price converted + marked up + end-9 rounded (৳1,379)", csvItem.draft?.variants[0]?.finalPaisa === 137900 && csvItem.draft?.variants[0]?.convertedPaisa === 125000, `final=${csvItem.draft?.variants[0]?.finalPaisa} converted=${csvItem.draft?.variants[0]?.convertedPaisa}`);
    check("CSV draft flags the 100 g default weight", csvItem.draft?.variants[0]?.weightDefaulted === true && csvItem.draft?.variants[0]?.weightGrams === 100, `weight=${csvItem.draft?.variants[0]?.weightGrams}`);
    check("CSV draft carries the shipping warning", csvItem.draft?.variants[0]?.shippingWarning === true);
    const csvProduct = await prisma.product.findFirst({ where: { handle: "e2e-import-tee" }, include: { images: true } });
    if (csvProduct) createdProductIds.push(csvProduct.id);
    check("CSV import created a draft product with the downloaded image", csvProduct?.status === "draft" && csvProduct?.images.length === 1 && /\.webp$/.test(csvProduct.images[0].url), `status=${csvProduct?.status} images=${csvProduct?.images.length}`);
    createdHandles.push("e2e-import-tee");

    // Review page renders the price breakdown + shipping warning.
    const reviewPage = await fetch(`${BASE}/admin/imports/sources/items/${csvItem.id}`, { headers: H });
    const reviewHtml = await reviewPage.text();
    check("item review page renders with the shipping warning", reviewPage.status === 200 && reviewHtml.includes("Shipping and customs"), `HTTP ${reviewPage.status}`);

    // Edit the draft (title + price) via the route.
    const editRes = await fetch(`${BASE}/api/admin/sources/items/${csvItem.id}`, {
      method: "PATCH", headers: { ...H, "Content-Type": "application/json" },
      body: JSON.stringify({ title: "E2E Import Tee Edited", prices: { "E2E-IMPORT-TEE-M": 139900 } }),
    });
    const editJson = await editRes.json().catch(() => ({}));
    check("draft edit (title + price) saves", editRes.status === 200 && editJson.item?.draft?.title === "E2E Import Tee Edited" && editJson.item?.draft?.variants[0]?.finalPaisa === 139900, `HTTP ${editRes.status}`);
    const liveBeforePublish = await prisma.variant.findFirst({ where: { sku: "E2E-IMPORT-TEE-M" }, select: { pricePaisa: true } });
    check("draft edit applied the new price to the draft product", liveBeforePublish?.pricePaisa === 139900, `price=${liveBeforePublish?.pricePaisa}`);

    // (f) Publish without the rights tick must fail with a clear error.
    const noRights = await fetch(`${BASE}/api/admin/sources/items/${csvItem.id}/publish`, {
      method: "POST", headers: { ...H, "Content-Type": "application/json" }, body: JSON.stringify({ rightsConfirmed: false }),
    });
    const noRightsJson = await noRights.json().catch(() => ({}));
    check("publish without the rights tick fails (422, rights error)", noRights.status === 422 && /rights/i.test(String(noRightsJson.error ?? "")), `HTTP ${noRights.status} ${noRightsJson.error ?? ""}`);
    const stillDraft = await prisma.product.findFirst({ where: { handle: "e2e-import-tee" }, select: { status: true } });
    check("product stays a draft after the refused publish", stillDraft?.status === "draft", stillDraft?.status);

    const pubRes = await fetch(`${BASE}/api/admin/sources/items/${csvItem.id}/publish`, {
      method: "POST", headers: { ...H, "Content-Type": "application/json" }, body: JSON.stringify({ rightsConfirmed: true }),
    });
    check("publish with the rights tick succeeds", pubRes.status === 200, `HTTP ${pubRes.status}`);
    const pdp = await fetch(`${BASE}/products/e2e-import-tee`);
    const pdpHtml = await pdp.text();
    check("published product is live on the PDP with the edited title", pdp.status === 200 && pdpHtml.includes("E2E Import Tee Edited"), `HTTP ${pdp.status}`);

    // --- 6. (b) Manual JSON paste import (USD price) -----------------------
    const pasteJson = JSON.stringify({
      title: "E2E Import Paste Tee",
      description: "Pasted tee.",
      sourceCurrency: "USD",
      sourceSku: "E2E-IMPORT-PASTE",
      images: [{ url: `${imageBase}/tee.png`, altText: "E2E Import Paste Tee" }],
      variants: [{ sku: "E2E-IMPORT-PASTE-M", optionValues: { Size: "M" }, price: 12.5, sourceCurrency: "USD", stock: 5 }],
    });
    const pasteRes = await fetch(`${BASE}/api/admin/sources/jobs`, {
      method: "POST", headers: { ...H, "Content-Type": "application/json" },
      body: JSON.stringify({ adapterId: "manual-paste", refs: [`manual:${pasteJson}`], onDuplicate: "skip" }),
    });
    const pasteJsonOut = await pasteRes.json().catch(() => ({}));
    const pasteJobId = pasteJsonOut.jobId;
    createdJobIds.push(pasteJobId);
    const pasteDone = await waitForJob(H, pasteJobId, ["completed", "failed"]);
    const [pasteItem] = pasteDone.items;
    // USD 12.50 → 1250 minor × 120 = 150000 paisa × 1.10 = 165000 → end-9 → ৳1,659.
    check("paste import converts USD at the manual rate + markup (৳1,659)", pasteItem?.status === "imported" && pasteItem?.draft?.variants[0]?.finalPaisa === 165900 && pasteItem?.draft?.variants[0]?.rate === 120, `final=${pasteItem?.draft?.variants[0]?.finalPaisa} rate=${pasteItem?.draft?.variants[0]?.rate}`);
    const pasteProduct = await prisma.product.findFirst({ where: { handle: "e2e-import-paste-tee" }, select: { id: true } });
    if (pasteProduct) createdProductIds.push(pasteProduct.id);
    createdHandles.push("e2e-import-paste-tee");
    const pastePub = await fetch(`${BASE}/api/admin/sources/items/${pasteItem.id}/publish`, {
      method: "POST", headers: { ...H, "Content-Type": "application/json" }, body: JSON.stringify({ rightsConfirmed: true }),
    });
    check("paste import publishes with the rights tick", pastePub.status === 200, `HTTP ${pastePub.status}`);
    const pastePdp = await fetch(`${BASE}/products/e2e-import-paste-tee`);
    check("paste product is live on the PDP", pastePdp.status === 200, `HTTP ${pastePdp.status}`);

    // --- 7. (c)+(e) Duplicate detection + price-change alert ---------------
    const reCsv = [
      HEADER,
      csvRow({ product_handle: "e2e-import-tee", title: "E2E Import Tee", description: "Imported tee.", status: "draft", option1_name: "Size", option1_value: "M", sku: "E2E-IMPORT-TEE-M", price: "1500.00", stock: "12", weight_grams: "180", image_urls: `${imageBase}/tee.png`, image_alt: "E2E Import Tee" }),
    ].join("\n");
    const reRes = await fetch(`${BASE}/api/admin/sources/jobs`, {
      method: "POST", headers: { ...H, "Content-Type": "application/json" },
      body: JSON.stringify({ adapterId: "manual-paste", refs: [`manual:${reCsv}`], onDuplicate: "prices" }),
    });
    const reJson = await reRes.json().catch(() => ({}));
    const reJobId = reJson.jobId;
    createdJobIds.push(reJobId);
    const reDone = await waitForJob(H, reJobId, ["completed", "failed"]);
    const [reItem] = reDone.items;
    check("re-import is flagged needs_review as a duplicate", reItem?.status === "needs_review" && /Duplicate/.test(reItem?.reason ?? ""), `${reItem?.status} ${reItem?.reason ?? ""}`);
    const priceDiff = (reItem?.diff ?? []).find((d) => d.field === "variant:E2E-IMPORT-TEE-M:price");
    // New price: ৳1,500.00 → 150000 × 1.10 = 165000 → end-9 → ৳1,659.
    check("re-import carries a field-level price diff (old ৳1,399 → new ৳1,659)", priceDiff?.old === 139900 && priceDiff?.new === 165900, JSON.stringify(priceDiff));
    const liveBeforeApproval = await prisma.variant.findFirst({ where: { sku: "E2E-IMPORT-TEE-M" }, select: { pricePaisa: true } });
    check("live price does NOT change before approval", liveBeforeApproval?.pricePaisa === 139900, `price=${liveBeforeApproval?.pricePaisa}`);
    const reReview = await fetch(`${BASE}/admin/imports/sources/items/${reItem.id}`, { headers: H });
    const reReviewHtml = await reReview.text();
    check("review page shows the price-change alert", reReview.status === 200 && reReviewHtml.includes("Price changed on re-import"), `HTTP ${reReview.status}`);

    const resolveRes = await fetch(`${BASE}/api/admin/sources/items/${reItem.id}/resolve-duplicate`, {
      method: "POST", headers: { ...H, "Content-Type": "application/json" }, body: JSON.stringify({ choice: "prices" }),
    });
    const resolveJson = await resolveRes.json().catch(() => ({}));
    check("resolve 'prices' applies the new price", resolveRes.status === 200 && resolveJson.item?.status === "imported", `HTTP ${resolveRes.status}`);
    const liveAfterApproval = await prisma.variant.findFirst({ where: { sku: "E2E-IMPORT-TEE-M" }, select: { pricePaisa: true } });
    check("live price changes after approval (৳1,659)", liveAfterApproval?.pricePaisa === 165900, `price=${liveAfterApproval?.pricePaisa}`);
    const reItemAfter = await src.getSourceImportItem(reItem.id);
    check("approved price change is recorded as a price alert", reItemAfter?.priceAlert === true, `priceAlert=${reItemAfter?.priceAlert}`);

    // Third import, resolved as "skip": live price stays put.
    const skipRes = await fetch(`${BASE}/api/admin/sources/jobs`, {
      method: "POST", headers: { ...H, "Content-Type": "application/json" },
      body: JSON.stringify({ adapterId: "manual-paste", refs: [`manual:${reCsv}`], onDuplicate: "skip" }),
    });
    const skipJson = await skipRes.json().catch(() => ({}));
    const skipJobId = skipJson.jobId;
    createdJobIds.push(skipJobId);
    const skipDone = await waitForJob(H, skipJobId, ["completed", "failed"]);
    const [skipItem] = skipDone.items;
    check("third re-import is again needs_review", skipItem?.status === "needs_review", skipItem?.status);
    const skipResolve = await fetch(`${BASE}/api/admin/sources/items/${skipItem.id}/resolve-duplicate`, {
      method: "POST", headers: { ...H, "Content-Type": "application/json" }, body: JSON.stringify({ choice: "skip" }),
    });
    const skipResolveJson = await skipResolve.json().catch(() => ({}));
    check("resolve 'skip' marks the item skipped", skipResolve.status === 200 && skipResolveJson.item?.status === "skipped", `HTTP ${skipResolve.status}`);
    const liveAfterSkip = await prisma.variant.findFirst({ where: { sku: "E2E-IMPORT-TEE-M" }, select: { pricePaisa: true } });
    check("live price unchanged after skip", liveAfterSkip?.pricePaisa === 165900, `price=${liveAfterSkip?.pricePaisa}`);

    // --- 8. (d) Blocked source, batch continues -----------------------------
    const blockedRes = await fetch(`${BASE}/api/admin/sources/jobs`, {
      method: "POST", headers: { ...H, "Content-Type": "application/json" },
      body: JSON.stringify({ adapterId: "generic-page", refs: [`${robotsBase}/product`, `${robotsBase}/allowed`], onDuplicate: "skip" }),
    });
    const blockedJson = await blockedRes.json().catch(() => ({}));
    const blockedJobId = blockedJson.jobId;
    createdJobIds.push(blockedJobId);
    const blockedDone = await waitForJob(H, blockedJobId, ["completed", "failed"]);
    const blockedItem = blockedDone.items.find((i) => i.ref.endsWith("/product"));
    const allowedItem = blockedDone.items.find((i) => i.ref.endsWith("/allowed"));
    check("robots-disallowed page is reported blocked", blockedItem?.status === "blocked" && /robots\.txt/i.test(blockedItem?.reason ?? ""), `${blockedItem?.status} ${blockedItem?.reason ?? ""}`);
    check("batch continues: the allowed page still imports", allowedItem?.status === "imported" && allowedItem?.draft?.title === "E2E Allowed Tee", `${allowedItem?.status} ${allowedItem?.draft?.title ?? ""}`);
    check("allowed page price converts with markup (৳1,099)", allowedItem?.draft?.variants[0]?.finalPaisa === 109900, `final=${allowedItem?.draft?.variants[0]?.finalPaisa}`);
    check("job report counts 1 blocked + 1 imported", blockedDone.report.totals.blocked === 1 && blockedDone.report.totals.imported === 1, JSON.stringify(blockedDone.report.totals));
    const allowedProduct = await prisma.product.findFirst({ where: { handle: "e2e-allowed-tee" }, select: { id: true } });
    if (allowedProduct) createdProductIds.push(allowedProduct.id);
    createdHandles.push("e2e-allowed-tee");
    const errCsv = await fetch(`${BASE}/api/admin/sources/jobs/${blockedJobId}/errors.csv`, { headers: H });
    const errText = await errCsv.text();
    check("error CSV downloads and lists the blocked ref", errCsv.status === 200 && errText.includes("/product") && errText.includes("blocked"), `HTTP ${errCsv.status}`);

    // --- 9. (g) Retry-failed items + job report ------------------------------
    const failRef = "manual:{not valid json";
    const failRes = await fetch(`${BASE}/api/admin/sources/jobs`, {
      method: "POST", headers: { ...H, "Content-Type": "application/json" },
      body: JSON.stringify({ adapterId: "manual-paste", refs: [failRef], onDuplicate: "skip" }),
    });
    const failJson = await failRes.json().catch(() => ({}));
    const failJobId = failJson.jobId;
    createdJobIds.push(failJobId);
    const failDone = await waitForJob(H, failJobId, ["completed", "failed"]);
    const [failItem] = failDone.items;
    check("unparseable paste fails the item without stopping the job", failItem?.status === "failed" && failDone.job.status === "completed", `${failItem?.status} job=${failDone.job.status}`);
    check("job report has totals, counts, duration and per-item list", failDone.report.totals.failed === 1 && failDone.report.countsByStatus.failed === 1 && typeof failDone.report.durationMs === "number" && failDone.report.items.length === 1, JSON.stringify(failDone.report.totals));
    const retryRes = await fetch(`${BASE}/api/admin/sources/jobs/${failJobId}/retry`, { method: "POST", headers: H });
    const retryJson = await retryRes.json().catch(() => ({}));
    check("retry-failed route re-queues the failed item (1 requeued, 0 at limit)", retryRes.status === 200 && retryJson.requeued === 1 && retryJson.atLimit === 0, `HTTP ${retryRes.status} ${JSON.stringify(retryJson)}`);
    let retried = await src.getSourceImportItem(failItem.id);
    check("re-queued item is pending with retryCount 1 and a future retry time", retried?.status === "pending" && retried?.retryCount === 1 && retried?.nextRetryAt !== null && new Date(retried.nextRetryAt).getTime() > Date.now(), `status=${retried?.status} retryCount=${retried?.retryCount}`);
    // Drive the item to the retry limit without waiting out the delays:
    // force each retry time into the past, then run the worker directly.
    for (let cycle = 2; cycle <= 3; cycle++) {
      await prisma.sourceImportItem.update({ where: { id: failItem.id }, data: { nextRetryAt: new Date(Date.now() - 1000) } });
      await src.processSourceImportJob(failJobId);
      const again = await src.getSourceImportItem(failItem.id);
      if (again?.status !== "failed") { await sleep(1000); await src.processSourceImportJob(failJobId); }
      const out = await src.retryFailedSourceImportItems(failJobId, ACTOR);
      check(`retry cycle ${cycle}: item re-queued again`, out.requeued === 1 && out.atLimit === 0, JSON.stringify(out));
    }
    await prisma.sourceImportItem.update({ where: { id: failItem.id }, data: { nextRetryAt: new Date(Date.now() - 1000) } });
    await src.processSourceImportJob(failJobId);
    const atLimit = await src.retryFailedSourceImportItems(failJobId, ACTOR);
    const limited = await src.getSourceImportItem(failItem.id);
    check("retry limit of 3 is enforced (0 requeued, 1 at limit)", atLimit.requeued === 0 && atLimit.atLimit === 1, JSON.stringify(atLimit));
    check("item at the limit stays failed with 'retry limit reached'", limited?.status === "failed" && limited?.reason === "retry limit reached", `${limited?.status} ${limited?.reason ?? ""}`);

    // --- 10. Mappings + credentials routes -----------------------------------
    const mapRes = await fetch(`${BASE}/api/admin/sources/mappings`, {
      method: "POST", headers: { ...H, "Content-Type": "application/json" },
      body: JSON.stringify({ adapterId: "generic-page", sourceAttribute: "Colour", sourceValue: "Navy Blue", storeValue: "Navy" }),
    });
    check("mapping create returns 201", mapRes.status === 201, `HTTP ${mapRes.status}`);
    const mapList = await fetch(`${BASE}/api/admin/sources/mappings?adapter=generic-page`, { headers: H });
    const mapListJson = await mapList.json().catch(() => ({}));
    const mapping = (mapListJson.mappings ?? []).find((m) => m.sourceValue === "Navy Blue");
    check("mapping list returns the new mapping", !!mapping && mapping.storeValue === "Navy", JSON.stringify(mapListJson.mappings));
    const mapDup = await fetch(`${BASE}/api/admin/sources/mappings`, {
      method: "POST", headers: { ...H, "Content-Type": "application/json" },
      body: JSON.stringify({ adapterId: "generic-page", sourceAttribute: "Colour", sourceValue: "Navy Blue", storeValue: "Midnight" }),
    });
    const mapList2 = await fetch(`${BASE}/api/admin/sources/mappings?adapter=generic-page`, { headers: H });
    const mapList2Json = await mapList2.json().catch(() => ({}));
    const mapping2 = (mapList2Json.mappings ?? []).find((m) => m.sourceValue === "Navy Blue");
    check("same triple updates the store value instead of duplicating", mapDup.status === 201 && mapping2?.storeValue === "Midnight" && (mapList2Json.mappings ?? []).filter((m) => m.sourceValue === "Navy Blue").length === 1, `storeValue=${mapping2?.storeValue}`);
    if (mapping2) {
      const mapDel = await fetch(`${BASE}/api/admin/sources/mappings/${mapping2.id}`, { method: "DELETE", headers: H });
      check("mapping delete succeeds", mapDel.status === 200, `HTTP ${mapDel.status}`);
    }
    const credRes = await fetch(`${BASE}/api/admin/sources/credentials`, { headers: H });
    const credJson = await credRes.json().catch(() => ({}));
    check("credential status route reports both adapters unconfigured", credRes.status === 200 && (credJson.credentials ?? []).length === 2 && (credJson.credentials ?? []).every((c) => c.configured === false), JSON.stringify(credJson.credentials));
    const credBad = await fetch(`${BASE}/api/admin/sources/credentials/amazon-spapi`, {
      method: "POST", headers: { ...H, "Content-Type": "application/json" }, body: JSON.stringify({ plainJson: "not json" }),
    });
    check("credential save rejects invalid JSON (422)", credBad.status === 422, `HTTP ${credBad.status}`);

    // --- 11. Bulk publish without the rights tick fails ----------------------
    const bulkNoRights = await fetch(`${BASE}/api/admin/sources/items/publish`, {
      method: "POST", headers: { ...H, "Content-Type": "application/json" },
      body: JSON.stringify({ ids: [allowedItem.id], rightsConfirmed: false }),
    });
    check("bulk publish without the rights tick fails (422)", bulkNoRights.status === 422, `HTTP ${bulkNoRights.status}`);
    const bulkPub = await fetch(`${BASE}/api/admin/sources/items/publish`, {
      method: "POST", headers: { ...H, "Content-Type": "application/json" },
      body: JSON.stringify({ ids: [allowedItem.id], rightsConfirmed: true }),
    });
    const bulkJson = await bulkPub.json().catch(() => ({}));
    check("bulk publish with the rights tick publishes 1 item", bulkPub.status === 200 && bulkJson.published === 1, `HTTP ${bulkPub.status} ${JSON.stringify(bulkJson)}`);
  } finally {
    imageServer.close();
    robotsServer.close();
    // Import settings are always restored, kept run or not.
    if (originalSettings) {
      try {
        await settings.updateImportSettings(
          {
            markupPct: originalSettings.markupPct,
            fixedFeePaisa: originalSettings.fixedFeePaisa,
            rounding: originalSettings.rounding,
            exchangeRates: originalSettings.exchangeRates,
            crawlerContact: originalSettings.crawlerContact,
            defaultAdapter: originalSettings.defaultAdapter,
          },
          ACTOR,
        );
      } catch { /* restore is best-effort */ }
    }
    if (KEEP) {
      const { writeFile } = await import("node:fs/promises");
      await writeFile(KEEP_FILE, JSON.stringify({ handles: createdHandles, jobIds: createdJobIds, productIds: createdProductIds }, null, 2));
      console.log("\nKept E2E data (E2E_KEEP=1).");
      await prisma.$disconnect();
      const failed = results.filter((r) => !r.ok);
      console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);
      if (failed.length > 0) process.exit(1);
      return;
    }
    for (const id of createdProductIds) {
      await rm(join(PUBLIC, "uploads", "products", id), { recursive: true, force: true }).catch(() => undefined);
    }
    if (createdHandles.length > 0) {
      const products = await prisma.product.findMany({ where: { handle: { in: createdHandles } }, select: { id: true } });
      for (const p of products) await rm(join(PUBLIC, "uploads", "products", p.id), { recursive: true, force: true }).catch(() => undefined);
      await prisma.product.deleteMany({ where: { handle: { in: createdHandles } } });
    }
    for (const id of createdJobIds) {
      await rm(join(PUBLIC, "uploads", "imports", id), { recursive: true, force: true }).catch(() => undefined);
    }
    if (createdJobIds.length > 0) {
      await prisma.sourceImportItem.deleteMany({ where: { jobId: { in: createdJobIds } } }).catch(() => undefined);
      await prisma.importJob.deleteMany({ where: { id: { in: createdJobIds } } }).catch(() => undefined);
    }
    await prisma.$disconnect();
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);
  if (failed.length > 0) process.exit(1);
}

main().catch((e) => {
  console.error("E2E failed with an error:", e);
  process.exit(1);
});
