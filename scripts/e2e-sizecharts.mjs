/**
 * Scripted E2E for Phase 4 size charts (spec §7, §16 Phase 4 acceptance).
 * Runs against the production build — start it first, then:
 *
 *   ADMIN_PASSWORD=$ADMIN_SEED_PASSWORD admin password> npx tsx --env-file=.env \
 *     scripts/e2e-sizecharts.mjs [http://localhost:3000]
 *
 * Checks:
 *   1. Create a chart by hand (cm values, incl. a 100 cm cell), assign it
 *      to the Classic Cotton Tee, and confirm the PDP size guide renders
 *      in both units with the matching column highlighted (100 cm = 39.4 in).
 *   2. Create a chart by paste (TSV grid) and one by CSV import, one by
 *      XLSX import; a bad CSV is rejected with row-level errors.
 *   3. Assigning to a product with no Size axis errors unless confirmed.
 *   4. Editing a chart in use bumps the version and keeps a snapshot;
 *      restoring the snapshot works.
 *   5. Delete is blocked while products use the chart, and works after
 *      unassigning.
 *   6. The PDP JSON-LD names the chart as plain text only.
 *
 * Test charts/products are purged at the start and end (direct Prisma
 * deletes, test-tool only — production keeps soft-delete semantics).
 */
import { prisma } from "../packages/db/prisma/client.ts";
import { createProduct } from "../packages/db/src/catalogue.ts";
import {
  assignSizeChart,
  commitSizeChartImport,
  createSizeChart,
  deleteSizeChart,
  getSizeChartById,
  getSizeChartVersion,
  listSizeCharts,
  previewSizeChartCsv,
  previewSizeChartPaste,
  previewSizeChartXlsx,
  restoreSizeChartVersion,
  unassignSizeChart,
  updateSizeChart,
} from "../packages/db/src/sizecharts.ts";
import * as XLSX from "xlsx";

const BASE = process.argv[2] ?? "http://localhost:3000";
const PASSWORD = process.env.ADMIN_PASSWORD;
if (!PASSWORD) {
  console.error("Set ADMIN_PASSWORD (the seed admin password) before running.");
  process.exit(2);
}

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
}

async function loginHeaders() {
  const csrfRes = await fetch(`${BASE}/api/auth/csrf`);
  const { csrfToken } = await csrfRes.json();
  const csrfCookie = (csrfRes.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).join("; ");
  const loginRes = await fetch(`${BASE}/api/auth/callback/credentials`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Cookie: csrfCookie },
    body: new URLSearchParams({ csrfToken, email: "admin@store.local", password: PASSWORD }),
    redirect: "manual",
  });
  const sessionCookie = (loginRes.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).join("; ");
  if (loginRes.status !== 302 || !sessionCookie) throw new Error(`login failed: HTTP ${loginRes.status}`);
  return { Cookie: sessionCookie };
}

async function purge() {
  await prisma.sizeChart.deleteMany({ where: { name: { startsWith: "E2E " } } });
  await prisma.product.deleteMany({ where: { handle: "e2e-no-size-tee" } });
}

async function main() {
  const admin = await prisma.user.findUnique({ where: { email: "admin@store.local" } });
  check("seed admin user exists", Boolean(admin));
  if (!admin) process.exit(1);
  const actor = { id: admin.id, email: admin.email, role: admin.role };

  await purge();

  // --- 1. Create a chart by hand (cm) ------------------------------------
  const hand = await createSizeChart(
    {
      name: "E2E Hand Chart",
      category: "Tops",
      description: "Body measurements in centimetres.",
      howToMeasure: "Measure over a light shirt with the tape level.",
      fitGuide: "Relaxed fit — if you are between sizes, take the smaller one.",
      status: "active",
      measurements: [
        { name: "Chest", howToMeasure: "Around the fullest part of the chest.", order: 0 },
        { name: "Length", order: 1 },
      ],
      sizes: [
        { label: "S", order: 0 },
        { label: "M", order: 1, fitNote: "Relaxed fit" },
        { label: "L", order: 2 },
      ],
      cells: [
        { measurement: "Chest", size: "S", min: 90, max: 95, unit: "cm" },
        { measurement: "Chest", size: "M", min: 96, max: 100, unit: "cm" },
        { measurement: "Chest", size: "L", min: 101, max: 105, unit: "cm" },
        { measurement: "Length", size: "S", min: 68, max: null, unit: "cm" },
        { measurement: "Length", size: "M", min: 70, max: null, unit: "cm" },
        { measurement: "Length", size: "L", min: null, max: null, unit: "cm" },
      ],
    },
    actor,
  );
  check("create chart by hand (cm)", hand.name === "E2E Hand Chart" && hand.version === 1, `id ${hand.id}`);
  const stored = await getSizeChartById(hand.id);
  const chestM = (stored?.cells ?? []).find((c) => c.measurement === "Chest" && c.size === "M");
  check("values stored canonically in cm", chestM?.minCm === 96 && chestM?.maxCm === 100, JSON.stringify(chestM));

  // --- 2. Create by paste --------------------------------------------------
  const pastePreview = previewSizeChartPaste("\tS\tM\nChest\t96–100\t101–105\nLength\t68\t70", "E2E Paste Chart", "cm");
  check("paste preview has no errors", pastePreview.errors.length === 0, pastePreview.errors.map((e) => e.message).join("; "));
  const pasteChart = pastePreview.errors.length === 0 ? await commitSizeChartImport(pastePreview, actor) : null;
  check("create chart by paste", Boolean(pasteChart), pasteChart?.id ?? "commit blocked");

  // --- 3. Create by CSV import (and a bad CSV is rejected) -----------------
  const csvPreview = previewSizeChartCsv("Measurement,S,M\nChest,96–100,101–105\nLength,68,70", "E2E CSV Chart", "cm");
  check("CSV preview has no errors", csvPreview.errors.length === 0, csvPreview.errors.map((e) => e.message).join("; "));
  const csvChart = csvPreview.errors.length === 0 ? await commitSizeChartImport(csvPreview, actor) : null;
  check("create chart by CSV import", Boolean(csvChart), csvChart?.id ?? "commit blocked");
  const badCsv = previewSizeChartCsv("Measurement,S\nChest,not-a-number", "E2E Bad Chart", "cm");
  check("bad CSV reports row-level errors", badCsv.errors.length > 0, badCsv.errors.map((e) => `row ${e.row}: ${e.message}`).join("; "));
  let badCommitBlocked = false;
  try {
    await commitSizeChartImport(badCsv, actor);
  } catch {
    badCommitBlocked = true;
  }
  check("bad CSV cannot be committed", badCommitBlocked);

  // --- 4. Create by XLSX import --------------------------------------------
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.aoa_to_sheet([
      ["Measurement", "S", "M"],
      ["Chest", "96–100", "101–105"],
      ["Length", "68", "70"],
    ]),
    "Sheet1",
  );
  const xlsxBuffer = XLSX.write(wb, { type: "buffer", bookType: "xlsx" });
  const xlsxPreview = previewSizeChartXlsx(xlsxBuffer, "E2E XLSX Chart", "cm");
  check("XLSX preview has no errors", xlsxPreview.errors.length === 0, xlsxPreview.errors.map((e) => e.message).join("; "));
  const xlsxChart = xlsxPreview.errors.length === 0 ? await commitSizeChartImport(xlsxPreview, actor) : null;
  check("create chart by XLSX import", Boolean(xlsxChart), xlsxChart?.id ?? "commit blocked");

  // --- 5. Assign to a product with no Size axis ----------------------------
  const noSize = await createProduct(
    {
      title: "E2E No-Size Tee",
      handle: "e2e-no-size-tee",
      description: "Test product with no Size option.",
      status: "draft",
      optionNames: ["Colour"],
      optionValues: { Colour: [{ value: "Black", order: 0 }] },
      variants: [
        { variantKey: "Black", optionValues: { Colour: "Black" }, sku: "E2E-NOSIZE-BLACK", pricePaisa: 100000, compareAtPaisa: null, barcode: null, weightGrams: 180, stock: 5, status: "active" },
      ],
      tags: [],
      images: [],
    },
    actor,
  );
  check("create Colour-only test product", Boolean(noSize.id));
  let noSizeBlocked = false;
  try {
    await assignSizeChart(hand.id, [noSize.id], actor);
  } catch (e) {
    noSizeBlocked = String(e instanceof Error ? e.message : e).length > 0;
  }
  check("assign to a product with no Size axis is blocked", noSizeBlocked);
  const confirmed = await assignSizeChart(hand.id, [noSize.id], actor, { confirmNoSizeAxis: true });
  check("assign with confirmation works", confirmed.assigned === 1);
  await unassignSizeChart([noSize.id], actor);

  // --- 6. Assign to the Classic Cotton Tee ----------------------------------
  const tee = await prisma.product.findUnique({
    where: { handle: "classic-cotton-tee" },
    include: { variants: { select: { id: true, optionValues: true } } },
  });
  check("seed tee exists", Boolean(tee));
  const assigned = await assignSizeChart(hand.id, [tee.id], actor);
  check("assign chart to the tee", assigned.assigned === 1, `warnings: ${assigned.warnings.join("; ") || "none"}`);
  check(
    "assign warns about tee sizes with no column (XS, XL)",
    assigned.warnings.some((w) => w.includes("XS")) && assigned.warnings.some((w) => w.includes("XL")),
    assigned.warnings.join(" | "),
  );
  const mVariant = tee.variants.find((v) => {
    const o = v.optionValues;
    return o.Size === "M" && o.Colour === "Black" && o.Material === "Cotton";
  });
  check("tee has an M/Black/Cotton variant", Boolean(mVariant));

  // --- 7. Publish the live theme (seeded from the repo files) and check the PDP
  const headers = await loginHeaders();
  const listRes = await fetch(`${BASE}/api/admin/themes`, { headers });
  const listJson = await listRes.json();
  const def = (listJson?.themes ?? []).find((t) => t.name === "Default");
  check("Default theme exists in the library", Boolean(def));
  if (def) {
    const pubRes = await fetch(`${BASE}/api/admin/themes/${def.id}/publish`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    check("publish Default theme (repo files incl. Phase 4 modal)", pubRes.status === 200, `HTTP ${pubRes.status}`);
  }

  const pdpRes = await fetch(`${BASE}/products/classic-cotton-tee?variant=${mVariant.id}`);
  const pdp = await pdpRes.text();
  check("PDP returns 200", pdpRes.status === 200, `HTTP ${pdpRes.status}`);
  check("PDP size guide renders the chart table", pdp.includes("size-chart-table") && pdp.includes("96–100"));
  // The 96–100 cm range renders as data-in="37.8–39.4" (100 cm = 39.4 in).
  check("PDP shows the cm→in conversion (100 cm = 39.4 in)", pdp.includes('data-in="37.8–39.4"'), "data-in 37.8–39.4 present");
  check("PDP highlights the selected size column (M)", pdp.includes('data-size="M" class="is-selected"'));
  check("PDP size guide has accessible tabs", pdp.includes('role="tablist"') && pdp.includes("How to measure") && pdp.includes("Fit guide"));
  check("PDP size guide has a cm/in unit toggle", pdp.includes('data-unit="cm"') && pdp.includes('data-unit="in"'));
  check("PDP size guide has the “Not sure?” line", pdp.includes("Not sure?"));
  const ldMatch = pdp.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
  const ld = ldMatch?.[1] ?? "";
  check("JSON-LD names the chart as plain text only", ld.includes("E2E Hand Chart") && !ld.includes("<table"), ld.slice(0, 120));

  // --- 8. Versioning: edit while in use, snapshot, restore -----------------
  const edited = await updateSizeChart(
    hand.id,
    {
      name: "E2E Hand Chart",
      category: "Tops",
      description: "Body measurements in centimetres.",
      howToMeasure: "Measure over a light shirt with the tape level.",
      fitGuide: "Relaxed fit — if you are between sizes, take the smaller one.",
      status: "active",
      measurements: [
        { name: "Chest", howToMeasure: "Around the fullest part of the chest.", order: 0 },
        { name: "Length", order: 1 },
      ],
      sizes: [
        { label: "S", order: 0 },
        { label: "M", order: 1, fitNote: "Relaxed fit" },
        { label: "L", order: 2 },
      ],
      cells: [
        { measurement: "Chest", size: "S", min: 90, max: 95, unit: "cm" },
        { measurement: "Chest", size: "M", min: 96, max: 100, unit: "cm" },
        { measurement: "Chest", size: "L", min: 101, max: 105, unit: "cm" },
        { measurement: "Length", size: "S", min: 68, max: null, unit: "cm" },
        { measurement: "Length", size: "M", min: 71, max: null, unit: "cm" },
        { measurement: "Length", size: "L", min: null, max: null, unit: "cm" },
      ],
    },
    actor,
    hand.version,
  );
  check("editing a chart in use bumps the version", edited.chart.version === 2 && edited.versionBumped === true, `v${edited.chart.version}`);
  const snapshot = await getSizeChartVersion(hand.id, 1);
  const snapLengthM = (snapshot?.snapshot?.cells ?? []).find((c) => c.measurement === "Length" && c.size === "M");
  check("old version kept as a snapshot (Length M was 70)", snapLengthM?.maxCm === 70 || snapLengthM?.minCm === 70, JSON.stringify(snapLengthM));
  const restored = await restoreSizeChartVersion(hand.id, 1, actor);
  check("restore creates a new version from the snapshot", restored.version === 3, `v${restored.version}`);
  const restoredChart = await getSizeChartById(hand.id);
  const restoredLengthM = (restoredChart?.cells ?? []).find((c) => c.measurement === "Length" && c.size === "M");
  check("restored content matches the snapshot", restoredLengthM?.minCm === 70, JSON.stringify(restoredLengthM));

  // --- 9. Delete blocked while in use, works after unassign -----------------
  let deleteBlocked = false;
  try {
    await deleteSizeChart(hand.id, actor);
  } catch (e) {
    deleteBlocked = /classic cotton tee/i.test(e instanceof Error ? e.message : String(e));
  }
  check("delete is blocked while products use the chart", deleteBlocked);
  await unassignSizeChart([tee.id], actor);
  await deleteSizeChart(hand.id, actor);
  const gone = await getSizeChartById(hand.id);
  check("delete works after unassigning", gone === null);
  const remaining = await listSizeCharts();
  check("other E2E charts still listed", remaining.some((c) => c.name === "E2E Paste Chart"));

  await purge();
  check("cleanup purges E2E charts and test product", (await listSizeCharts()).every((c) => !c.name.startsWith("E2E ")));

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);
  if (failed.length > 0) process.exit(1);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
