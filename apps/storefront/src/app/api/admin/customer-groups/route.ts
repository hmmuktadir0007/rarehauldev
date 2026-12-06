/**
 * GET /api/admin/customer-groups — list groups (customers.view).
 * POST /api/admin/customer-groups — create one (customers.edit).
 */
import { NextResponse } from "next/server";
import { listCustomerGroups, createCustomerGroup } from "@ecommerce/db/customer-groups";
import { requireAdminStatus, readJson } from "@/lib/admin-api";

export const runtime = "nodejs";

export async function GET() {
  const gate = await requireAdminStatus("customers.view");
  if ("error" in gate) return gate.error;
  return NextResponse.json({ groups: await listCustomerGroups() });
}

export async function POST(req: Request) {
  const gate = await requireAdminStatus("customers.edit");
  if ("error" in gate) return gate.error;
  const body = await readJson(req);
  if ("error" in body) return NextResponse.json({ error: body.error }, { status: 400 });
  try {
    const group = await createCustomerGroup(body, gate.actor);
    return NextResponse.json({ ok: true, group }, { status: 201 });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Could not create the group." }, { status: 422 });
  }
}
