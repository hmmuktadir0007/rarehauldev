/**
 * GET /api/admin/mcp-tokens — list tokens (Owner/Admin only).
 * POST /api/admin/mcp-tokens — create a token (Owner/Admin only);
 * the raw token is returned once, in `rawToken`, and never again.
 */
import { NextResponse } from "next/server";
import { createMcpToken, listMcpTokens, McpTokenValidationError } from "@ecommerce/db/mcp-tokens";
import { requireMcpAdmin } from "@/lib/mcp-admin";
import { readJson } from "@/lib/admin-api";
import { logError } from "@/lib/log";

export const runtime = "nodejs";

export async function GET() {
  const gate = await requireMcpAdmin();
  if ("error" in gate) return gate.error;
  const tokens = await listMcpTokens();
  return NextResponse.json({ tokens });
}

export async function POST(req: Request) {
  const gate = await requireMcpAdmin();
  if ("error" in gate) return gate.error;
  const body = await readJson(req);
  if ("error" in body) return NextResponse.json({ error: body.error }, { status: 400 });
  try {
    const { token, rawToken } = await createMcpToken(
      {
        name: body.name as string,
        userId: (body.userId as string | undefined) || undefined,
        scopes: body.scopes as never,
        expiresInDays: body.expiresInDays as number | undefined,
      },
      gate.actor,
    );
    return NextResponse.json({ ok: true, token, rawToken }, { status: 201 });
  } catch (e) {
    if (e instanceof McpTokenValidationError) {
      return NextResponse.json({ error: e.errors.join(" "), errors: e.errors }, { status: 422 });
    }
    logError("POST /api/admin/mcp-tokens failed:", e);
    return NextResponse.json({ error: "Could not create the token." }, { status: 500 });
  }
}
