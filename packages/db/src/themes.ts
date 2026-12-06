/**
 * Theme service — spec §3A.9 / §3A.11 / §3A.12 / §3A.13.
 *
 * Themes live in Postgres (Theme.files = full file map). Every save creates
 * a ThemeVersion snapshot; rollback creates a new version, never deletes
 * history. Publishing runs the §3A.12 validation pass (linter + template
 * checks + test render of every template) and only flips the LIVE flag
 * when it passes. The live theme's files are never edited in place —
 * edits go to a draft copy.
 *
 * Auto-rollback (§3A.11): ThemeRenderLog records one row per theme page
 * render (live + preview). After a failed render, checkAutoRollback()
 * counts the live theme's renders in the last 5 minutes; if at least
 * 10 renders happened and the error rate is above the threshold
 * (default 2%), the theme's files revert to the version before the
 * published snapshot and an audit entry is written.
 * Measurement is therefore: error rate = failed theme renders / all
 * theme renders for the live theme in the 5 minutes after publishing
 * (the window is rolling; the check runs on every failed render).
 *
 * Where the threshold comes from (precedence):
 * 1. Env override `RAREHAUL_AUTO_ROLLBACK_THRESHOLD_PCT` (and
 *    `RAREHAUL_AUTO_ROLLBACK_ENABLED=0` to disable) — for ops/CI.
 * 2. The `security` settings key (`autoRollbackEnabled`,
 *    `autoRollbackThresholdPct`), editable in Settings → Security.
 * An unset env falls through to the DB setting; the DB default is
 * enabled at 2%.
 */
import { randomBytes } from "node:crypto";
import { prisma } from "../prisma/client";
import { getSecuritySettings } from "./settings";
import {
  createThemeEngine,
  lintTheme,
  lintSummary,
  loadTemplate,
  sectionTypesInFiles,
  diffFiles,
  summarizeChanges,
  buildShopScope,
  buildRoutesScope,
  buildCartScope,
  buildProductScope,
  buildCollectionScope,
  type ThemeTemplate,
  type ThemeFileMap,
} from "@ecommerce/theme-engine";

export type ThemeFiles = Record<string, string>;

export interface ThemeActor {
  id: string;
  name?: string;
}

const PREVIEW_TOKEN_TTL_DAYS = 7;
const AUTO_ROLLBACK_WINDOW_MINUTES = 5;
const AUTO_ROLLBACK_MIN_RENDERS = 10;

async function autoRollbackEnabled(): Promise<boolean> {
  const env = process.env.RAREHAUL_AUTO_ROLLBACK_ENABLED;
  if (env === "0") return false;
  if (env === "1") return true;
  const settings = await getSecuritySettings().catch(() => null);
  return settings?.autoRollbackEnabled ?? true;
}

async function autoRollbackThreshold(): Promise<number> {
  const envRaw = process.env.RAREHAUL_AUTO_ROLLBACK_THRESHOLD_PCT;
  if (envRaw !== undefined) {
    const parsed = Number(envRaw);
    return Number.isFinite(parsed) && parsed > 0 && parsed < 100 ? parsed / 100 : 0.02;
  }
  const settings = await getSecuritySettings().catch(() => null);
  const pct = settings?.autoRollbackThresholdPct ?? 2;
  return pct > 0 && pct < 100 ? pct / 100 : 0.02;
}

function filesOf(theme: { files: unknown }): ThemeFiles {
  return (theme.files ?? {}) as ThemeFiles;
}

/** Canonical JSON for a file map (sorted keys) so content can be compared. */
function sortFileMap(files: ThemeFiles): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of Object.keys(files).sort()) out[key] = files[key];
  return out;
}

async function writeAudit(actor: ThemeActor, action: string, entity: string, entityId: string, after?: unknown) {
  await prisma.auditLog.create({
    data: { userId: actor.id, action, entity, entityId, after: (after ?? null) as never },
  });
}

async function createVersion(themeId: string, files: ThemeFiles, summary: string, actor: ThemeActor) {
  const last = await prisma.themeVersion.findFirst({
    where: { themeId },
    orderBy: { version: "desc" },
    select: { version: true },
  });
  return prisma.themeVersion.create({
    data: { themeId, version: (last?.version ?? 0) + 1, summary, files: files as never, createdBy: actor.id },
  });
}

/** List themes (library view): live/draft/archived with last-updated + who. */
export async function listThemes() {
  const themes = await prisma.theme.findMany({
    orderBy: [{ status: "asc" }, { updatedAt: "desc" }],
    include: { _count: { select: { versions: true } } },
  });
  return themes.map((t) => ({
    id: t.id,
    name: t.name,
    status: t.status,
    updatedAt: t.updatedAt,
    updatedBy: t.updatedBy,
    createdAt: t.createdAt,
    versionCount: t._count.versions,
    fileCount: Object.keys(filesOf(t)).length,
  }));
}

export async function getTheme(id: string) {
  const t = await prisma.theme.findUnique({
    where: { id },
    include: { versions: { orderBy: { version: "desc" } } },
  });
  if (!t) return null;
  return {
    id: t.id,
    name: t.name,
    status: t.status,
    files: filesOf(t),
    updatedAt: t.updatedAt,
    updatedBy: t.updatedBy,
    createdAt: t.createdAt,
    versions: t.versions.map((v) => ({
      id: v.id,
      version: v.version,
      summary: v.summary,
      createdBy: v.createdBy,
      createdAt: v.createdAt,
    })),
  };
}

export async function getLiveTheme() {
  const t = await prisma.theme.findFirst({ where: { status: "LIVE" } });
  return t ? { id: t.id, name: t.name, files: filesOf(t), updatedAt: t.updatedAt } : null;
}

/** Create a theme from a file map (seed / duplicate / ZIP import). */
export async function createTheme(name: string, files: ThemeFiles, actor: ThemeActor, status: "DRAFT" | "ARCHIVED" = "DRAFT") {
  const theme = await prisma.theme.create({
    data: { name, status, files: files as never, createdBy: actor.id, updatedBy: actor.id },
  });
  await createVersion(theme.id, files, "Initial version", actor);
  await writeAudit(actor, "themes.create", "Theme", theme.id, { name });
  return theme.id;
}

export async function renameTheme(id: string, name: string, actor: ThemeActor) {
  const clean = name.trim();
  if (!clean) throw new Error("Theme name is required");
  await prisma.theme.update({ where: { id }, data: { name: clean, updatedBy: actor.id } });
  await writeAudit(actor, "themes.rename", "Theme", id, { name: clean });
}

export async function duplicateTheme(id: string, actor: ThemeActor, name?: string) {
  const t = await prisma.theme.findUnique({ where: { id } });
  if (!t) throw new Error("Theme not found");
  const copyName = name?.trim() || `${t.name} copy`;
  return createTheme(copyName, filesOf(t), actor);
}

/** Delete a theme — never the live one. */
export async function deleteTheme(id: string, actor: ThemeActor) {
  const t = await prisma.theme.findUnique({ where: { id } });
  if (!t) throw new Error("Theme not found");
  if (t.status === "LIVE") throw new Error("The live theme cannot be deleted — publish another theme first");
  await prisma.theme.delete({ where: { id } });
  await writeAudit(actor, "themes.delete", "Theme", id, { name: t.name });
}

export async function archiveTheme(id: string, actor: ThemeActor) {
  const t = await prisma.theme.findUnique({ where: { id } });
  if (!t) throw new Error("Theme not found");
  if (t.status === "LIVE") throw new Error("The live theme cannot be archived — publish another theme first");
  await prisma.theme.update({ where: { id }, data: { status: "ARCHIVED", updatedBy: actor.id } });
  await writeAudit(actor, "themes.archive", "Theme", id, { name: t.name });
}

/**
 * Save files to a draft theme. Creates a version with a diff summary.
 * Blocked on LIVE themes — duplicate to a draft and edit that instead.
 */
export async function saveThemeFiles(id: string, files: ThemeFiles, actor: ThemeActor, summary?: string) {
  const t = await prisma.theme.findUnique({ where: { id } });
  if (!t) throw new Error("Theme not found");
  if (t.status === "LIVE") {
    throw new Error("The live theme cannot be edited directly — duplicate it to a draft first");
  }
  const before = filesOf(t);
  const diffs = diffFiles(before, files).filter((d) => d.status !== "unchanged");
  const autoSummary = summary ?? summarizeChanges(before, files);
  const version = await createVersion(id, files, autoSummary, actor);
  await prisma.theme.update({ where: { id }, data: { files: files as never, updatedBy: actor.id } });
  await writeAudit(actor, "themes.save", "Theme", id, { version: version.version, changes: diffs.length });
  return { version: version.version, summary: autoSummary, changedFiles: diffs.length };
}

export async function getThemeVersion(themeId: string, version: number) {
  return prisma.themeVersion.findUnique({ where: { themeId_version: { themeId, version } } });
}

export async function diffThemeVersions(themeId: string, fromVersion: number, toVersion: number) {
  const [a, b] = await Promise.all([
    getThemeVersion(themeId, fromVersion),
    getThemeVersion(themeId, toVersion),
  ]);
  if (!a || !b) throw new Error("Version not found");
  return diffFiles(a.files as ThemeFiles, b.files as ThemeFiles).filter((d) => d.status !== "unchanged");
}

/** Rollback: restore a version's files as a NEW version (history preserved). */
export async function rollbackTheme(id: string, version: number, actor: ThemeActor) {
  const t = await prisma.theme.findUnique({ where: { id } });
  if (!t) throw new Error("Theme not found");
  const v = await getThemeVersion(id, version);
  if (!v) throw new Error(`Version ${version} not found`);
  const files = v.files as ThemeFiles;
  const created = await createVersion(id, files, `Rollback to version ${version}`, actor);
  await prisma.theme.update({ where: { id }, data: { files: files as never, updatedBy: actor.id } });
  await writeAudit(actor, "themes.rollback", "Theme", id, { toVersion: version, newVersion: created.version });
  return { version: created.version };
}

// ---------------------------------------------------------------------------
// Validation + publishing (§3A.12)
// ---------------------------------------------------------------------------

export interface PublishCheck {
  ok: boolean;
  errors: string[];
  warnings: string[];
  testRenders: Array<{ template: string; ok: boolean; error?: string; durationMs: number }>;
}

/** Minimal fixture objects for test renders (never shown to shoppers). */
function fixtureScope(templateName: string, extra: Record<string, unknown>): Record<string, unknown> {
  const product = buildProductScope({
    id: "fixture",
    handle: "classic-cotton-tee",
    title: "Classic Cotton Tee",
    description: "Fixture product for theme test renders.",
    optionNames: ["Size"],
    variants: [{ id: "fv1", sku: "FIX-S", pricePaisa: 125000, compareAtPaisa: null, onHand: 3, reserved: 0, optionValues: { Size: "S" } }],
    images: [{ url: "/img/fixture.jpg", altText: "Classic Cotton Tee" }],
  });
  const collection = buildCollectionScope({ handle: "new", title: "New arrivals", products: [product] });
  const base: Record<string, unknown> = {
    shop: buildShopScope({ name: "Rarehaul", currency: "BDT" }),
    routes: buildRoutesScope(),
    cart: buildCartScope([]),
    request: { page: 1, path: "/" },
    localization: { language: { iso_code: "en" }, country: { iso_code: "BD" } },
    linklists: { "main-menu": { links: [{ title: "Home", url: "/" }] } },
    template: templateName,
    page_title: "Rarehaul",
    page_description: "",
    canonical_url: "https://rarehaul.store/",
    product,
    collection,
    search: { results: [product], results_count: 1, terms: "tee" },
    page: { title: "About", body: "<p>About Rarehaul.</p>", url: "/pages/about" },
    article: { title: "News", content: "<p>News.</p>", url: "/blogs/news/article" },
    blog: { title: "News", articles: [], url: "/blogs/news" },
    order: { name: "#1001", total_price: 125000, url: "/account/orders/1001", line_items: [] },
    customer: null,
    ...extra,
  };
  return base;
}

function settingsFromFiles(files: ThemeFiles): Record<string, unknown> {
  try {
    const data = JSON.parse(files["config/settings_data.json"] ?? "{}") as Record<string, unknown>;
    const schema = JSON.parse(files["config/settings_schema.json"] ?? "[]") as Array<{
      settings: Array<{ id: string; default?: unknown }>;
    }>;
    const out: Record<string, unknown> = { ...data };
    for (const group of schema) {
      for (const s of group.settings ?? []) {
        if (out[s.id] === undefined && s.default !== undefined) out[s.id] = s.default;
      }
    }
    return out;
  } catch {
    return {};
  }
}

function localesFromFiles(files: ThemeFiles): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  for (const [path, content] of Object.entries(files)) {
    const m = path.match(/^locales\/([a-z]{2})(?:\.default)?\.json$/);
    if (!m) continue;
    try {
      out[m[1]] = JSON.parse(content) as Record<string, string>;
    } catch {
      // Invalid locale JSON is caught by the linter.
    }
  }
  return out;
}

/** Test-render every template in the theme against the fixture scope. */
export async function testRenderTheme(
  files: ThemeFiles,
  extraScope: Record<string, unknown> = {},
): Promise<PublishCheck["testRenders"]> {
  const engine = createThemeEngine(files, {
    locales: localesFromFiles(files),
    globals: { settings: settingsFromFiles(files) },
  });
  const types = sectionTypesInFiles(files);
  const results: PublishCheck["testRenders"] = [];
  const templateFiles = Object.keys(files).filter((p) => p.startsWith("templates/") && p.endsWith(".json"));
  for (const path of templateFiles.sort()) {
    const name = path.slice("templates/".length, -".json".length);
    const started = Date.now();
    try {
      const loaded = loadTemplate(files[path], types);
      if (!loaded.ok) throw new Error(loaded.errors.join("; "));
      const scope = fixtureScope(name, extraScope);
      const rendered = await engine.renderPage(loaded.template as ThemeTemplate, scope);
      if (rendered.sectionErrors.length) {
        throw new Error(rendered.sectionErrors.map((e) => `${e.sectionId}: ${e.error}`).join("; "));
      }
      results.push({ template: name, ok: true, durationMs: Date.now() - started });
    } catch (err) {
      results.push({
        template: name,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
        durationMs: Date.now() - started,
      });
    }
  }
  return results;
}

/** Full §3A.12 validation pass. Errors block publishing; warnings don't. */
export async function validateThemeForPublish(
  files: ThemeFiles,
  extraScope: Record<string, unknown> = {},
): Promise<PublishCheck> {
  const errors: string[] = [];
  const warnings: string[] = [];

  // 1. Lint (syntax, unknown tags/filters, schemas, a11y, file rules).
  const issues = lintTheme(files, { developerRole: true });
  const { errors: lintErrors, warnings: lintWarnings } = lintSummary(issues);
  if (lintErrors > 0) {
    errors.push(
      ...issues
        .filter((i) => i.severity === "error")
        .map((i) => `${i.file}${i.line ? `:${i.line}` : ""} — ${i.message}`),
    );
  }
  warnings.push(
    ...issues.filter((i) => i.severity === "warning").map((i) => `${i.file} — ${i.message}`),
  );

  // 2. Template references only existing section types.
  const types = sectionTypesInFiles(files);
  for (const [path, content] of Object.entries(files)) {
    if (!path.startsWith("templates/")) continue;
    const loaded = loadTemplate(content, types);
    if (!loaded.ok) errors.push(`${path}: ${loaded.errors.join("; ")}`);
  }

  // 3. No inline scripts / disallowed external domains in templates.
  // JSON-LD data blocks (<script type="application/ld+json">) are data,
  // not executable code, and are allowed.
  for (const [path, content] of Object.entries(files)) {
    if (!path.endsWith(".liquid")) continue;
    const stripped = content.replace(/<script[^>]*type\s*=\s*["']application\/(ld\+)?json["'][^>]*>[\s\S]*?<\/script>/gi, "");
    if (/<script(?![^>]*\bnounce\b)[^>]*>/i.test(stripped)) {
      errors.push(`${path}: inline <script> without a CSP nonce is not allowed`);
    }
    const srcs = [...content.matchAll(/https?:\/\/([a-z0-9.-]+)/gi)].map((m) => m[1].toLowerCase());
    const allowed = new Set(["rarehaul.store", "www.rarehaul.store", "deshpulsebd.com"]);
    for (const host of new Set(srcs)) {
      if (!allowed.has(host) && !host.endsWith(".rarehaul.store")) {
        warnings.push(`${path}: external domain ${host} — only allow-listed analytics/pixel/chat domains may load scripts`);
      }
    }
  }

  // 4. Image settings used in live sections need alt text.
  const settingsData = settingsFromFiles(files);
  const slides = settingsData.hero_slides as Array<Record<string, unknown>> | undefined;
  if (Array.isArray(slides)) {
    slides.forEach((s, i) => {
      if (s && typeof s === "object" && !s.image_alt && s.image_handle) {
        warnings.push(`Hero slide ${i + 1}: image has no alt text set`);
      }
    });
  }

  // 5. Test render every template within the §3A.2 limits.
  const testRenders = await testRenderTheme(files, extraScope);
  for (const r of testRenders) {
    if (!r.ok) errors.push(`Template "${r.template}" failed its test render: ${r.error}`);
  }

  return { ok: errors.length === 0, errors, warnings, testRenders };
}

/** Publish: validation pass, then flip LIVE (previous live → DRAFT). */
export async function publishTheme(id: string, actor: ThemeActor, extraScope: Record<string, unknown> = {}) {
  const t = await prisma.theme.findUnique({ where: { id } });
  if (!t) throw new Error("Theme not found");
  if (t.status === "LIVE") return { ok: true, alreadyLive: true as const };
  const files = filesOf(t);
  const check = await validateThemeForPublish(files, extraScope);
  if (!check.ok) return { ok: false as const, check };
  const previousLive = await prisma.theme.findFirst({ where: { status: "LIVE" } });
  await createVersion(id, files, "Published (live)", actor);
  await prisma.$transaction([
    ...(previousLive ? [prisma.theme.update({ where: { id: previousLive.id }, data: { status: "DRAFT" } })] : []),
    prisma.theme.update({ where: { id }, data: { status: "LIVE", updatedBy: actor.id } }),
  ]);
  await writeAudit(actor, "themes.publish", "Theme", id, {
    name: t.name,
    previousLive: previousLive?.name ?? null,
    testRenders: check.testRenders.length,
  });
  return { ok: true as const, check, previousLive: previousLive?.name ?? null };
}

// ---------------------------------------------------------------------------
// Preview tokens + render logging + auto-rollback (§3A.9 / §3A.11)
// ---------------------------------------------------------------------------

export async function createPreviewToken(themeId: string, actor: ThemeActor) {
  const token = randomBytes(24).toString("hex");
  const expiresAt = new Date(Date.now() + PREVIEW_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000);
  await prisma.themePreviewToken.create({
    data: { themeId, token, expiresAt, createdBy: actor.id },
  });
  return { token, expiresAt };
}

export async function resolvePreviewToken(token: string) {
  const row = await prisma.themePreviewToken.findUnique({
    where: { token },
    include: { theme: true },
  });
  if (!row || row.expiresAt.getTime() < Date.now()) return null;
  return { id: row.theme.id, name: row.theme.name, files: filesOf(row.theme), expiresAt: row.expiresAt };
}

export async function logRender(themeId: string | null, template: string, success: boolean, error: string | null, durationMs: number) {
  await prisma.themeRenderLog.create({
    data: { themeId, template, success, error, durationMs },
  });
}

/**
 * Auto-rollback check — call after a failed live render. Returns what
 * happened; the caller surfaces it (audit log + admin alert surface).
 */
export async function checkAutoRollback(liveThemeId: string, actor: ThemeActor) {
  if (!(await autoRollbackEnabled())) return { enabled: false, rolledBack: false };
  const since = new Date(Date.now() - AUTO_ROLLBACK_WINDOW_MINUTES * 60 * 1000);
  const [total, failed] = await Promise.all([
    prisma.themeRenderLog.count({ where: { themeId: liveThemeId, createdAt: { gte: since } } }),
    prisma.themeRenderLog.count({ where: { themeId: liveThemeId, success: false, createdAt: { gte: since } } }),
  ]);
  const rate = total > 0 ? failed / total : 0;
  const threshold = await autoRollbackThreshold();
  if (total < AUTO_ROLLBACK_MIN_RENDERS || rate <= threshold) {
    return { enabled: true, rolledBack: false, total, failed, rate, threshold };
  }
  // Revert to the newest version whose files DIFFER from the live files
  // (the version before the published snapshot — the published snapshot
  // and the draft save before it carry the same content).
  const current = await prisma.theme.findUnique({ where: { id: liveThemeId } });
  if (!current) return { enabled: true, rolledBack: false, total, failed, rate, threshold, reason: "Live theme not found" };
  const currentFiles = JSON.stringify(sortFileMap(filesOf(current)));
  const versions = await prisma.themeVersion.findMany({
    where: { themeId: liveThemeId },
    orderBy: { version: "desc" },
  });
  const previous = versions.find((v) => JSON.stringify(sortFileMap(v.files as ThemeFiles)) !== currentFiles);
  if (!previous) return { enabled: true, rolledBack: false, total, failed, rate, threshold, reason: "No previous version to roll back to" };
  const files = previous.files as ThemeFiles;
  const created = await createVersion(
    liveThemeId,
    files,
    `Auto-rollback: live error rate ${(rate * 100).toFixed(1)}% over ${total} renders in ${AUTO_ROLLBACK_WINDOW_MINUTES} min exceeded ${(threshold * 100).toFixed(1)}% — reverted to version ${previous.version}`,
    actor,
  );
  await prisma.theme.update({ where: { id: liveThemeId }, data: { files: files as never, updatedBy: actor.id } });
  await writeAudit(actor, "themes.auto_rollback", "Theme", liveThemeId, {
    rate,
    total,
    failed,
    revertedToVersion: previous.version,
    newVersion: created.version,
  });
  return { enabled: true, rolledBack: true, total, failed, rate, threshold, revertedToVersion: previous.version };
}

// ---------------------------------------------------------------------------
// Notification templates (§3A.13) — Liquid templates only; sending is not connected.
// ---------------------------------------------------------------------------

export const DEFAULT_NOTIFICATION_TEMPLATES: Array<{
  key: string;
  channel: string;
  subject: string | null;
  bodyLiquid: string;
}> = [
  {
    key: "order_confirmation",
    channel: "email",
    subject: "Your Rarehaul order {{ order.name }} is confirmed",
    bodyLiquid: "Hi {{ customer.first_name }},\n\nThank you for your order {{ order.name }} ({{ order.total_price | money }}). We will let you know when it ships.\n\n— Rarehaul",
  },
  {
    key: "order_shipped",
    channel: "email",
    subject: "Your Rarehaul order {{ order.name }} has shipped",
    bodyLiquid: "Hi {{ customer.first_name }},\n\nYour order {{ order.name }} is on its way. Track it here: {{ order.url }}\n\n— Rarehaul",
  },
  {
    key: "order_delivered",
    channel: "email",
    subject: "Your Rarehaul order {{ order.name }} was delivered",
    bodyLiquid: "Hi {{ customer.first_name }},\n\nYour order {{ order.name }} has been delivered. Enjoy!\n\n— Rarehaul",
  },
  {
    key: "password_reset",
    channel: "email",
    subject: "Reset your Rarehaul password",
    bodyLiquid: "Hi {{ customer.first_name }},\n\nUse the link we sent to reset your password. The link expires in 1 hour.\n\n— Rarehaul",
  },
  {
    key: "back_in_stock",
    channel: "email",
    subject: "{{ product.title }} is back in stock",
    bodyLiquid: "Hi,\n\n{{ product.title }} is back in stock: {{ product.url }}\n\n— Rarehaul",
  },
  {
    key: "order_shipped_sms",
    channel: "sms",
    subject: null,
    bodyLiquid: "Rarehaul: your order {{ order.name }} has shipped. Track: {{ order.url }}",
  },
];

export async function seedNotificationTemplates(actor: ThemeActor) {
  for (const t of DEFAULT_NOTIFICATION_TEMPLATES) {
    await prisma.notificationTemplate.upsert({
      where: { key: t.key },
      update: {},
      create: { ...t, updatedBy: actor.id },
    });
  }
}

export async function listNotificationTemplates() {
  return prisma.notificationTemplate.findMany({ orderBy: { key: "asc" } });
}

export async function saveNotificationTemplate(key: string, bodyLiquid: string, actor: ThemeActor, subject?: string | null) {
  // Validate the Liquid parses before saving.
  const engine = createThemeEngine({ "template.liquid": bodyLiquid });
  engine.parse(bodyLiquid);
  const existing = await prisma.notificationTemplate.findUnique({ where: { key } });
  if (!existing) throw new Error(`Unknown notification template "${key}"`);
  return prisma.notificationTemplate.update({
    where: { key },
    data: { bodyLiquid, subject: subject ?? existing.subject, updatedBy: actor.id },
  });
}

/** Render a notification template against a scope (test render only). */
export async function renderNotificationTemplate(key: string, scope: Record<string, unknown>) {
  const t = await prisma.notificationTemplate.findUnique({ where: { key } });
  if (!t) throw new Error(`Unknown notification template "${key}"`);
  const engine = createThemeEngine({ "template.liquid": t.bodyLiquid });
  const body = await engine.renderSource(t.bodyLiquid, fixtureScope("notification", scope));
  const subject = t.subject
    ? await engine.renderSource(t.subject, fixtureScope("notification", scope))
    : null;
  return { key, channel: t.channel, subject, body };
}
