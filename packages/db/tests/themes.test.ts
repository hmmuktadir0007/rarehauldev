/**
 * Theme service integration tests — spec §3A.9 / §3A.11 / §3A.12 / §3A.13.
 * Run against a REAL Postgres 16 (the local `ecommerce_test` database):
 *   TEST_DATABASE_URL=<redacted>
 *   npm test --workspace=@ecommerce/db
 * The suite is skipped with a clear message when TEST_DATABASE_URL is unset.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";
import {
  createTheme,
  getTheme,
  listThemes,
  saveThemeFiles,
  duplicateTheme,
  deleteTheme,
  validateThemeForPublish,
  publishTheme,
  rollbackTheme,
  createPreviewToken,
  resolvePreviewToken,
  logRender,
  checkAutoRollback,
  seedNotificationTemplates,
  listNotificationTemplates,
  renderNotificationTemplate,
  type ThemeActor,
} from "../src/themes";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.join(TEST_DIR, "..", "..", "..");
const TEST_URL = process.env.TEST_DATABASE_URL ?? "";
const hasDb = Boolean(TEST_URL);
const describeDb = hasDb ? describe : describe.skip;

let prisma: PrismaClient;
const ACTOR: ThemeActor = { id: "user-test-admin", name: "Test Admin" };

async function readThemeDir(dir: string, base = ""): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const rel = base ? `${base}/${entry.name}` : entry.name;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) Object.assign(out, await readThemeDir(full, rel));
    else out[rel] = await readFile(full, "utf8");
  }
  return out;
}

describeDb("theme service (§3A.11)", () => {
  let defaultFiles: Record<string, string>;

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: TEST_URL } } });
    defaultFiles = await readThemeDir(path.join(REPO_ROOT, "themes", "default"));
    // AuditLog.userId is a foreign key — the test actor must exist.
    await prisma.user.upsert({
      where: { id: ACTOR.id },
      update: {},
      create: { id: ACTOR.id, email: "test-admin@store.local", name: "Test Admin", role: "Owner" },
    });
  });

  afterAll(async () => {
    await prisma.theme.deleteMany({ where: { name: { startsWith: "Test Theme" } } });
    await prisma.$disconnect();
  });

  it("creates a theme with an initial version and lists it", async () => {
    const id = await createTheme("Test Theme A", defaultFiles, ACTOR);
    const theme = await getTheme(id);
    expect(theme?.name).toBe("Test Theme A");
    expect(theme?.status).toBe("DRAFT");
    expect(theme?.versions).toHaveLength(1);
    expect(theme?.versions[0].summary).toBe("Initial version");
    expect((await listThemes()).some((t) => t.id === id)).toBe(true);
  });

  it("saves files as a new version with a diff summary", async () => {
    const id = await createTheme("Test Theme B", defaultFiles, ACTOR);
    const changed = { ...defaultFiles, "templates/index.json": JSON.stringify({ sections: {}, order: [] }) };
    const result = await saveThemeFiles(id, changed, ACTOR);
    expect(result.version).toBe(2);
    expect(result.changedFiles).toBe(1);
    const theme = await getTheme(id);
    expect(theme?.versions).toHaveLength(2);
  });

  it("blocks saving files to a LIVE theme", async () => {
    const id = await createTheme("Test Theme C", defaultFiles, ACTOR);
    const published = await publishTheme(id, ACTOR);
    expect(published.ok).toBe(true);
    await expect(saveThemeFiles(id, defaultFiles, ACTOR)).rejects.toThrow(/live theme/);
    // Clean up: demote so later tests are not affected.
    await prisma.theme.update({ where: { id }, data: { status: "DRAFT" } });
  });

  it("publishes a valid theme and blocks a broken one", async () => {
    const goodId = await createTheme("Test Theme D", defaultFiles, ACTOR);
    const check = await validateThemeForPublish(defaultFiles);
    expect(check.ok).toBe(true);
    expect(check.testRenders.length).toBeGreaterThan(0);
    expect(check.testRenders.every((r) => r.ok)).toBe(true);
    const published = await publishTheme(goodId, ACTOR);
    expect(published.ok).toBe(true);

    const broken = {
      ...defaultFiles,
      "sections/hero-carousel.liquid": "{{ x | nosuchfilter }}\n{% schema %}{\"name\": \"Hero\", \"settings\": []}{% endschema %}",
    };
    const badCheck = await validateThemeForPublish(broken);
    expect(badCheck.ok).toBe(false);
    expect(badCheck.errors.length).toBeGreaterThan(0);
    const badId = await createTheme("Test Theme E", broken, ACTOR);
    const blocked = await publishTheme(badId, ACTOR);
    expect(blocked.ok).toBe(false);
    const stillDraft = await getTheme(badId);
    expect(stillDraft?.status).toBe("DRAFT");
    const live = await getTheme(goodId);
    expect(live?.status).toBe("LIVE");
    await prisma.theme.update({ where: { id: goodId }, data: { status: "DRAFT" } });
  });

  it("rolls back to an earlier version (history preserved)", async () => {
    const id = await createTheme("Test Theme F", defaultFiles, ACTOR);
    const changed = { ...defaultFiles, "config/settings_data.json": JSON.stringify({ color_primary: "#FF0000" }) };
    await saveThemeFiles(id, changed, ACTOR);
    const rolled = await rollbackTheme(id, 1, ACTOR);
    expect(rolled.version).toBe(3);
    const theme = await getTheme(id);
    expect(theme?.versions).toHaveLength(3);
    expect(theme?.files["config/settings_data.json"]).toBe(defaultFiles["config/settings_data.json"]);
  });

  it("duplicates and deletes a draft, but never the live theme", async () => {
    const id = await createTheme("Test Theme G", defaultFiles, ACTOR);
    const copyId = await duplicateTheme(id, ACTOR);
    const copy = await getTheme(copyId);
    expect(copy?.name).toBe("Test Theme G copy");
    await deleteTheme(copyId, ACTOR);
    expect(await getTheme(copyId)).toBeNull();

    const liveId = await createTheme("Test Theme H", defaultFiles, ACTOR);
    expect((await publishTheme(liveId, ACTOR)).ok).toBe(true);
    await expect(deleteTheme(liveId, ACTOR)).rejects.toThrow(/live theme/);
    await prisma.theme.update({ where: { id: liveId }, data: { status: "DRAFT" } });
    await deleteTheme(liveId, ACTOR);
  });

  it("creates a 7-day preview token and resolves it", async () => {
    const id = await createTheme("Test Theme I", defaultFiles, ACTOR);
    const { token, expiresAt } = await createPreviewToken(id, ACTOR);
    expect(token).toHaveLength(48);
    expect(expiresAt.getTime() - Date.now()).toBeGreaterThan(6 * 24 * 60 * 60 * 1000);
    const resolved = await resolvePreviewToken(token);
    expect(resolved?.id).toBe(id);
    expect(await resolvePreviewToken("nope")).toBeNull();
  });

  it("auto-rolls back when the live error rate exceeds 2% in 5 minutes", async () => {
    const id = await createTheme("Test Theme J", defaultFiles, ACTOR);
    await saveThemeFiles(id, { ...defaultFiles, "config/settings_data.json": JSON.stringify({ color_primary: "#00FF00" }) }, ACTOR);
    expect((await publishTheme(id, ACTOR)).ok).toBe(true);
    // 10 renders, 3 failed → 30% error rate.
    for (let i = 0; i < 7; i++) await logRender(id, "index", true, null, 12);
    for (let i = 0; i < 3; i++) await logRender(id, "index", false, "boom", 5);
    const result = await checkAutoRollback(id, ACTOR);
    expect(result.rolledBack).toBe(true);
    const theme = await getTheme(id);
    expect(theme?.files["config/settings_data.json"]).toBe(defaultFiles["config/settings_data.json"]);
    expect(theme?.versions.some((v) => v.summary.startsWith("Auto-rollback"))).toBe(true);
    await prisma.theme.update({ where: { id }, data: { status: "DRAFT" } });
  });

  it("does not auto-roll back below the error threshold", async () => {
    const id = await createTheme("Test Theme K", defaultFiles, ACTOR);
    expect((await publishTheme(id, ACTOR)).ok).toBe(true);
    for (let i = 0; i < 99; i++) await logRender(id, "index", true, null, 12);
    await logRender(id, "index", false, "boom", 5);
    const result = await checkAutoRollback(id, ACTOR);
    expect(result.rolledBack).toBe(false);
    await prisma.theme.update({ where: { id }, data: { status: "DRAFT" } });
  });

  it("auto-rollback honours the Security settings threshold (§14)", async () => {
    // The threshold lives in the `security` settings key (Settings →
    // Security), not only in the env var — a 30% spike must NOT roll back
    // while the admin-set threshold is 50%, and MUST roll back once the
    // threshold is back at 2%. Skipped if an env override is present,
    // because the env deliberately takes precedence over the setting.
    if (process.env.RAREHAUL_AUTO_ROLLBACK_THRESHOLD_PCT !== undefined) return;
    const { updateSecuritySettings } = await import("../src/settings");
    const id = await createTheme("Test Theme L", defaultFiles, ACTOR);
    await saveThemeFiles(id, { ...defaultFiles, "config/settings_data.json": JSON.stringify({ color_primary: "#00FF00" }) }, ACTOR);
    expect((await publishTheme(id, ACTOR)).ok).toBe(true);
    try {
      await updateSecuritySettings({ autoRollbackThresholdPct: 50 }, ACTOR);
      for (let i = 0; i < 7; i++) await logRender(id, "index", true, null, 12);
      for (let i = 0; i < 3; i++) await logRender(id, "index", false, "boom", 5);
      const held = await checkAutoRollback(id, ACTOR);
      expect(held.rolledBack).toBe(false); // 30% < 50% admin threshold
      await updateSecuritySettings({ autoRollbackThresholdPct: 2 }, ACTOR);
      const rolled = await checkAutoRollback(id, ACTOR);
      expect(rolled.rolledBack).toBe(true); // 30% > 2% admin threshold
      expect(rolled.rolledBack).toBe(true); // 30% > 2% admin threshold
    } finally {
      await updateSecuritySettings({ autoRollbackThresholdPct: 2 }, ACTOR);
      await prisma.theme.update({ where: { id }, data: { status: "DRAFT" } });
    }
  });

  it("seeds and renders notification templates (§3A.13)", async () => {
    await seedNotificationTemplates(ACTOR);
    const templates = await listNotificationTemplates();
    expect(templates.length).toBeGreaterThanOrEqual(6);
    const confirmed = await renderNotificationTemplate("order_confirmation", {
      customer: { first_name: "Asha" },
      order: { name: "#1001", total_price: 250000, url: "/account/orders/1001" },
    });
    expect(confirmed.subject).toContain("#1001");
    expect(confirmed.body).toContain("Asha");
    expect(confirmed.body).toContain("৳2,500.00");
    const rendered = await renderNotificationTemplate("order_shipped", {
      customer: { first_name: "Asha" },
      order: { name: "#1001", total_price: 250000, url: "/account/orders/1001" },
    });
    expect(rendered.subject).toContain("#1001");
    expect(rendered.body).toContain("Asha");
    expect(rendered.body).toContain("/account/orders/1001");
  });
});
