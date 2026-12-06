/**
 * PATCH /api/admin/customers/[id]/group — assign a customer to a group
 * (customers.edit). Body: { groupId: string | null }.
 */
import { NextResponse } from "next/server";
import { assignCustomerToGroup } from "@ecommerce/db/customer-groups";
import { requireAdminStatus, readJson } from "@/lib/admin-api";

export const runtime = "nodejs";

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const gate = await requireAdminStatus("customers.edit");
  if ("error" in gate) return gate.error;
  const body = await readJson(req);
  if ("error" in body) return NextResponse.json({ error: body.error }, { status: 400 });
  if (!("groupId" in body) || (body.groupId !== null && typeof body.groupId !== "string")) {
    return NextResponse.json({ error: "groupId (string or null) is required" }, { status: 400 });
  }
  try {
    await assignCustomerToGroup(id, body.groupId as string | null, gate.actor);
    return NextResponse.json({ ok: true });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Could not assign the group." }, { status: 422 });
  }
}
