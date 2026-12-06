#!/usr/bin/env node
/**
 * Scripted end-to-end check for Phase 3 (Playwright-free, like
 * scripts/e2e-catalogue.mjs).
 *
 * Against a running storefront (default http://localhost:3000):
 *   home (hero slides, rails, newsletter), PLP with filters + sort,
 *   PDP variant switching (per-variant SKU/price in the HTML),
 *   search suggestions API + results page, bag page + catalogue API,
 *   account sign-in + account pages, sitemap.xml, robots.txt,
 *   Bengali toggle (cookie), checkout placeholder, content pages.
 *
 * What this does NOT cover: clicking through the bag drawer, the
 * ProductForm, or the PDP in a real browser (localStorage-driven flows
 * and form submission are the manual acceptance flow). Bag maths,
 * filters, sort, search scoring and coupon format are unit-tested in
 * packages/core.
 *
 * Usage (run with tsx — the script imports the catalogue service):
 *   ADMIN_EMAIL=admin@store.local ADMIN_PASSWORD=$ADMIN_SEED_PASSWORD \
 *   npx tsx scripts/e2e-storefront.mjs [http://localhost:3000]
 */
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

  // --- 2. Home ------------------------------------------------------------
  const home = await fetch(`${BASE}/`);
  const homeText = await home.text();
  check("home returns 200", home.status === 200, `HTTP ${home.status}`);
  check("home renders the hero carousel", homeText.includes("Wear it") || homeText.includes("hero"));
  check("home renders product rails", homeText.includes("New arrivals") || homeText.includes("Best sellers"));
  check("home renders the newsletter form", homeText.includes("newsletter") || homeText.includes("Stay in the loop"));

  // --- 3. PLP filters + sort ----------------------------------------------
  const plp = await fetch(`${BASE}/collections/new`);
  const plpText = await plp.text();
  check("PLP returns 200", plp.status === 200, `HTTP ${plp.status}`);
  const plpSize = await fetch(`${BASE}/collections/new?size=XS`);
  const plpSizeText = await plpSize.text();
  check("PLP size filter returns 200", plpSize.status === 200, `HTTP ${plpSize.status}`);
  check("PLP size filter keeps matching products", /product/i.test(plpSizeText) && plpSizeText.includes("Clear filters"));
  const plpSort = await fetch(`${BASE}/collections/new?sort=price-asc`);
  check("PLP sort=price-asc returns 200", plpSort.status === 200, `HTTP ${plpSort.status}`);
  const plpBest = await fetch(`${BASE}/collections/new?sort=best-selling`);
  check("PLP sort=best-selling returns 200", plpBest.status === 200, `HTTP ${plpBest.status}`);
  const plpEmpty = await fetch(`${BASE}/collections/new?size=XXXX`);
  const plpEmptyText = await plpEmpty.text();
  check("PLP empty state renders", plpEmpty.status === 200 && plpEmptyText.includes("No products match these filters"));

  // --- 4. PDP variant switching -------------------------------------------
  const { getProductByHandle } = await import("../packages/db/src/catalogue.ts").catch(() => {
    throw new Error("Run this script with tsx: npx tsx scripts/e2e-storefront.mjs");
  });
  const tee = await getProductByHandle("e2e-3-axis-tee");
  check("e2e product exists in the DB", Boolean(tee), tee ? `${tee.variants.length} variants` : "missing — run e2e-catalogue first");
  if (tee) {
    const [v1, v2] = tee.variants;
    const pdp1 = await fetch(`${BASE}/products/e2e-3-axis-tee?variant=${v1.id}`);
    const pdp1Text = await pdp1.text();
    check("PDP variant 1 returns 200", pdp1.status === 200, `HTTP ${pdp1.status}`);
    check("PDP variant 1 shows its SKU", pdp1Text.includes(v1.sku), v1.sku);
    const pdp2 = await fetch(`${BASE}/products/e2e-3-axis-tee?variant=${v2.id}`);
    const pdp2Text = await pdp2.text();
    check("PDP variant 2 returns 200", pdp2.status === 200, `HTTP ${pdp2.status}`);
    check("PDP variant 2 shows its SKU", pdp2Text.includes(v2.sku), v2.sku);
    check("PDP variant pages differ by variant", pdp1Text !== pdp2Text);
    check("PDP has JSON-LD Product schema", pdp1Text.includes('"@type":"Product"') && pdp1Text.includes("schema.org/InStock"));
    const classic = await fetch(`${BASE}/products/classic-cotton-tee`);
    const classicText = await classic.text();
    check("PDP shows size guide + reviews section", classic.status === 200 && classicText.includes("Size guide") && classicText.includes("Reviews"));
  }

  // --- 5. Search suggestions + results ------------------------------------
  const sugg = await fetch(`${BASE}/api/search/suggest?q=tee`);
  const suggJson = await sugg.json();
  check("search suggest returns products", sugg.status === 200 && Array.isArray(suggJson.products) && suggJson.products.length > 0, `${suggJson.products?.length ?? 0} products`);
  const suggShort = await fetch(`${BASE}/api/search/suggest?q=t`);
  const suggShortJson = await suggShort.json();
  check("search suggest needs 2+ characters", suggShortJson.products.length === 0);
  const searchPage = await fetch(`${BASE}/search?q=tee`);
  const searchText = await searchPage.text();
  check("search results page returns 200 and finds products", searchPage.status === 200 && searchText.includes("result"), `HTTP ${searchPage.status}`);

  // --- 6. Bag ---------------------------------------------------------------
  const bag = await fetch(`${BASE}/bag`);
  check("bag page returns 200", bag.status === 200, `HTTP ${bag.status}`);
  const catApi = await fetch(`${BASE}/api/catalog/products?handles=e2e-3-axis-tee`);
  const catJson = await catApi.json();
  check("catalogue API returns the product for bag lines", catApi.status === 200 && catJson.length === 1 && catJson[0].handle === "e2e-3-axis-tee");

  // --- 7. Account ------------------------------------------------------------
  const signin = await fetch(`${BASE}/account/signin`);
  check("account sign-in page returns 200", signin.status === 200, `HTTP ${signin.status}`);
  const account = await fetch(`${BASE}/account`, { headers: authHeaders, redirect: "manual" });
  check("account overview returns 200 while signed in", account.status === 200, `HTTP ${account.status}`);
  const orders = await fetch(`${BASE}/account/orders`, { headers: authHeaders, redirect: "manual" });
  const ordersText = await orders.text();
  check(
    "order history returns 200 (staff note for admin, empty state for customers)",
    orders.status === 200 && (ordersText.includes("no orders yet") || ordersText.includes("Staff account")),
    `HTTP ${orders.status}`,
  );
  const forgot = await fetch(`${BASE}/account/forgot-password`);
  const forgotText = await forgot.text();
  check("forgot-password page returns 200", forgot.status === 200 && forgotText.includes("Forgot password"), `HTTP ${forgot.status}`);

  // --- 8. SEO + content + checkout placeholder -------------------------------
  const sitemap = await fetch(`${BASE}/sitemap.xml`);
  const sitemapText = await sitemap.text();
  check("sitemap.xml lists products", sitemap.status === 200 && sitemapText.includes("/products/e2e-3-axis-tee"));
  const robots = await fetch(`${BASE}/robots.txt`);
  const robotsText = await robots.text();
  check("robots.txt references the sitemap", robots.status === 200 && robotsText.includes("sitemap.xml"));

  // --- 8b. Newsletter + notify-me APIs (real storage, no email sent) ---------
  const nl = await fetch(`${BASE}/api/newsletter`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "e2e-test@example.com", locale: "en" }),
  });
  check("newsletter API stores a valid email", nl.status === 200, `HTTP ${nl.status}`);
  const nlBad = await fetch(`${BASE}/api/newsletter`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "not-an-email" }),
  });
  check("newsletter API rejects a bad email", nlBad.status === 400, `HTTP ${nlBad.status}`);
  const nm = await fetch(`${BASE}/api/notify-me`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "e2e-test@example.com", variantId: "v-test", productHandle: "e2e-3-axis-tee" }),
  });
  check("notify-me API stores a request", nm.status === 200, `HTTP ${nm.status}`);
  const checkout = await fetch(`${BASE}/checkout`);
  const checkoutText = await checkout.text();
  check("checkout page is the real Phase 6 form (not the placeholder)", checkout.status === 200 && checkoutText.includes("Bangladesh delivery address") && !checkoutText.includes("Phase 6"));
  const content = await fetch(`${BASE}/pages/delivery-returns`);
  check("content page returns 200", content.status === 200, `HTTP ${content.status}`);

  // --- 9. Bengali toggle -------------------------------------------------------
  const homeBn = await fetch(`${BASE}/`, { headers: { Cookie: "rarehaul-locale=bn" } });
  const homeBnText = await homeBn.text();
  check("Bengali toggle renders Bengali strings", homeBn.status === 200 && homeBnText.includes('lang="bn"') && /[\u0980-\u09FF]/.test(homeBnText));

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);
  if (failed.length > 0) process.exit(1);
}

main().catch((e) => {
  console.error("E2E FAILED:", e);
  process.exit(1);
});
