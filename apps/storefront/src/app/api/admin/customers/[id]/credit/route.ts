/**
 * GET /api/admin/customers/[id]/credit — balance + ledger (customers.view).
 * POST /api/admin/customers/[id]/credit — issue / use / refund credit
 * (customers.edit). Body: { kind: "issue"|"use"|"refund", amountPaisa,
 * orderId?, note? }. "use" fails when the amount exceeds the balance.
 */
import { NextResponse } from "next/server";
import { getStoreCreditBalance, listStoreCreditLedger, issueStoreCredit, useStoreCredit, refundStoreCredit } from "@ecommerce/db/store-credit";
import { requireAdminStatus, readJson } from "@/lib/admin-api";

export const runtime = "nodejs";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const gate = await requireAdminStatus("customers.view");
  if ("error" in gate) return gate.error;
  try {
    const [balance, ledger] = await Promise.all([getStoreCreditBalance(id), listStoreCreditLedger(id)]);
    return NextResponse.json({ balancePaisa: balance, ledger });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Not found" }, { status: 404 });
  }
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const gate = await requireAdminStatus("customers.edit");
  if ("error" in gate) return gate.error;
  const body = await readJson(req);
  if ("error" in body) return NextResponse.json({ error: body.error }, { status: 400 });
  const kind = body.kind as string;
  if (!["issue", "use", "refund"].includes(kind)) {
    return NextResponse.json({ error: 'kind must be "issue", "use" or "refund"' }, { status: 400 });
  }
  if (typeof body.amountPaisa !== "number") {
    return NextResponse.json({ error: "amountPaisa (integer paisa) is required" }, { status: 400 });
  }
  const opts = {
    orderId: typeof body.orderId === "string" ? body.orderId : null,
    note: typeof body.note === "string" ? body.note : undefined,
    actor: gate.actor,
  };
  try {
    const balance =
      kind === "issue"
        ? await issueStoreCredit(id, body.amountPaisa, opts)
        : kind === "use"
          ? await useStoreCredit(id, body.amountPaisa, opts)
          : await refundStoreCredit(id, body.amountPaisa, opts);
    return NextResponse.json({ ok: true, kind, balancePaisa: balance });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Could not move store credit." }, { status: 422 });
  }
}
