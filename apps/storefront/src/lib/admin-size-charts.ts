"use server";
/**
 * Admin server actions for size charts (Phase 4, spec §7.3). Every action
 * authenticates via Auth.js and enforces the `size_charts.manage` RBAC
 * permission server-side before touching the size-chart service; the
 * service validates, runs in a transaction and writes the audit entries.
 * Errors are returned as data (never thrown) so the editor can show inline
 * errors and keep the user's edits — including optimistic-lock conflicts.
 */
import { revalidatePath } from "next/cache";
import { hasPermission, type Role } from "@ecommerce/core/rbac";
import {
  assignSizeChart,
  assignSizeChartByRule,
  commitSizeChartImport,
  createSizeChart,
  deleteSizeChart,
  duplicateSizeChart,
  getSizeChartById,
  previewSizeChartCsv,
  previewSizeChartPaste,
  previewSizeChartXlsx,
  restoreSizeChartVersion,
  unassignSizeChart,
  updateSizeChart,
  type SizeChartImportPreview,
} from "@ecommerce/db/sizecharts";
import { CatalogueValidationError, VersionConflictError } from "@ecommerce/db/catalogue";
import { prisma } from "@ecommerce/db";
import { actor } from "./admin-actions";
import { auth } from "./auth";
import type { SizeChartInput } from "@ecommerce/core/sizecharts";

export interface ChartActionResult {
  ok: boolean;
  errors?: string[];
  /** Optimistic-lock conflict: the chart changed since the editor loaded. */
  conflict?: boolean;
  message?: string;
  chartId?: string;
  warnings?: string[];
  preview?: SizeChartImportPreview;
}

function toChartResult(e: unknown): ChartActionResult {
  if (e instanceof VersionConflictError) {
    return { ok: false, conflict: true, message: "This size chart changed. Reload to see changes.", errors: [e.message] };
  }
  if (e instanceof CatalogueValidationError) {
    return { ok: false, errors: e.errors };
  }
  return { ok: false, errors: [e instanceof Error ? e.message : "Something went wrong. Please try again."] };
}

function revalidateCharts() {
  revalidatePath("/admin/size-charts");
  revalidatePath("/admin/audit");
  revalidatePath("/");
}

/** Data for the chart editor: the chart (or null for a new one), products
 *  with their size axes (for assignment), categories and collections. */
export async function getSizeChartEditorData(chartId?: string) {
  const session = await auth();
  const role = (session?.user as unknown as { role?: string } | undefined)?.role;
  if (!session?.user || !role || !hasPermission(role as Role, "size_charts.manage")) {
    return { error: "You do not have permission to manage size charts." };
  }
  const [chart, products, categories, collections] = await Promise.all([
    chartId ? getSizeChartById(chartId) : Promise.resolve(null),
    prisma.product.findMany({
      where: { isDeleted: false },
      select: { id: true, title: true, handle: true, sizeChartId: true, variants: { select: { optionValues: true } } },
      orderBy: { title: "asc" },
    }),
    prisma.category.findMany({ select: { id: true, name: true, parentId: true }, orderBy: { name: "asc" } }),
    prisma.collection.findMany({ select: { id: true, title: true, handle: true }, orderBy: { title: "asc" } }),
  ]);
  // Size values come from the variants' options JSON ({ Size: "M", ... }).
  const productsWithSizes = products.map((p) => {
    const sizes = new Set<string>();
    let hasSizeAxis = false;
    for (const v of p.variants) {
      const opts = (v.optionValues ?? {}) as Record<string, string>;
      if (opts.Size) { hasSizeAxis = true; sizes.add(opts.Size); }
    }
    return { id: p.id, title: p.title, handle: p.handle, sizeChartId: p.sizeChartId, hasSizeAxis, sizes: [...sizes].sort() };
  });
  return { chart, products: productsWithSizes, categories, collections };
}

/** Create a new chart, or update an existing one (with optimistic locking). */
export async function saveSizeChartAction(input: SizeChartInput & { id?: string; expectedVersion?: number }): Promise<ChartActionResult> {
  const gate = await actor("size_charts.manage");
  if ("error" in gate) return gate.error;
  const { id, expectedVersion, ...chartInput } = input;
  try {
    const chart = id
      ? (await updateSizeChart(id, chartInput, gate.actor, expectedVersion ?? 0)).chart
      : await createSizeChart(chartInput, gate.actor);
    revalidateCharts();
    return { ok: true, chartId: chart.id, message: id ? "Size chart saved." : "Size chart created." };
  } catch (e) {
    return toChartResult(e);
  }
}

export async function duplicateSizeChartAction(id: string): Promise<ChartActionResult> {
  const gate = await actor("size_charts.manage");
  if ("error" in gate) return gate.error;
  try {
    const chart = await duplicateSizeChart(id, gate.actor);
    revalidateCharts();
    return { ok: true, chartId: chart.id, message: `Duplicated as “${chart.name}”.` };
  } catch (e) {
    return toChartResult(e);
  }
}

export async function deleteSizeChartAction(id: string): Promise<ChartActionResult> {
  const gate = await actor("size_charts.manage");
  if ("error" in gate) return gate.error;
  try {
    await deleteSizeChart(id, gate.actor);
    revalidateCharts();
    return { ok: true, message: "Size chart deleted." };
  } catch (e) {
    return toChartResult(e);
  }
}

export async function restoreSizeChartVersionAction(chartId: string, version: number): Promise<ChartActionResult> {
  const gate = await actor("size_charts.manage");
  if ("error" in gate) return gate.error;
  try {
    const chart = await restoreSizeChartVersion(chartId, version, gate.actor);
    revalidateCharts();
    return { ok: true, chartId: chart.id, message: `Version ${version} restored as version ${chart.version}.` };
  } catch (e) {
    return toChartResult(e);
  }
}

export async function assignSizeChartAction(
  chartId: string,
  productIds: string[],
  confirmNoSizeAxis = false,
): Promise<ChartActionResult> {
  const gate = await actor("size_charts.manage");
  if ("error" in gate) return gate.error;
  try {
    const { assigned, warnings } = await assignSizeChart(chartId, productIds, gate.actor, { confirmNoSizeAxis });
    revalidateCharts();
    return { ok: true, message: `Assigned to ${assigned} product${assigned === 1 ? "" : "s"}.`, warnings };
  } catch (e) {
    return toChartResult(e);
  }
}

export async function assignSizeChartByRuleAction(
  chartId: string,
  rule: { categoryId?: string; collectionId?: string },
  confirmNoSizeAxis = false,
): Promise<ChartActionResult> {
  const gate = await actor("size_charts.manage");
  if ("error" in gate) return gate.error;
  try {
    const { assigned, warnings } = await assignSizeChartByRule(chartId, rule, gate.actor, { confirmNoSizeAxis });
    revalidateCharts();
    return { ok: true, message: `Assigned to ${assigned} product${assigned === 1 ? "" : "s"}.`, warnings };
  } catch (e) {
    return toChartResult(e);
  }
}

export async function unassignSizeChartAction(productIds: string[]): Promise<ChartActionResult> {
  const gate = await actor("size_charts.manage");
  if ("error" in gate) return gate.error;
  try {
    const { unassigned } = await unassignSizeChart(productIds, gate.actor);
    revalidateCharts();
    return { ok: true, message: `Removed the size chart from ${unassigned} product${unassigned === 1 ? "" : "s"}.` };
  } catch (e) {
    return toChartResult(e);
  }
}

/** Import preview (CSV / pasted grid / XLSX as base64) — errors listed
 *  before anything is committed (spec §7.3, same pattern as §6.2). */
export async function previewSizeChartImportAction(input: {
  kind: "csv" | "paste" | "xlsx";
  name: string;
  unit: "cm" | "in";
  text?: string;
  base64?: string;
}): Promise<ChartActionResult> {
  const gate = await actor("size_charts.manage");
  if ("error" in gate) return gate.error;
  try {
    let preview: SizeChartImportPreview;
    if (input.kind === "csv") preview = previewSizeChartCsv(input.text ?? "", input.name, input.unit);
    else if (input.kind === "paste") preview = previewSizeChartPaste(input.text ?? "", input.name, input.unit);
    else preview = previewSizeChartXlsx(Buffer.from(input.base64 ?? "", "base64"), input.name, input.unit);
    return { ok: true, preview };
  } catch (e) {
    return toChartResult(e);
  }
}

export async function commitSizeChartImportAction(preview: SizeChartImportPreview): Promise<ChartActionResult> {
  const gate = await actor("size_charts.manage");
  if ("error" in gate) return gate.error;
  try {
    const chart = await commitSizeChartImport(preview, gate.actor);
    revalidateCharts();
    return { ok: true, chartId: chart.id, message: `Imported “${chart.name}”.` };
  } catch (e) {
    return toChartResult(e);
  }
}
