/**
 * GET /api/admin/customers/[id]/export — customer data export as JSON
 * (customers.view, spec §14). Includes the customer record, addresses,
 * orders and the store-credit ledger.
 */
import { NextResponse } from "next/server";
import { exportCustomerData } from "@ecommerce/db/customer-data";
import { requireAdminStatus } from "@/lib/admin-api";

export const runtime = "nodejs";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const gate = await requireAdminStatus("customers.view");
  if ("error" in gate) return gate.error;
  try {
    const data = await exportCustomerData(id);
    return NextResponse.json(data);
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Not found" }, { status: 404 });
  }
}
