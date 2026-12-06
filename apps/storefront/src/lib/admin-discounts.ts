"use server";
/**
 * Admin discount actions (Phase 8, spec §11/§4.2). Every action
 * authenticates via Auth.js and enforces `discounts.manage` server-side
 * before touching the discount service; the service writes the audit
 * entries. Errors are returned as data (never thrown) so the form can
 * show inline errors and keep the user's edits.
 *
 * Form values arrive as the admin typed them (BDT amounts, percentages,
 * Asia/Dhaka datetime-local strings) and are converted here: money to
 * integer paisa (never floats), datetimes from Asia/Dhaka to UTC.
 */
import { revalidatePath } from "next/cache";
import { toPaisa } from "@ecommerce/core/money";
import { dhakaLocalToUtc } from "@ecommerce/core/time";
import {
  createDiscount,
  updateDiscount,
  setDiscountActive,
  deleteDiscount,
  DiscountValidationError,
} from "@ecommerce/db/discounts";
import { actor, type ActionResult } from "./admin-actions";

export interface DiscountFormInput {
  id?: string;
  code: string;
  name: string;
  description: string;
  type: string;
  /** Percentage as typed, e.g. "10" or "12.5". */
  valuePercent: string;
  /** Fixed amount in BDT as typed, e.g. "500". */
  valueAmount: string;
  buyQty: string;
  getQty: string;
  scope: string;
  productIds: string[];
  collectionIds: string[];
  variantIds: string[];
  /** Minimum subtotal in BDT as typed. */
  minSubtotal: string;
  minQuantity: string;
  customerGroup: string;
  firstOrderOnly: boolean;
  usageLimitTotal: string;
  usageLimitPerCustomer: string;
  /** Asia/Dhaka datetime-local strings ("" = no bound). */
  startsAt: string;
  endsAt: string;
  isAutomatic: boolean;
  isActive: boolean;
}

function parseIntOrNull(v: string): number | null {
  const t = v.trim();
  if (t === "") return null;
  const n = Number(t);
  return Number.isInteger(n) ? n : null;
}

function parseBdtOrNull(v: string): number | null {
  const t = v.trim();
  if (t === "") return null;
  try {
    return toPaisa(t);
  } catch {
    return null;
  }
}

function revalidateDiscounts() {
  revalidatePath("/admin/discounts");
  revalidatePath("/admin/audit");
}

function toResult(e: unknown): ActionResult {
  if (e instanceof DiscountValidationError) return { ok: false, errors: e.errors };
  return { ok: false, errors: [e instanceof Error ? e.message : "Something went wrong. Please try again."] };
}

export async function saveDiscountAction(input: DiscountFormInput): Promise<ActionResult & { discountId?: string }> {
  const gate = await actor("discounts.manage");
  if ("error" in gate) return gate.error;
  const pct = input.valuePercent.trim() === "" ? null : Math.round(Number(input.valuePercent) * 100);
  const serviceInput = {
    code: input.code,
    name: input.name,
    description: input.description || null,
    type: input.type,
    valueBps: input.type === "percentage" ? pct : null,
    valuePaisa: input.type === "fixed" ? parseBdtOrNull(input.valueAmount) : null,
    buyQty: input.type === "buy_x_get_y" ? parseIntOrNull(input.buyQty) : null,
    getQty: input.type === "buy_x_get_y" ? parseIntOrNull(input.getQty) : null,
    scope: input.scope,
    productIds: input.productIds,
    collectionIds: input.collectionIds,
    variantIds: input.variantIds,
    minSubtotalPaisa: parseBdtOrNull(input.minSubtotal) ?? 0,
    minQuantity: parseIntOrNull(input.minQuantity) ?? 0,
    customerGroup: input.customerGroup || "all",
    firstOrderOnly: input.firstOrderOnly,
    usageLimitTotal: parseIntOrNull(input.usageLimitTotal),
    usageLimitPerCustomer: parseIntOrNull(input.usageLimitPerCustomer),
    startsAt: input.startsAt ? dhakaLocalToUtc(input.startsAt).toISOString() : null,
    endsAt: input.endsAt ? dhakaLocalToUtc(input.endsAt).toISOString() : null,
    isAutomatic: input.isAutomatic,
    isActive: input.isActive,
  };
  try {
    const row = input.id
      ? await updateDiscount(input.id, serviceInput, gate.actor)
      : await createDiscount(serviceInput, gate.actor);
    revalidateDiscounts();
    return { ok: true, discountId: row.id, message: input.id ? "Discount saved" : "Discount created" };
  } catch (e) {
    return toResult(e);
  }
}

export async function setDiscountActiveAction(id: string, isActive: boolean): Promise<ActionResult> {
  const gate = await actor("discounts.manage");
  if ("error" in gate) return gate.error;
  try {
    await setDiscountActive(id, isActive, gate.actor);
    revalidateDiscounts();
    return { ok: true, message: isActive ? "Discount enabled" : "Discount disabled" };
  } catch (e) {
    return toResult(e);
  }
}

export async function deleteDiscountAction(id: string): Promise<ActionResult> {
  const gate = await actor("discounts.manage");
  if ("error" in gate) return gate.error;
  try {
    await deleteDiscount(id, gate.actor);
    revalidateDiscounts();
    return { ok: true, message: "Discount deleted" };
  } catch (e) {
    return toResult(e);
  }
}
