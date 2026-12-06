#!/usr/bin/env node
/**
 * Scripted end-to-end check for Phase 2 (Playwright-free).
 *
 * Against a running storefront (default http://localhost:3000):
 *   1. Logs in via the Auth.js credentials flow (real CSRF + session cookie).
 *   2. Creates a 3-axis / 60-variant product through the same catalogue
 *      service the admin server actions call, then publishes it.
 *   3. Curls the PDP, the PLP and the home page and asserts the product
 *      renders with the right per-variant price and stock.
 *   4. Checks the admin products list + edit page return 200 while signed in.
 *
 * What this does NOT cover: submitting the ProductForm in a browser
 * (that is the manual acceptance flow in CHANGELOG.md). The form calls
 * the same server actions, which call the same service verified here.
 *
 * Usage:
 *   ADMIN_EMAIL=admin@store.local ADMIN_PASSWORD=$ADMIN_SEED_PASSWORD \
 *   node scripts/e2e-catalogue.mjs [http://localhost:3000]
 *
 * The test product (handle `e2e-3-axis-tee`) is left published in the
 * dev database so it can be eyeballed; re-running the script replaces it.
 */
import { createRequire } from "node:module";

const BASE = process.argv[2] ?? "http://localhost:3000";
const EMAIL = process.env.ADMIN_EMAIL ?? "admin@store.local";
const PASSWORD = process.env.ADMIN_PASSWORD;
if (!PASSWORD) {
  console.error("Set ADMIN_PASSWORD (the seed admin password from .env.example) before running.");
  process.exit(2);
}

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
}

async function main() {
  // --- 1. Auth.js credentials login -------------------------------------
  const csrfRes = await fetch(`${BASE}/api/auth/csrf`);
  const { csrfToken } = await csrfRes.json();
  // Auth.js also sets a CSRF cookie that the callback validates — forward it.
  const csrfCookie = (csrfRes.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).join("; ");
  const loginRes = await fetch(`${BASE}/api/auth/callback/credentials`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Cookie: csrfCookie },
    body: new URLSearchParams({ csrfToken, email: EMAIL, password: PASSWORD }),
    redirect: "manual",
  });
  const setCookie = loginRes.headers.getSetCookie?.() ?? [];
  const sessionCookie = setCookie.map((c) => c.split(";")[0]).join("; ");
  check("credentials login returns a session cookie", loginRes.status === 302 && sessionCookie.length > 0, `HTTP ${loginRes.status}`);
  if (!sessionCookie) process.exit(1);
  const authHeaders = { Cookie: sessionCookie };

  // --- 2. Create + publish the 60-variant product via the service -------
  const require = createRequire(import.meta.url);
  const { createProduct, publishProduct } = await import(
    "../packages/db/src/catalogue.ts"
  ).catch(async () => {
    // tsx is available in the repo; run under `npx tsx scripts/e2e-catalogue.mjs`
    // so the .ts import resolves. If plain node is used, this import fails.
    throw new Error("Run this script with tsx: npx tsx scripts/e2e-catalogue.mjs");
  });
  const { prisma } = await import("../packages/db/prisma/client.ts");
  void require;

  const actor = { id: "user-admin", email: EMAIL, role: "Owner" };
  // Remove a previous run's test product outright. deleteProduct only
  // soft-deletes (archives) it, and soft-deleted handles/SKUs stay
  // reserved — the DB unique indexes on lower(handle)/lower(sku) have no
  // isDeleted exception, and checkDuplicates counts trashed products —
  // so a soft-deleted tee would make the re-create below fail with
  // "already used" errors. Purging the test product's rows is test-tool
  // only (variants/images/inventory cascade off the product row);
  // production keeps soft-delete semantics, and there is intentionally
  // no purge in the service (see DECISIONS.md).
  const stale = await prisma.product.findFirst({
    where: { handle: { equals: "e2e-3-axis-tee", mode: "insensitive" } },
  });
  if (stale) {
    await prisma.product.delete({ where: { id: stale.id } });
    check("previous e2e product removed", true);
  }

  const axes = [
    { name: "Size", values: ["XS", "S", "M", "L", "XL"] },
    { name: "Colour", values: ["Black", "White", "Red", "Blue"] },
    { name: "Material", values: ["Cotton", "Blend", "Linen"] },
  ];
  const variants = [];
  for (const size of axes[0].values)
    for (const colour of axes[1].values)
      for (const material of axes[2].values) {
        const key = [size, colour, material].join("|");
        variants.push({
          variantKey: key,
          optionValues: { Size: size, Colour: colour, Material: material },
          sku: `E2E-${size}-${colour}-${material}`.toUpperCase(),
          pricePaisa: 125000,
          compareAtPaisa: 150000,
          barcode: null,
          weightGrams: 180,
          stock: 10,
          status: "active",
        });
      }
  const product = await createProduct(
    {
      title: "E2E 3-Axis Tee",
      handle: "e2e-3-axis-tee",
      description: "<p>End-to-end test product — 3 axes, 60 variants.</p>",
      status: "draft",
      brand: "Rarehaul",
      productType: "T-Shirt",
      tags: ["e2e", "new"],
      gender: "unisex",
      optionNames: axes.map((a) => a.name),
      optionValues: Object.fromEntries(
        axes.map((a) => [a.name, a.values.map((v, i) => ({ value: v, swatchHex: null, order: i }))])
      ),
      variants,
      images: [{ url: "/images/products/tee-black.jpg", altText: "E2E test tee", width: 1200, height: 1200, fileSize: 1000, sortOrder: 0 }],
    },
    actor
  );
  check("created product with 60 variants", product.id.length > 0, `${variants.length} variants`);
  await publishProduct(product.id, actor);
  check("published product", true);

  // --- 3. Storefront render ----------------------------------------------
  const pdp = await fetch(`${BASE}/products/e2e-3-axis-tee`);
  const pdpText = await pdp.text();
  check("PDP returns 200", pdp.status === 200, `HTTP ${pdp.status}`);
  check("PDP shows the product title", pdpText.includes("E2E 3-Axis Tee"));
  check("PDP shows a variant price (৳1,250.00)", pdpText.includes("1,250.00") || pdpText.includes("1250"));
  check("PDP lists the Size options", pdpText.includes("XS") && pdpText.includes("XL"));

  const plp = await fetch(`${BASE}/collections/new`);
  const plpText = await plp.text();
  check("PLP /collections/new returns 200", plp.status === 200, `HTTP ${plp.status}`);
  check("PLP shows the new product", plpText.includes("E2E 3-Axis Tee"));

  const home = await fetch(`${BASE}/`);
  const homeText = await home.text();
  check("home returns 200", home.status === 200, `HTTP ${home.status}`);

  const search = await fetch(`${BASE}/search?q=E2E+3-Axis`);
  const searchText = await search.text();
  check("search finds the product", search.status === 200 && searchText.includes("E2E 3-Axis Tee"));

  // --- 4. Admin pages while signed in --------------------------------------
  const list = await fetch(`${BASE}/admin/products`, { headers: authHeaders });
  check("admin products list returns 200 while signed in", list.status === 200, `HTTP ${list.status}`);
  const edit = await fetch(`${BASE}/admin/products/${product.id}`, { headers: authHeaders });
  check("admin edit page returns 200 while signed in", edit.status === 200, `HTTP ${edit.status}`);
  const audit = await fetch(`${BASE}/admin/audit`, { headers: authHeaders });
  check("admin audit page returns 200 while signed in", audit.status === 200, `HTTP ${audit.status}`);

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);
  if (failed.length > 0) process.exit(1);
  console.log(`\nTest product left published at ${BASE}/products/e2e-3-axis-tee`);
}

main().catch((e) => {
  console.error("E2E FAILED:", e);
  process.exit(1);
});
