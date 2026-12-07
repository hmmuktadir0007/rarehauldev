/**
 * POST /api/admin/mcp-tokens/[id]/revoke — revoke a token (Owner/Admin
 * only). Revocation takes effect immediately: the token is refused on
 * the next MCP request. Idempotent — revoking twice is fine.
 */
import { NextResponse } from "next/server";
import { revokeMcpToken, McpTokenValidationError } from "@ecommerce/db/mcp-tokens";
import { requireMcpAdmin } from "@/lib/mcp-admin";
import { logError } from "@/lib/log";

export const runtime = "nodejs";

export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const gate = await requireMcpAdmin();
  if ("error" in gate) return gate.error;
  const { id } = await params;
  try {
    const token = await revokeMcpToken(id, gate.actor);
    return NextResponse.json({ ok: true, token });
  } catch (e) {
    if (e instanceof McpTokenValidationError) {
      return NextResponse.json({ error: e.errors.join(" "), errors: e.errors }, { status: 422 });
    }
    logError("POST /api/admin/mcp-tokens/[id]/revoke failed:", e);
    return NextResponse.json({ error: "Could not revoke the token." }, { status: 500 });
  }
}
