/**
 * Item code (SKU) generator — service layer (Phase 5 addition).
 * Format `{STORE}-{TYPE}-{NNNN}`, e.g. `RH-TSH-0001`.
 *
 * - Settings live in `store_settings` key "sku_codes":
 *   `{ storeShort, typeCodes: [{name, code}] }`. Defaults: store short
 *   "RH", T-Shirt → TSH, Panjabi → PNJ, Kurta → KRT, Frock → FRK.
 * - Numbering is sequential per type prefix with a `sku_counters` row
 *   per prefix. The number is reserved with a single atomic UPDATE
 *   (`nextNumber: {increment: 1}`); a missing row is created by a
 *   retry loop, so two simultaneous generations never return the same
 *   code. If a generated code somehow collides with an existing SKU
 *   (e.g. someone typed it in by hand), the next number is tried
 *   instead — creation never fails on a collision.
 * - Codes are per variant. Numbers are consumed at generation time
 *   (form button, batch parse), so an abandoned form or job leaves a
 *   gap in the sequence — gaps are expected and harmless.
 * - "Type" is the product's `productType` in the single-product form,
 *   and the leaf category name in batch import (no type column there);
 *   with neither, the fallback type is "General" (code GNR).
 */
import { PrismaClient } from "@prisma/client";
import {
  DEFAULT_STORE_SHORT,
  DEFAULT_TYPE_CODES,
  FALLBACK_TYPE_NAME,
  formatSkuCode,
  skuCounterPrefix,
  suggestTypeCode,
  validateShortCode,
  validateTypeCode,
} from "@ecommerce/core/skucodes";
import { validateSku } from "@ecommerce/core/sku";
import { CatalogueValidationError, type Actor } from "./catalogue";

export type { Actor };

const prisma = new PrismaClient();

export const SKU_CODES_SETTING_KEY = "sku_codes";

export interface TypeCodeEntry {
  name: string;
  code: string;
}

export interface SkuCodeSettings {
  storeShort: string;
  typeCodes: TypeCodeEntry[];
}

export interface GeneratedSku {
  sku: string;
  typeName: string;
  typeCode: string;
  number: number;
}

function defaults(): SkuCodeSettings {
  return { storeShort: DEFAULT_STORE_SHORT, typeCodes: DEFAULT_TYPE_CODES.map((t) => ({ ...t })) };
}

function normaliseSettings(raw: unknown): SkuCodeSettings {
  const d = defaults();
  if (!raw || typeof raw !== "object") return d;
  const obj = raw as { storeShort?: unknown; typeCodes?: unknown };
  const storeShort = typeof obj.storeShort === "string" && validateShortCode(obj.storeShort) === null
    ? obj.storeShort.trim().toUpperCase()
    : d.storeShort;
  const typeCodes: TypeCodeEntry[] = Array.isArray(obj.typeCodes)
    ? (obj.typeCodes as Array<{ name?: unknown; code?: unknown }>)
        .filter((t) => typeof t?.name === "string" && typeof t?.code === "string")
        .map((t) => ({ name: (t.name as string).trim(), code: (t.code as string).trim().toUpperCase() }))
        .filter((t) => t.name.length > 0 && validateShortCode(t.code) === null)
    : d.typeCodes;
  return { storeShort, typeCodes: typeCodes.length > 0 ? typeCodes : d.typeCodes };
}

export async function getSkuCodeSettings(): Promise<SkuCodeSettings> {
  const row = await prisma.storeSetting.findUnique({ where: { key: SKU_CODES_SETTING_KEY } });
  if (!row) return defaults();
  return normaliseSettings(row.value);
}

export async function updateSkuCodeSettings(input: SkuCodeSettings, actor: Actor): Promise<SkuCodeSettings> {
  const errors: string[] = [];
  const storeErr = validateShortCode(input.storeShort ?? "");
  if (storeErr) errors.push(`Store short: ${storeErr}`);
  const names = new Set<string>();
  const codes = new Set<string>();
  for (const t of input.typeCodes ?? []) {
    const name = (t.name ?? "").trim();
    if (name.length === 0) errors.push("Every type needs a name.");
    else if (name.length > 100) errors.push(`Type name "${name}" must be at most 100 characters.`);
    else if (names.has(name.toLowerCase())) errors.push(`Type "${name}" is listed twice.`);
    else names.add(name.toLowerCase());
    const codeErr = validateTypeCode(t.code ?? "", [...codes]);
    if (codeErr) errors.push(`Type "${name || "?"}": ${codeErr}`);
    else codes.add((t.code as string).trim().toUpperCase());
  }
  if (errors.length > 0) throw new CatalogueValidationError(errors);
  const settings: SkuCodeSettings = {
    storeShort: input.storeShort.trim().toUpperCase(),
    typeCodes: input.typeCodes.map((t) => ({ name: t.name.trim(), code: t.code.trim().toUpperCase() })),
  };
  const before = await getSkuCodeSettings();
  await prisma.storeSetting.upsert({
    where: { key: SKU_CODES_SETTING_KEY },
    create: { key: SKU_CODES_SETTING_KEY, value: settings as unknown as object, updatedBy: actor.id },
    update: { value: settings as unknown as object, updatedBy: actor.id },
  });
  await prisma.auditLog.create({
    data: { userId: actor.id, action: "settings.update", entity: "SkuCodeSettings", entityId: SKU_CODES_SETTING_KEY, before: before as unknown as object, after: settings as unknown as object },
  });
  return settings;
}

/** Look a type name up in the mapping (case-insensitive), or null. */
function findCode(settings: SkuCodeSettings, typeName: string): string | null {
  const key = (typeName ?? "").trim().toLowerCase();
  return settings.typeCodes.find((t) => t.name.toLowerCase() === key)?.code ?? null;
}

/**
 * Resolve a type name to its code, auto-registering a suggested code
 * when the type is new. The suggestion is persisted so the same type
 * always gets the same code afterwards.
 */
export async function resolveTypeCode(typeName: string): Promise<{ typeName: string; code: string; suggested: boolean }> {
  const name = (typeName ?? "").trim() || FALLBACK_TYPE_NAME;
  const settings = await getSkuCodeSettings();
  const existing = findCode(settings, name);
  if (existing) return { typeName: name, code: existing, suggested: false };
  const taken = settings.typeCodes.map((t) => t.code);
  const code = suggestTypeCode(name, taken);
  const next: SkuCodeSettings = { ...settings, typeCodes: [...settings.typeCodes, { name, code }] };
  await prisma.storeSetting.upsert({
    where: { key: SKU_CODES_SETTING_KEY },
    create: { key: SKU_CODES_SETTING_KEY, value: next as unknown as object },
    update: { value: next as unknown as object },
  });
  return { typeName: name, code, suggested: true };
}

/** Peek at the next number for a prefix without consuming it. */
export async function peekNextSkuNumber(storeShort: string, typeCode: string): Promise<number> {
  const row = await prisma.skuCounter.findUnique({ where: { prefix: skuCounterPrefix(storeShort, typeCode) } });
  return row?.nextNumber ?? 1;
}

/** All counters (prefix → next number), for the settings editor. */
export async function listSkuCounters(): Promise<Array<{ prefix: string; nextNumber: number }>> {
  const rows = await prisma.skuCounter.findMany({ orderBy: { prefix: "asc" } });
  return rows.map((r) => ({ prefix: r.prefix, nextNumber: r.nextNumber }));
}

function isNotFound(e: unknown): boolean {
  return e instanceof Error && "code" in e && (e as { code?: string }).code === "P2025";
}

function isUniqueViolation(e: unknown): boolean {
  return e instanceof Error && "code" in e && (e as { code?: string }).code === "P2002";
}

/**
 * Atomically reserve the next number for a prefix. The UPDATE returns
 * the value AFTER the increment, so the reserved number is one less.
 * A missing row is created (reserving 1); a lost creation race retries
 * the update. Retried a few times, then throws rather than looping
 * forever.
 */
async function reserveNumber(prefix: string): Promise<number> {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const row = await prisma.skuCounter.update({
        where: { prefix },
        data: { nextNumber: { increment: 1 } },
        select: { nextNumber: true },
      });
      return row.nextNumber - 1;
    } catch (e) {
      if (!isNotFound(e)) throw e;
    }
    try {
      await prisma.skuCounter.create({ data: { prefix, nextNumber: 2 } });
      return 1;
    } catch (e) {
      if (!isUniqueViolation(e)) throw e;
      // Another caller created the row between our update and create.
    }
  }
  throw new Error(`Could not reserve an item code number for "${prefix}". Please try again.`);
}

/**
 * Generate the next code for a type. Skips numbers whose code already
 * exists as a SKU (hand-typed or generated earlier under a different
 * store/type setting) — creation never fails on a collision.
 * `taken` lets a batch caller pass SKUs already allocated in the same
 * file so they are skipped too.
 */
export async function generateSku(typeName: string, opts: { taken?: Set<string> } = {}): Promise<GeneratedSku> {
  const resolved = await resolveTypeCode(typeName);
  const settings = await getSkuCodeSettings();
  const prefix = skuCounterPrefix(settings.storeShort, resolved.code);
  const takenLower = new Set([...(opts.taken ?? [])].map((s) => s.toLowerCase()));
  for (let attempt = 0; attempt < 100; attempt++) {
    const n = await reserveNumber(prefix);
    const sku = formatSkuCode(settings.storeShort, resolved.code, n);
    if (validateSku(sku) !== null) continue; // cannot happen with this format; stay safe
    if (takenLower.has(sku.toLowerCase())) continue;
    const existing = await prisma.variant.findUnique({ where: { sku }, select: { id: true } });
    if (existing) continue;
    return { sku, typeName: resolved.typeName, typeCode: resolved.code, number: n };
  }
  throw new Error(`Could not generate a free item code for "${resolved.typeName}" after 100 tries.`);
}

/** Allocate codes for several blank-SKU variants, in order. */
export async function generateSkus(
  items: Array<{ typeName: string }>,
  taken: Set<string> = new Set(),
): Promise<GeneratedSku[]> {
  const out: GeneratedSku[] = [];
  for (const item of items) {
    const g = await generateSku(item.typeName, { taken });
    taken.add(g.sku);
    out.push(g);
  }
  return out;
}
