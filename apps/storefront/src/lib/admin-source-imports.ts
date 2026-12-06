"use server";
/**
 * Admin server actions for Phase 7 source imports (spec §8). Every
 * action authenticates via Auth.js and enforces RBAC server-side
 * before touching the source-import service; the service validates,
 * runs the work and writes the audit entries. Errors are returned as
 * data (never thrown) so the forms can show inline errors.
 *
 * Permissions:
 * - `imports.review` — read jobs, items, reports, mappings, settings.
 * - `imports.run` — create jobs, edit drafts, publish, resolve
 *   duplicates, retry, resume, mappings CRUD.
 * - `settings.edit` — import pricing settings (markup, fees, rounding,
 *   exchange rates, crawler contact, default adapter). Catalogue
 *   Managers do not hold it; they run imports but do not set pricing.
 * - `settings.payments` — source API credentials (Owner-only, the same
 *   rule as payment gateway credentials in Phase 6). Credentials are
 *   encrypted server-side and never returned in full.
 *
 * The background worker is kicked with Next.js `after()` so the
 * request returns immediately and the job runs with progress on its
 * row — never awaited in a request. `resumeSourceImportJob` kicks the
 * runner itself.
 */
import { after } from "next/server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
  confirmTranslation,
  createSourceImportJob,
  deleteAttributeMapping,
  deleteSourceCredential,
  getSourceCredentialStatus,
  getSourceImportItem,
  getSourceImportJob,
  getSourceImportJobReport,
  getTranslationProvider,
  listAttributeMappings,
  listSourceImportItems,
  listSourceImportJobs,
  publishSourceImportItem,
  publishSourceImportItems,
  resolveDuplicate,
  resumeSourceImportJob,
  retryFailedSourceImportItems,
  runPendingSourceImportJobs,
  saveSourceCredential,
  updateSourceImportDraft,
  upsertAttributeMapping,
  type AttributeMappingView,
  type OnDuplicate,
  type SourceImportItemView,
  type SourceImportJobReport,
  type SourceImportJobView,
} from "@ecommerce/db/source-imports";
import { getImportSettings, updateImportSettings, type ImportSettings } from "@ecommerce/db/settings";
import { listSizeCharts } from "@ecommerce/db/sizecharts";
import { getProductForEdit } from "@ecommerce/db/catalogue";
import { CatalogueValidationError } from "@ecommerce/db/catalogue";
import { adapterIds } from "@ecommerce/importers";
import { actor, type ActionResult } from "./admin-actions";

export type { SourceImportItemView, SourceImportJobView, SourceImportJobReport };

function toResult(e: unknown): ActionResult {
  if (e instanceof CatalogueValidationError) {
    return { ok: false, errors: e.errors };
  }
  return { ok: false, errors: [e instanceof Error ? e.message : "Something went wrong. Please try again."] };
}

function revalidateSources(jobId?: string, itemId?: string) {
  revalidatePath("/admin/imports/sources");
  revalidatePath("/admin/imports");
  if (jobId) revalidatePath(`/admin/imports/sources/${jobId}`);
  if (itemId) revalidatePath(`/admin/imports/sources/items/${itemId}`);
  revalidatePath("/admin/audit");
}

const ON_DUPLICATE = ["prices", "everything", "skip"] as const;

const createJobSchema = z.object({
  adapterId: z.string().refine((v) => adapterIds().includes(v), "Unknown import adapter."),
  refs: z.array(z.string().trim().min(1, "Each reference must be non-empty.")).min(1, "Paste at least one product URL or ID.").max(100, "At most 100 references per batch. Split the list and import it in parts."),
  onDuplicate: z.enum(ON_DUPLICATE).default("skip"),
});

export interface SourceJobActionResult extends ActionResult {
  jobId?: string;
}

/** All source-import jobs, newest first, with optional status/adapter filters. */
export async function listSourceImportJobsAction(filter?: { status?: string; adapterId?: string }): Promise<
  { jobs: SourceImportJobView[] } | { error: string }
> {
  const gate = await actor("imports.review");
  if ("error" in gate) return { error: gate.error.errors?.join(" ") ?? "Not authorised." };
  const jobs = await listSourceImportJobs();
  return {
    jobs: jobs.filter(
      (j) =>
        (!filter?.status || j.status === filter.status) &&
        (!filter?.adapterId || j.adapterId === filter.adapterId),
    ),
  };
}

export async function getSourceImportJobAction(id: string): Promise<
  { job: SourceImportJobView; items: SourceImportItemView[]; report: SourceImportJobReport } | { error: string }
> {
  const gate = await actor("imports.review");
  if ("error" in gate) return { error: gate.error.errors?.join(" ") ?? "Not authorised." };
  const job = await getSourceImportJob(id);
  if (!job) return { error: "Source import job not found." };
  const [items, report] = await Promise.all([listSourceImportItems(id), getSourceImportJobReport(id)]);
  return { job, items, report };
}

export async function getSourceImportItemAction(id: string): Promise<
  | {
      item: SourceImportItemView;
      sizeCharts: Array<{ id: string; name: string }>;
      autoSyncPrices: boolean;
      translationConnected: boolean;
    }
  | { error: string }
> {
  const gate = await actor("imports.review");
  if ("error" in gate) return { error: gate.error.errors?.join(" ") ?? "Not authorised." };
  const item = await getSourceImportItem(id);
  if (!item) return { error: "Import item not found." };
  const charts = await listSizeCharts();
  let autoSyncPrices = false;
  if (item.product) {
    const product = await getProductForEdit(item.product.id);
    autoSyncPrices = product?.autoSyncPrices ?? false;
  }
  return {
    item,
    sizeCharts: charts.map((c) => ({ id: c.id, name: c.name })),
    autoSyncPrices,
    translationConnected: getTranslationProvider().id !== "none",
  };
}

/** Create a source-import job and kick the worker (via `after()`). */
export async function createSourceImportJobAction(input: unknown): Promise<SourceJobActionResult> {
  const gate = await actor("imports.run");
  if ("error" in gate) return gate.error;
  const parsed = createJobSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) };
  }
  try {
    const job = await createSourceImportJob(gate.actor, parsed.data);
    after(() => runPendingSourceImportJobs());
    revalidateSources(job.id);
    return { ok: true, jobId: job.id, message: "Import started — fetching the products." };
  } catch (e) {
    return toResult(e);
  }
}

/** Ask the worker to run pending source-import jobs now. */
export async function runSourceImportJobsAction(): Promise<ActionResult> {
  const gate = await actor("imports.run");
  if ("error" in gate) return gate.error;
  after(() => runPendingSourceImportJobs());
  return { ok: true, message: "Import worker started." };
}

/** Resume a paused job (the service kicks the runner itself). */
export async function resumeSourceImportJobAction(jobId: string): Promise<SourceJobActionResult> {
  const gate = await actor("imports.run");
  if ("error" in gate) return gate.error;
  try {
    const job = await resumeSourceImportJob(jobId, gate.actor);
    revalidateSources(job.id);
    return { ok: true, jobId: job.id, message: "Job resumed — processing continues." };
  } catch (e) {
    return toResult(e);
  }
}

/** Re-queue a job's failed items (retry limit 3, with delay). */
export async function retryFailedSourceImportItemsAction(jobId: string): Promise<ActionResult & { requeued?: number; atLimit?: number }> {
  const gate = await actor("imports.run");
  if ("error" in gate) return gate.error;
  try {
    const { requeued, atLimit } = await retryFailedSourceImportItems(jobId, gate.actor);
    if (requeued > 0) after(() => runPendingSourceImportJobs());
    revalidateSources(jobId);
    return {
      ok: true,
      requeued,
      atLimit,
      message:
        requeued > 0
          ? `${requeued} failed item${requeued === 1 ? "" : "s"} re-queued for retry.`
          : atLimit > 0
            ? "No items re-queued — every failed item has reached the retry limit of 3."
            : "No failed items to retry.",
    };
  } catch (e) {
    return toResult(e);
  }
}

const draftPatchSchema = z.object({
  title: z.string().trim().min(3).max(150).optional(),
  description: z.string().max(10000).optional(),
  prices: z.record(z.string(), z.number().int().min(0)).optional(),
  sizeChartId: z.string().nullable().optional(),
  variants: z
    .array(
      z.object({
        sku: z.string().min(1),
        pricePaisa: z.number().int().min(0).optional(),
        stock: z.number().int().min(0).max(1_000_000).optional(),
        optionValues: z.record(z.string(), z.string()).optional(),
      }),
    )
    .optional(),
  machineTranslated: z.boolean().optional(),
});

/** Save review-queue edits (title, description, prices, stock, size chart). */
export async function updateSourceImportDraftAction(
  itemId: string,
  patch: unknown,
): Promise<ActionResult & { item?: SourceImportItemView }> {
  const gate = await actor("imports.run");
  if ("error" in gate) return gate.error;
  const parsed = draftPatchSchema.safeParse(patch);
  if (!parsed.success) {
    return { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) };
  }
  try {
    const item = await updateSourceImportDraft(itemId, parsed.data, gate.actor);
    revalidateSources(item.jobId ?? undefined, itemId);
    return {
      ok: true,
      item,
      message:
        item.status === "imported" && !item.product
          ? "Draft saved."
          : item.status === "imported"
            ? "Draft saved — the draft product is ready to publish."
            : "Draft saved — enter a price for every variant to create the draft product.",
    };
  } catch (e) {
    return toResult(e);
  }
}

/** Publish one reviewed item. The rights tick is mandatory — the service refuses without it. */
export async function publishSourceImportItemAction(itemId: string, rightsConfirmed: boolean): Promise<ActionResult & { productId?: string }> {
  const gate = await actor("imports.run");
  if ("error" in gate) return gate.error;
  if (!rightsConfirmed) {
    return { ok: false, errors: ["Tick 'I have the rights to publish these images and text' before publishing."] };
  }
  try {
    const { productId } = await publishSourceImportItem(itemId, { rightsConfirmed: true }, gate.actor);
    revalidateSources(undefined, itemId);
    return { ok: true, productId, message: "Product published." };
  } catch (e) {
    return toResult(e);
  }
}

/** Publish several items independently — one failure stops no other. */
export async function publishSourceImportItemsAction(
  itemIds: string[],
  rightsConfirmed: boolean,
): Promise<ActionResult & { published?: number; failed?: Array<{ id: string; error: string }> }> {
  const gate = await actor("imports.run");
  if ("error" in gate) return gate.error;
  if (!rightsConfirmed) {
    return { ok: false, errors: ["Tick 'I have the rights to publish these images and text' before publishing."] };
  }
  if (itemIds.length === 0) return { ok: false, errors: ["Select at least one item to publish."] };
  if (itemIds.length > 100) return { ok: false, errors: ["Publish at most 100 items at a time."] };
  const results = await publishSourceImportItems(itemIds, { rightsConfirmed: true }, gate.actor);
  const published = results.filter((r) => r.ok).length;
  const failed = results.filter((r) => !r.ok).map((r) => ({ id: r.id, error: r.error ?? "Publish failed." }));
  revalidateSources();
  return {
    ok: failed.length === 0,
    published,
    failed,
    message: `Published ${published} of ${results.length} item${results.length === 1 ? "" : "s"}.`,
    errors: failed.length > 0 ? failed.map((f) => f.error) : undefined,
  };
}

const resolveSchema = z.object({ choice: z.enum(ON_DUPLICATE) });

/** Apply one of the three duplicate choices to a needs_review item. */
export async function resolveDuplicateAction(itemId: string, input: unknown): Promise<ActionResult & { item?: SourceImportItemView }> {
  const gate = await actor("imports.run");
  if ("error" in gate) return gate.error;
  const parsed = resolveSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) };
  }
  try {
    const item = await resolveDuplicate(itemId, parsed.data.choice, gate.actor);
    revalidateSources(item.jobId ?? undefined, itemId);
    return {
      ok: true,
      item,
      message:
        parsed.data.choice === "skip"
          ? "Duplicate skipped."
          : parsed.data.choice === "prices"
            ? "Prices and stock updated on the live product."
            : "All mapped fields updated on the live product.",
    };
  } catch (e) {
    return toResult(e);
  }
}

/** Human confirmation that a machine translation was reviewed. */
export async function confirmTranslationAction(itemId: string): Promise<ActionResult> {
  const gate = await actor("imports.run");
  if ("error" in gate) return gate.error;
  try {
    await confirmTranslation(itemId, gate.actor);
    revalidateSources(undefined, itemId);
    return { ok: true, message: "Translation confirmed as reviewed." };
  } catch (e) {
    return toResult(e);
  }
}

/* ------------------------------------------------------------------ */
/* Attribute mappings                                                  */
/* ------------------------------------------------------------------ */

export async function listAttributeMappingsAction(adapterId?: string): Promise<
  { mappings: AttributeMappingView[] } | { error: string }
> {
  const gate = await actor("imports.review");
  if ("error" in gate) return { error: gate.error.errors?.join(" ") ?? "Not authorised." };
  return { mappings: await listAttributeMappings(adapterId || undefined) };
}

const mappingSchema = z.object({
  adapterId: z.string().min(1).max(64),
  sourceAttribute: z.string().trim().min(1, "Source attribute is required.").max(100),
  sourceValue: z.string().trim().min(1, "Source value is required.").max(200),
  storeValue: z.string().trim().min(1, "Store value is required.").max(200),
});

export async function upsertAttributeMappingAction(input: unknown): Promise<ActionResult> {
  const gate = await actor("imports.run");
  if ("error" in gate) return gate.error;
  const parsed = mappingSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) };
  }
  try {
    await upsertAttributeMapping(parsed.data, gate.actor);
    revalidatePath("/admin/imports/sources/mappings");
    return { ok: true, message: "Mapping saved." };
  } catch (e) {
    return toResult(e);
  }
}

export async function deleteAttributeMappingAction(id: string): Promise<ActionResult> {
  const gate = await actor("imports.run");
  if ("error" in gate) return gate.error;
  try {
    await deleteAttributeMapping(id, gate.actor);
    revalidatePath("/admin/imports/sources/mappings");
    return { ok: true, message: "Mapping deleted." };
  } catch (e) {
    return toResult(e);
  }
}

/* ------------------------------------------------------------------ */
/* Credentials (Owner-only, like payment gateway credentials)          */
/* ------------------------------------------------------------------ */

const CREDENTIAL_ADAPTERS = ["amazon-spapi", "1688-open"] as const;

export async function getSourceCredentialStatusesAction(): Promise<
  { statuses: Array<{ adapterId: string; configured: boolean; masked?: string }> } | { error: string }
> {
  const gate = await actor("settings.view");
  if ("error" in gate) return { error: gate.error.errors?.join(" ") ?? "Not authorised." };
  const statuses = await Promise.all(
    CREDENTIAL_ADAPTERS.map(async (adapterId) => ({ adapterId, ...(await getSourceCredentialStatus(adapterId)) })),
  );
  return { statuses };
}

const credentialSchema = z.object({
  adapterId: z.enum(CREDENTIAL_ADAPTERS),
  /** The credential JSON as pasted by the admin (validated + encrypted server-side). */
  plainJson: z.string().trim().min(2, "Paste the credentials as JSON.").max(10000),
});

export async function saveSourceCredentialAction(input: unknown): Promise<ActionResult & { masked?: string }> {
  const gate = await actor("settings.payments");
  if ("error" in gate) return gate.error;
  const parsed = credentialSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) };
  }
  try {
    const status = await saveSourceCredential(parsed.data.adapterId, parsed.data.plainJson, gate.actor);
    revalidatePath("/admin/imports/sources/settings");
    return { ok: true, masked: status.masked, message: "Credentials saved (encrypted)." };
  } catch (e) {
    return toResult(e);
  }
}

export async function deleteSourceCredentialAction(adapterId: string): Promise<ActionResult> {
  const gate = await actor("settings.payments");
  if ("error" in gate) return gate.error;
  if (!(CREDENTIAL_ADAPTERS as readonly string[]).includes(adapterId)) {
    return { ok: false, errors: [`Unknown credential adapter: "${adapterId}"`] };
  }
  try {
    await deleteSourceCredential(adapterId, gate.actor);
    revalidatePath("/admin/imports/sources/settings");
    return { ok: true, message: "Credentials deleted." };
  } catch (e) {
    return toResult(e);
  }
}

/* ------------------------------------------------------------------ */
/* Import pricing settings                                             */
/* ------------------------------------------------------------------ */

export async function getImportSettingsAction(): Promise<{ settings: ImportSettings } | { error: string }> {
  const gate = await actor("settings.view");
  if ("error" in gate) return { error: gate.error.errors?.join(" ") ?? "Not authorised." };
  return { settings: await getImportSettings() };
}

const importSettingsSchema = z.object({
  markupPct: z.number().min(0).max(1000).optional(),
  fixedFeePaisa: z.number().int().min(0).optional(),
  rounding: z.enum(["nearest10-end9", "nearest10-end0", "none"]).optional(),
  exchangeRates: z.record(z.string(), z.object({ rate: z.number().positive(), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Rate date must be YYYY-MM-DD.") })).optional(),
  crawlerContact: z.string().email("Crawler contact must be a valid email address.").or(z.literal("")).optional(),
  defaultAdapter: z.string().refine((v) => adapterIds().includes(v), "Unknown import adapter.").optional(),
});

export async function saveImportSettingsAction(input: unknown): Promise<ActionResult & { settings?: ImportSettings }> {
  const gate = await actor("settings.edit");
  if ("error" in gate) return gate.error;
  const parsed = importSettingsSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) };
  }
  try {
    const settings = await updateImportSettings(parsed.data, gate.actor);
    revalidatePath("/admin/imports/sources/settings");
    return { ok: true, settings, message: "Import settings saved." };
  } catch (e) {
    return toResult(e);
  }
}
