#!/usr/bin/env node
/**
 * Scripted end-to-end check for Phase 5 (batch upload + SKU generator).
 * Playwright-free, same shape as scripts/e2e-catalogue.mjs.
 *
 * Against a FRESHLY STARTED production server (default http://localhost:3000)
 * — start it fresh before running, because the Phase 4 verification found a
 * cold-start probe race that only shows on a fresh server:
 *   npm run build && npm start
 * then, in another shell:
 *   ADMIN_PASSWORD=$ADMIN_SEED_PASSWORD admin password> npx tsx --env-file=.env scripts/e2e-batch.mjs [http://localhost:3000]
 *
 * What it checks:
 *   1. Import routes reject unauthenticated requests (401 JSON / 307 to login).
 *   2. Admin import pages + template downloads return 200 while signed in.
 *   3. SKU generator: generate twice for one type → RH-TSH-NNNN format,
 *      second number is first + 1 (per-type sequence).
 *   4. Valid CSV imports: preview counts, a blank-SKU row gets a generated
 *      code in the preview, commit creates the products, PDPs render 200.
 *   5. Bad CSV: every row error is collected, commit is blocked by default,
 *      "import valid rows only" commits nothing here (every product errors).
 *   6. Re-uploading the same file creates no duplicates (update path).
 *   7. Image URLs: a good URL attaches as WebP, a bad URL flags the product
 *      "image missing" (Active → draft) without failing the product.
 *   8. Batch image upload: files named after real SKUs attach as WebP
 *      (variant-linked), an unmatched file is reported, a non-image is
 *      rejected per file.
 *   9. Rollback within 24h deletes the batch's products.
 *
 * What this does NOT cover: clicking through the admin UI in a browser
 * (manual acceptance flow). The pages call the same server actions and
 * service functions verified here.
 *
 * All E2E products/jobs/files created here are deleted at the end,
 * unless E2E_KEEP=1 is set — then they are left in place and their ids
 * are written to /tmp/rh-e2e-batch-keep.json for the serve check.
 *
 * Serving caveat (verified 2026-12-06): `next start` serves only the
 * public/ tree as it was when the server started — files uploaded while
 * it runs 404 until it restarts. So the "attached WebP serves 200"
 * check in the main flow is expected to FAIL on a server that predates
 * the upload; run the serve check afterwards instead:
 *   E2E_KEEP=1 ... node scripts/e2e-batch.mjs   # main flow, keeps data
 *   # restart the production server fresh
 *   node scripts/e2e-batch.mjs --serve-only     # verifies serving, then cleans up
 * On S3/R2 (the production storage path) this restart is unnecessary.
 */
import { createServer } from "node:http";
import { rm } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const BASE = process.argv.find((a) => a.startsWith("http")) ?? "http://localhost:3000";
const SERVE_ONLY = process.argv.includes("--serve-only");
const KEEP = process.env.E2E_KEEP === "1";
const KEEP_FILE = "/tmp/rh-e2e-batch-keep.json";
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

async function waitForJob(getImportJob, id, statuses, timeoutMs = 60_000) {
  const started = Date.now();
  for (;;) {
    const view = await getImportJob(id);
    if (view && statuses.includes(view.status)) return view;
    if (Date.now() - started > timeoutMs) throw new Error(`job ${id} stuck at ${view?.status}`);
    await sleep(500);
  }
}

async function waitForChildren(prisma, parentId, timeoutMs = 60_000) {
  const started = Date.now();
  for (;;) {
    const children = await prisma.importJob.findMany({ where: { parentId }, select: { status: true } });
    if (children.length > 0 && children.every((c) => c.status === "completed" || c.status === "failed")) return;
    if (Date.now() - started > timeoutMs) throw new Error("image child jobs did not finish");
    await sleep(500);
  }
}

const HEADER = "product_handle,title,description,status,brand,category_path,tags,option1_name,option2_name,option3_name,option1_value,option2_value,option3_value,sku,price,compare_at_price,stock,location,barcode,weight_grams,image_urls,image_alt,size_chart_name,seo_title,seo_description";
function csvRow(values) {
  return HEADER.split(",").map((c) => {
    const v = values[c] ?? "";
    return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
  }).join(",");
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

async function main() {
  if (SERVE_ONLY) return serveOnly();
  // The service layer stores uploads under process.cwd() + "/public".
  // The production server runs with cwd = apps/storefront, so run this
  // script from there too — otherwise files land in the repo-root
  // public/ tree and the server 404s them. (Harness-only: production
  // has a single process, so the paths always agree there.)
  const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
  process.chdir(join(REPO_ROOT, "apps/storefront"));
  const PUBLIC = join(REPO_ROOT, "apps/storefront/public");

  const { PrismaClient } = await import("@prisma/client");
  const prisma = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL } } });
  const batch = await import("@ecommerce/db/batch");
  const { generateSku } = await import("@ecommerce/db/skucodes");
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

  const createdHandles = [];
  const createdJobIds = [];
  const createdProductIds = [];
  try {
    // --- 1. Unauthenticated ------------------------------------------------
    const unauth = await fetch(`${BASE}/api/admin/imports/template?format=csv`);
    check("template download rejects unauthenticated requests (401)", unauth.status === 401, `HTTP ${unauth.status}`);
    const unauthPage = await fetch(`${BASE}/admin/imports`, { redirect: "manual" });
    check("admin imports page redirects signed-out visitors to login (307)", unauthPage.status === 307, `HTTP ${unauthPage.status}`);

    // --- 2. Auth.js credentials login --------------------------------------
    const H = await login();

    // --- 3. Admin pages + templates (signed in) -----------------------------
    for (const path of ["/admin/imports", "/admin/imports/new", "/admin/imports/images", "/admin/imports/sku-codes", "/admin/products"]) {
      const r = await fetch(`${BASE}${path}`, { headers: H });
      check(`signed-in GET ${path} returns 200`, r.status === 200, `HTTP ${r.status}`);
    }
    const tplCsv = await fetch(`${BASE}/api/admin/imports/template?format=csv`, { headers: H });
    const tplCsvText = await tplCsv.text();
    check("template CSV downloads with the sku column", tplCsv.status === 200 && tplCsvText.split("\n")[0].includes("sku"), `HTTP ${tplCsv.status}`);
    const tplXlsx = await fetch(`${BASE}/api/admin/imports/template?format=xlsx`, { headers: H });
    check("template XLSX downloads", tplXlsx.status === 200, `HTTP ${tplXlsx.status}`);
    const tplBad = await fetch(`${BASE}/api/admin/imports/template?format=pdf`, { headers: H });
    check("template rejects an unknown format (400)", tplBad.status === 400, `HTTP ${tplBad.status}`);

    // --- 4. SKU generator: format + increment -------------------------------
    const g1 = await generateSku("T-Shirt");
    const g2 = await generateSku("T-Shirt");
    check("generateSku returns RH-TSH-NNNN format", /^RH-TSH-\d{4}$/.test(g1.sku), g1.sku);
    check("second generation increments the per-type sequence", g2.number === g1.number + 1, `${g1.sku} → ${g2.sku}`);

    // --- 5. Valid CSV via the upload route ----------------------------------
    const validCsv = [
      HEADER,
      csvRow({ product_handle: "e2e-batch-tee", title: "E2E Batch Tee", status: "active", category_path: "Men > T-Shirt", option1_name: "Size", option1_value: "M", sku: "E2E-BATCH-TEE-M", price: "1250.00", stock: "10", weight_grams: "180" }),
      csvRow({ product_handle: "e2e-batch-tee", option1_name: "Size", option1_value: "L", sku: "", price: "1250.00", stock: "8", weight_grams: "180" }),
      csvRow({ product_handle: "e2e-batch-kurta", title: "E2E Batch Kurta", status: "active", category_path: "Men > Ethnic", option1_name: "Size", option1_value: "M", sku: "E2E-BATCH-KURTA-M", price: "2450.00", stock: "5", weight_grams: "320" }),
    ].join("\n");
    const form = new FormData();
    form.append("file", new Blob([validCsv], { type: "text/csv" }), "batch.csv");
    form.append("onExisting", "update");
    form.append("createCategories", "true");
    const upRes = await fetch(`${BASE}/api/admin/imports/upload`, { method: "POST", headers: H, body: form });
    const upJson = await upRes.json().catch(() => ({}));
    check("upload route accepts a valid CSV (201 + jobId)", upRes.status === 201 && typeof upJson.jobId === "string", `HTTP ${upRes.status}`);
    const jobId = upJson.jobId;
    createdJobIds.push(jobId);
    // Poll the status route (the real worker path) until the parse finishes.
    let statusJson = null;
    for (let i = 0; i < 60; i++) {
      const s = await fetch(`${BASE}/api/admin/imports/${jobId}/status`, { headers: H });
      statusJson = await s.json();
      if (statusJson.status === "awaiting_review" || statusJson.status === "failed") break;
      await sleep(1000);
    }
    check("job parses to awaiting_review", statusJson?.status === "awaiting_review", String(statusJson?.status));
    const preview = statusJson?.preview;
    check("preview counts: 2 products to create, 3 variants", preview?.counts?.productsToCreate === 2 && preview?.counts?.variantsToCreate === 3, JSON.stringify(preview?.counts));
    check("blank-SKU row got a generated code in the preview", Array.isArray(preview?.generatedSkus) && preview.generatedSkus.length === 1 && /^RH-TSH-\d{4}$/.test(preview.generatedSkus[0].sku), JSON.stringify(preview?.generatedSkus));
    const generatedSku = preview.generatedSkus[0].sku;
    const detailPage = await fetch(`${BASE}/admin/imports/${jobId}`, { headers: H });
    const detailHtml = await detailPage.text();
    check("job detail page renders the generated code", detailPage.status === 200 && detailHtml.includes(generatedSku), `HTTP ${detailPage.status}`);

    await batch.requestCommit(jobId, ACTOR, false);
    const done = await waitForJob(batch.getImportJob, jobId, ["completed", "failed"]);
    check("commit completes", done.status === "completed", done.status);
    const report = done.report;
    check("report lists both products as created", report.created.map((c) => c.handle).sort().join(",") === "e2e-batch-kurta,e2e-batch-tee", JSON.stringify(report.created));
    check("report carries the generated SKU", (report.created.find((c) => c.handle === "e2e-batch-tee")?.generatedSkus ?? []).includes(generatedSku), JSON.stringify(report.created));
    createdHandles.push("e2e-batch-tee", "e2e-batch-kurta");
    for (const handle of ["e2e-batch-tee", "e2e-batch-kurta"]) {
      const pdp = await fetch(`${BASE}/products/${handle}`);
      const html = await pdp.text();
      check(`PDP /products/${handle} renders 200 with the title`, pdp.status === 200 && html.includes(handle === "e2e-batch-tee" ? "E2E Batch Tee" : "E2E Batch Kurta"), `HTTP ${pdp.status}`);
    }

    // --- 6. Bad CSV: all errors, commit blocked, valid-only -----------------
    const badCsv = [
      HEADER,
      csvRow({ product_handle: "e2e-batch-bad", title: "E2E Bad Tee", option1_name: "Size", option1_value: "M", sku: "BAD SKU!", price: "abc", weight_grams: "" }),
      csvRow({ product_handle: "e2e-batch-bad", option1_name: "Size", option1_value: "L", sku: "E2E-BAD-L", price: "-5", weight_grams: "10" }),
    ].join("\n");
    const badJob = await batch.createImportJob({ buffer: Buffer.from(badCsv), fileName: "bad.csv", mimeType: "text/csv", onExisting: "update", createCategories: true, actor: ACTOR });
    createdJobIds.push(badJob.id);
    await batch.runParseJob(badJob.id);
    const badView = await batch.getImportJob(badJob.id);
    check("bad file collects every row error (sku + price + weight)", (badView?.errors ?? []).length >= 4 && badView.errors.some((e) => e.column === "sku") && badView.errors.some((e) => e.column === "price"), `${(badView?.errors ?? []).length} errors`);
    let blocked = false;
    try { await batch.requestCommit(badJob.id, ACTOR, false); } catch { blocked = true; }
    check("commit is blocked by default while rows have errors", blocked);
    await batch.requestCommit(badJob.id, ACTOR, true);
    const badDone = await waitForJob(batch.getImportJob, badJob.id, ["completed", "failed"]);
    check("valid-only commit completes with the bad product failed, not created", badDone.status === "completed" && badDone.report.failed.length === 1, badDone.status);
    check("bad product was not created", (await prisma.product.findFirst({ where: { handle: "e2e-batch-bad" } })) === null);
    const errCsv = await fetch(`${BASE}/api/admin/imports/${badJob.id}/errors.csv`, { headers: H });
    const errText = await errCsv.text();
    check("error report CSV downloads with an error column", errCsv.status === 200 && errText.split("\n")[0].includes("error"), `HTTP ${errCsv.status}`);

    // --- 7. Re-upload: no duplicates ----------------------------------------
    const reJob = await batch.createImportJob({ buffer: Buffer.from(validCsv), fileName: "batch.csv", mimeType: "text/csv", onExisting: "update", createCategories: true, actor: ACTOR });
    createdJobIds.push(reJob.id);
    await batch.runParseJob(reJob.id);
    const reView = await batch.getImportJob(reJob.id);
    check("re-upload previews 2 updates, 0 creates", reView?.preview?.counts?.productsToUpdate === 2 && reView?.preview?.counts?.productsToCreate === 0, JSON.stringify(reView?.preview?.counts));
    const countBefore = await prisma.product.count();
    const variantCountBefore = await prisma.variant.count();
    await batch.requestCommit(reJob.id, ACTOR, false);
    await waitForJob(batch.getImportJob, reJob.id, ["completed", "failed"]);
    check("re-upload creates no duplicate products/variants", (await prisma.product.count()) === countBefore && (await prisma.variant.count()) === variantCountBefore, "");

    // --- 8. Image URLs: good attaches as WebP, bad flags the product --------
    const imgCsv = [
      HEADER,
      csvRow({ product_handle: "e2e-batch-img", title: "E2E Image Tee", status: "active", option1_name: "Size", option1_value: "M", sku: "E2E-IMG-M", price: "999.00", stock: "3", weight_grams: "150", image_urls: `${imageBase}/tee.png` }),
      csvRow({ product_handle: "e2e-batch-img-bad", title: "E2E Bad Image Tee", status: "active", option1_name: "Size", option1_value: "M", sku: "E2E-IMG-BAD-M", price: "999.00", stock: "3", weight_grams: "150", image_urls: "http://127.0.0.1:9/missing.jpg" }),
    ].join("\n");
    const imgJob = await batch.createImportJob({ buffer: Buffer.from(imgCsv), fileName: "img.csv", mimeType: "text/csv", onExisting: "update", createCategories: true, actor: ACTOR });
    createdJobIds.push(imgJob.id);
    await batch.runParseJob(imgJob.id);
    await batch.requestCommit(imgJob.id, ACTOR, false);
    await waitForJob(batch.getImportJob, imgJob.id, ["completed", "failed"]);
    await waitForChildren(prisma, imgJob.id);
    createdHandles.push("e2e-batch-img", "e2e-batch-img-bad");
    const goodProduct = await prisma.product.findFirst({ where: { handle: "e2e-batch-img" }, include: { images: true } });
    if (goodProduct) createdProductIds.push(goodProduct.id);
    check("good image URL attaches as WebP", goodProduct?.images.length === 1 && /\.webp$/.test(goodProduct.images[0].url), goodProduct?.images[0]?.url ?? "no image");
    if (goodProduct?.images[0]) {
      const imgRes = await fetch(`${BASE}${goodProduct.images[0].url}`);
      // NOTE: fails on a server that started before the upload (see the
      // header caveat) — the --serve-only run after a restart is the
      // authoritative check for serving.
      check("attached WebP image serves 200 (fails if the server predates the upload — see --serve-only)", imgRes.status === 200, `HTTP ${imgRes.status}`);
    }
    check("good product is not flagged image-missing", goodProduct?.imageMissing === false);
    const badProduct = await prisma.product.findFirst({ where: { handle: "e2e-batch-img-bad" }, include: { images: true } });
    if (badProduct) createdProductIds.push(badProduct.id);
    check("failed image URL flags the product without failing it", badProduct?.images.length === 0 && badProduct?.imageMissing === true && badProduct?.status === "draft", `images=${badProduct?.images.length} missing=${badProduct?.imageMissing} status=${badProduct?.status}`);
    const imgParent = await batch.getImportJob(imgJob.id);
    check("parent report records one good + one failed image", (imgParent?.report?.images ?? []).some((i) => i.ok) && (imgParent?.report?.images ?? []).some((i) => !i.ok), JSON.stringify(imgParent?.report?.images));

    // --- 9. Batch image upload: SKU match, WebP, unmatched ------------------
    const imgBatchJob = await batch.createImageBatchJob({
      files: [
        { buffer: png, fileName: "E2E-BATCH-TEE-M.png", mimeType: "image/png" },
        { buffer: png, fileName: `${generatedSku}.jpg`, mimeType: "image/jpeg" },
        { buffer: png, fileName: "no-such-sku.png", mimeType: "image/png" },
        { buffer: Buffer.from("not an image at all"), fileName: "notes.txt", mimeType: "text/plain" },
      ],
      actor: ACTOR,
    });
    createdJobIds.push(imgBatchJob.id);
    const imgBatchView = await waitForJob(batch.getImportJob, imgBatchJob.id, ["awaiting_review", "failed"]);
    const imgPreview = imgBatchView.preview;
    check("image batch preview: 2 SKU matches, 1 unmatched, 1 rejected", imgPreview?.counts?.matchedVariant === 2 && imgPreview?.counts?.unmatched === 1 && imgPreview?.counts?.rejected === 1, JSON.stringify(imgPreview?.counts));
    await batch.requestImageBatchCommit(imgBatchJob.id, ACTOR);
    const imgBatchDone = await waitForJob(batch.getImportJob, imgBatchJob.id, ["completed", "failed"]);
    const imgReport = imgBatchDone.report;
    check("image batch attaches 2 files, reports 2 failed/unmatched", imgReport.attached === 2 && imgReport.failed === 2, `attached=${imgReport.attached} failed=${imgReport.failed}`);
    const teeVariantImage = await prisma.image.findFirst({ where: { url: imgReport.results.find((r) => r.name === "E2E-BATCH-TEE-M.png")?.imageUrl } });
    check("SKU-matched image is stored as WebP and linked to the variant", !!teeVariantImage && /\.webp$/.test(teeVariantImage.url) && teeVariantImage.variantIds.length === 1, teeVariantImage?.url ?? "missing");
    const unmatched = imgReport.results.find((r) => r.name === "no-such-sku.png");
    check("unmatched file is reported, not attached", unmatched?.ok === false && (unmatched?.error ?? "").includes("No variant SKU"), unmatched?.error ?? "");

    // --- 10. Rollback --------------------------------------------------------
    const rbCsv = [
      HEADER,
      csvRow({ product_handle: "e2e-batch-rb", title: "E2E Rollback Tee", status: "draft", category_path: "Men > T-Shirt", option1_name: "Size", option1_value: "M", sku: "E2E-RB-M", price: "500.00", stock: "1", weight_grams: "100" }),
    ].join("\n");
    const rbJob = await batch.createImportJob({ buffer: Buffer.from(rbCsv), fileName: "rb.csv", mimeType: "text/csv", onExisting: "update", createCategories: true, actor: ACTOR });
    createdJobIds.push(rbJob.id);
    await batch.runParseJob(rbJob.id);
    await batch.requestCommit(rbJob.id, ACTOR, false);
    await waitForJob(batch.getImportJob, rbJob.id, ["completed", "failed"]);
    const rbResult = await batch.rollbackImportJob(rbJob.id, ACTOR);
    check("rollback within 24h deletes the batch product", rbResult.rolledBack === 1 && (await prisma.product.findFirst({ where: { handle: "e2e-batch-rb" } })) === null, `rolledBack=${rbResult.rolledBack}`);
    check("rolled-back job reports its status", (await batch.getImportJob(rbJob.id))?.status === "rolled_back");
  } finally {
    // --- Cleanup -------------------------------------------------------------
    imageServer.close();
    if (KEEP) {
      const { writeFile } = await import("node:fs/promises");
      await writeFile(KEEP_FILE, JSON.stringify({ handles: createdHandles, jobIds: createdJobIds, productIds: createdProductIds }, null, 2));
      console.log(`\nKept E2E data (E2E_KEEP=1). Restart the server, then run: node scripts/e2e-batch.mjs --serve-only`);
      await prisma.$disconnect();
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
    if (createdJobIds.length > 0) await prisma.importJob.deleteMany({ where: { id: { in: createdJobIds } } }).catch(() => undefined);
    await prisma.$disconnect();
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);
  if (failed.length > 0) process.exit(1);
}

async function serveOnly() {
  // Verifies, against a freshly restarted server, that images attached by
  // a kept E2E run actually serve — then cleans everything up.
  const { readFile, rm: rmFile } = await import("node:fs/promises");
  const kept = JSON.parse(await readFile(KEEP_FILE, "utf-8"));
  const H = await login();
  const { PrismaClient } = await import("@prisma/client");
  const prisma = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL } } });
  const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
  const PUBLIC = join(REPO_ROOT, "apps/storefront/public");
  try {
    const products = await prisma.product.findMany({
      where: { handle: { in: kept.handles } },
      include: { images: true },
    });
    let served = 0;
    for (const p of products) {
      for (const img of p.images) {
        const res = await fetch(`${BASE}${img.url}`);
        const ok = res.status === 200 && (res.headers.get("content-type") ?? "").includes("image/webp");
        check(`serves ${img.url}`, ok, `HTTP ${res.status} ${res.headers.get("content-type") ?? ""}`);
        if (ok) served++;
      }
      if (p.images.length > 0) {
        const pdp = await fetch(`${BASE}/products/${p.handle}`);
        const html = await pdp.text();
        check(`PDP /products/${p.handle} embeds its image`, pdp.status === 200 && p.images.some((i) => html.includes(i.url)), `HTTP ${pdp.status}`);
      }
    }
    check("at least one attached WebP served after restart", served > 0, `served=${served}`);
  } finally {
    for (const id of kept.productIds ?? []) {
      await rm(join(PUBLIC, "uploads", "products", id), { recursive: true, force: true }).catch(() => undefined);
    }
    if ((kept.handles ?? []).length > 0) {
      const products = await prisma.product.findMany({ where: { handle: { in: kept.handles } }, select: { id: true } });
      for (const p of products) await rm(join(PUBLIC, "uploads", "products", p.id), { recursive: true, force: true }).catch(() => undefined);
      await prisma.product.deleteMany({ where: { handle: { in: kept.handles } } });
    }
    for (const id of kept.jobIds ?? []) {
      await rm(join(PUBLIC, "uploads", "imports", id), { recursive: true, force: true }).catch(() => undefined);
    }
    if ((kept.jobIds ?? []).length > 0) await prisma.importJob.deleteMany({ where: { id: { in: kept.jobIds } } }).catch(() => undefined);
    await rmFile(KEEP_FILE, { force: true }).catch(() => undefined);
    await prisma.$disconnect();
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} serve checks passed.`);
  if (failed.length > 0) process.exit(1);
}

main().catch((e) => {
  console.error("E2E FAILED:", e);
  process.exit(1);
});
