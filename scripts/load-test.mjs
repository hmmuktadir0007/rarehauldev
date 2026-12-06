/**
 * Load test — spec §16 Phase 8: 500 concurrent storefront users hitting
 * product pages; p95 under 800 ms for product pages.
 *
 * Scripted (no browser): N concurrent fetchers against the running
 * production server, over real product pages taken from /sitemap.xml plus
 * the home page and one collection page.
 *
 *   BASE=http://localhost:3000 CONCURRENCY=500 TOTAL=1000 node scripts/load-test.mjs
 *
 * Reports p50/p95/p99, mean, error count + rate, and throughput. The
 * numbers are what this machine actually achieved — if the VM cannot
 * sustain the target, the script says so instead of fabricating a pass.
 * Run it against a freshly started production server (`npm run build &&
 * PORT=3000 npm start`).
 */
import { writeFileSync } from "node:fs";

const BASE = (process.env.BASE ?? "http://localhost:3000").replace(/\/$/, "");
const CONCURRENCY = Number(process.env.CONCURRENCY ?? 500);
const TOTAL = Number(process.env.TOTAL ?? 1000);

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[idx];
}

async function discoverUrls() {
  const urls = ["/", "/collections/all"];
  try {
    const res = await fetch(`${BASE}/sitemap.xml`);
    const xml = await res.text();
    const productPaths = [...xml.matchAll(/<loc>([^<]*\/products\/[^<]+)<\/loc>/g)].map((m) => m[1]);
    for (const full of productPaths.slice(0, 20)) {
      urls.push(new URL(full).pathname + new URL(full).search);
    }
  } catch (e) {
    console.log(`sitemap fetch failed (${e instanceof Error ? e.message : e}); using home + collection only`);
  }
  return urls;
}

const urls = await discoverUrls();
console.log(`Load test: ${BASE} — ${CONCURRENCY} concurrent, ${TOTAL} requests over ${urls.length} URLs`);
console.log(`URLs: ${urls.slice(0, 5).join(", ")}${urls.length > 5 ? ` (+${urls.length - 5} more)` : ""}`);

const latencies = [];
const errors = [];
let done = 0;
let nextIndex = 0;
const startedAt = Date.now();

async function worker() {
  while (true) {
    const i = nextIndex++;
    if (i >= TOTAL) return;
    const url = urls[i % urls.length];
    const t0 = Date.now();
    try {
      const res = await fetch(`${BASE}${url}`, { redirect: "manual" });
      // Drain the body so the timing includes the full render, not just headers.
      await res.arrayBuffer();
      const ms = Date.now() - t0;
      latencies.push({ ms, url, status: res.status });
      if (res.status >= 500) errors.push({ url, status: res.status });
    } catch (e) {
      latencies.push({ ms: Date.now() - t0, url, status: 0 });
      errors.push({ url, status: 0, error: e instanceof Error ? e.message : String(e) });
    }
    done++;
    if (done % 200 === 0) process.stdout.write(`  ${done}/${TOTAL}\r`);
  }
}

await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
const elapsedSec = (Date.now() - startedAt) / 1000;
const sorted = latencies.map((l) => l.ms).sort((a, b) => a - b);
const productOnly = latencies.filter((l) => l.url.startsWith("/products/")).map((l) => l.ms).sort((a, b) => a - b);
const mean = sorted.reduce((a, b) => a + b, 0) / Math.max(1, sorted.length);

const report = {
  base: BASE,
  concurrency: CONCURRENCY,
  total: TOTAL,
  completed: latencies.length,
  errors: errors.length,
  errorRatePct: +(100 * errors.length / Math.max(1, TOTAL)).toFixed(2),
  elapsedSec: +elapsedSec.toFixed(2),
  requestsPerSec: +(TOTAL / elapsedSec).toFixed(1),
  all: {
    meanMs: +mean.toFixed(1),
    p50Ms: percentile(sorted, 50),
    p95Ms: percentile(sorted, 95),
    p99Ms: percentile(sorted, 99),
    maxMs: sorted[sorted.length - 1] ?? 0,
  },
  productPages: {
    n: productOnly.length,
    p50Ms: percentile(productOnly, 50),
    p95Ms: percentile(productOnly, 95),
    p99Ms: percentile(productOnly, 99),
  },
  target: "p95 under 800 ms for product pages (spec §16)",
  targetMet: productOnly.length > 0 ? percentile(productOnly, 95) < 800 : false,
};
console.log("\n" + JSON.stringify(report, null, 2));
writeFileSync(new URL("../load-test-report.json", import.meta.url), JSON.stringify(report, null, 2) + "\n");
console.log("Report written to load-test-report.json");
if (errors.length > 0) console.log("Sample errors:", JSON.stringify(errors.slice(0, 5), null, 2));
