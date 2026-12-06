/**
 * Legal pages + 301 redirects (Phase 8, spec §13 Domains / Legal pages).
 * Legal pages are rich text with version history: every save snapshots
 * the previous content, bumps the version, and a restore writes the old
 * content back as a NEW version (history is never rewritten).
 * Body HTML is sanitised with the shared allow-list (core/sanitize).
 */
import { z } from "zod";
import { sanitizeRichText } from "@ecommerce/core/sanitize";
import { prisma } from "../prisma/client";
import type { Prisma } from "@prisma/client";
import type { Actor } from "./catalogue";

export const LEGAL_PAGE_KEYS = ["privacy", "terms", "refund", "shipping"] as const;
export type LegalPageKey = (typeof LEGAL_PAGE_KEYS)[number];

export const LEGAL_PAGE_TITLES: Record<LegalPageKey, string> = {
  privacy: "Privacy Policy",
  terms: "Terms of Service",
  refund: "Refund Policy",
  shipping: "Shipping Policy",
};

export interface LegalPageView {
  key: LegalPageKey;
  title: string;
  bodyHtml: string;
  version: number;
  updatedAt: Date | null;
}

export interface LegalPageVersionView {
  version: number;
  title: string;
  bodyHtml: string;
  createdBy: string | null;
  createdAt: Date;
}

function isLegalKey(key: string): key is LegalPageKey {
  return (LEGAL_PAGE_KEYS as readonly string[]).includes(key);
}

export async function getLegalPage(key: string): Promise<LegalPageView> {
  if (!isLegalKey(key)) throw new Error(`Unknown legal page: "${key}"`);
  const row = await prisma.legalPage.findUnique({ where: { key } });
  if (!row) {
    return { key, title: LEGAL_PAGE_TITLES[key], bodyHtml: "", version: 0, updatedAt: null };
  }
  return { key: row.key as LegalPageKey, title: row.title, bodyHtml: row.bodyHtml, version: row.version, updatedAt: row.updatedAt };
}

export async function listLegalPages(): Promise<LegalPageView[]> {
  const rows = await Promise.all(LEGAL_PAGE_KEYS.map((k) => getLegalPage(k)));
  return rows;
}

const legalPageInputSchema = z.object({
  title: z.string().trim().min(1, "Title is required").max(200),
  bodyHtml: z.string().max(100_000),
});

/** Save a legal page: snapshot the old version, then bump the version. */
export async function saveLegalPage(key: string, input: unknown, actor?: Actor): Promise<LegalPageView> {
  if (!isLegalKey(key)) throw new Error(`Unknown legal page: "${key}"`);
  const parsed = legalPageInputSchema.parse(input);
  const bodyHtml = sanitizeRichText(parsed.bodyHtml, 100_000);
  const existing = await prisma.legalPage.findUnique({ where: { key } });
  const nextVersion = (existing?.version ?? 0) + 1;
  const saved = await prisma.$transaction(async (tx) => {
    if (existing) {
      await tx.legalPageVersion.create({
        data: {
          pageKey: key,
          version: existing.version,
          title: existing.title,
          bodyHtml: existing.bodyHtml,
          createdBy: existing.updatedBy,
        },
      });
    }
    return tx.legalPage.upsert({
      where: { key },
      update: { title: parsed.title, bodyHtml, version: nextVersion, updatedBy: actor?.id ?? null },
      create: { key, title: parsed.title, bodyHtml, version: nextVersion, updatedBy: actor?.id ?? null },
    });
  });
  if (actor) {
    const user = await prisma.user.findUnique({ where: { id: actor.id }, select: { id: true } });
    if (user) {
      await prisma.auditLog.create({
        data: {
          userId: actor.id,
          action: "settings.update",
          entity: "LegalPage",
          entityId: key,
          before: (existing ? { version: existing.version, title: existing.title } : null) as unknown as Prisma.InputJsonValue,
          after: { version: nextVersion, title: parsed.title } as Prisma.InputJsonValue,
        },
      });
    }
  }
  return { key, title: saved.title, bodyHtml: saved.bodyHtml, version: saved.version, updatedAt: saved.updatedAt };
}

export async function listLegalPageVersions(key: string): Promise<LegalPageVersionView[]> {
  if (!isLegalKey(key)) throw new Error(`Unknown legal page: "${key}"`);
  const rows = await prisma.legalPageVersion.findMany({
    where: { pageKey: key },
    orderBy: { version: "desc" },
  });
  return rows.map((r) => ({
    version: r.version,
    title: r.title,
    bodyHtml: r.bodyHtml,
    createdBy: r.createdBy,
    createdAt: r.createdAt,
  }));
}

/** Restore an old version's content as a new version (history preserved). */
export async function restoreLegalPageVersion(key: string, version: number, actor?: Actor): Promise<LegalPageView> {
  if (!isLegalKey(key)) throw new Error(`Unknown legal page: "${key}"`);
  const snapshot = await prisma.legalPageVersion.findUnique({
    where: { pageKey_version: { pageKey: key, version } },
  });
  if (!snapshot) throw new Error(`No version ${version} of the ${LEGAL_PAGE_TITLES[key]} page`);
  return saveLegalPage(key, { title: snapshot.title, bodyHtml: snapshot.bodyHtml }, actor);
}

/* ------------------------------------------------------------------ */
/* 301 redirects (§13 Domains)                                         */
/* ------------------------------------------------------------------ */

export interface RedirectView {
  id: string;
  fromPath: string;
  toPath: string;
  isActive: boolean;
  createdAt: Date;
}

const redirectInputSchema = z.object({
  fromPath: z
    .string()
    .trim()
    .min(1, "Source path is required")
    .max(500)
    .refine((v) => v.startsWith("/"), "Source path must start with /"),
  toPath: z
    .string()
    .trim()
    .min(1, "Destination path is required")
    .max(500)
    .refine((v) => v.startsWith("/") || /^https?:\/\//.test(v), "Destination must be a path starting with / or a full URL"),
});

export async function listRedirects(): Promise<RedirectView[]> {
  const rows = await prisma.redirect.findMany({ orderBy: { fromPath: "asc" } });
  return rows.map((r) => ({ id: r.id, fromPath: r.fromPath, toPath: r.toPath, isActive: r.isActive, createdAt: r.createdAt }));
}

/** Lookup for the middleware: exact path match, active only. */
export async function lookupRedirect(path: string): Promise<string | null> {
  const row = await prisma.redirect.findFirst({ where: { fromPath: path, isActive: true }, select: { toPath: true } });
  return row?.toPath ?? null;
}

export async function createRedirect(input: unknown, actor?: Actor): Promise<RedirectView> {
  const parsed = redirectInputSchema.parse(input);
  if (parsed.fromPath === parsed.toPath) throw new Error("A redirect cannot point to itself");
  const clash = await prisma.redirect.findUnique({ where: { fromPath: parsed.fromPath } });
  if (clash) throw new Error(`A redirect from "${parsed.fromPath}" already exists`);
  const row = await prisma.redirect.create({ data: parsed });
  await writeRedirectAudit(actor, "redirect.create", row.id, null, parsed);
  return { id: row.id, fromPath: row.fromPath, toPath: row.toPath, isActive: row.isActive, createdAt: row.createdAt };
}

export async function deleteRedirect(id: string, actor?: Actor): Promise<void> {
  const existing = await prisma.redirect.findUnique({ where: { id } });
  if (!existing) throw new Error(`Redirect not found: ${id}`);
  await prisma.redirect.delete({ where: { id } });
  await writeRedirectAudit(actor, "redirect.delete", id, { fromPath: existing.fromPath, toPath: existing.toPath }, null);
}

export async function setRedirectActive(id: string, isActive: boolean, actor?: Actor): Promise<RedirectView> {
  const existing = await prisma.redirect.findUnique({ where: { id } });
  if (!existing) throw new Error(`Redirect not found: ${id}`);
  const row = await prisma.redirect.update({ where: { id }, data: { isActive } });
  await writeRedirectAudit(actor, "redirect.update", id, { isActive: existing.isActive }, { isActive });
  return { id: row.id, fromPath: row.fromPath, toPath: row.toPath, isActive: row.isActive, createdAt: row.createdAt };
}

async function writeRedirectAudit(actor: Actor | undefined, action: string, id: string, before: unknown, after: unknown) {
  if (!actor) return;
  const user = await prisma.user.findUnique({ where: { id: actor.id }, select: { id: true } });
  if (!user) return;
  await prisma.auditLog.create({
    data: {
      userId: actor.id,
      action,
      entity: "Redirect",
      entityId: id,
      before: (before ?? null) as unknown as Prisma.InputJsonValue,
      after: (after ?? null) as unknown as Prisma.InputJsonValue,
    },
  });
}
