/**
 * PATCH /api/admin/customer-groups/[id] — rename or activate/deactivate
 * (customers.edit). Body: { name?, description?, isActive? }.
 */
import { NextResponse } from "next/server";
import { updateCustomerGroup, setCustomerGroupActive } from "@ecommerce/db/customer-groups";
import { requireAdminStatus, readJson } from "@/lib/admin-api";

export const runtime = "nodejs";

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const gate = await requireAdminStatus("customers.edit");
  if ("error" in gate) return gate.error;
  const body = await readJson(req);
  if ("error" in body) return NextResponse.json({ error: body.error }, { status: 400 });
  try {
    let group;
    if (typeof body.isActive === "boolean" && body.name === undefined && body.description === undefined) {
      group = await setCustomerGroupActive(id, body.isActive, gate.actor);
    } else {
      group = await updateCustomerGroup(id, body, gate.actor);
      if (typeof body.isActive === "boolean") group = await setCustomerGroupActive(id, body.isActive, gate.actor);
    }
    return NextResponse.json({ ok: true, group });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Could not save the group." }, { status: 422 });
  }
}
