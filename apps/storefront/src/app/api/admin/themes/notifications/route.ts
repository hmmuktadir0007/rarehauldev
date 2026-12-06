/**
 * GET /api/admin/themes/notifications — list notification templates (§3A.13).
 * Templates only: sending is not connected yet.
 */
import { NextResponse } from "next/server";
import { listNotificationTemplates, seedNotificationTemplates } from "@ecommerce/db/themes";
import { requireAdmin } from "@/lib/admin-api";

export const runtime = "nodejs";

export async function GET() {
  const gate = await requireAdmin("themes.edit_content");
  if ("error" in gate) return gate.error;
  await seedNotificationTemplates(gate.actor);
  const templates = await listNotificationTemplates();
  return NextResponse.json({ templates });
}
