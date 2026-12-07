/** Owner/Admin gate for the MCP token API routes (spec §16 Phase 9). */
import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";

export async function requireMcpAdmin() {
  const session = await auth();
  const user = session?.user as unknown as { id?: string; email?: string; role?: string } | undefined;
  if (!session?.user || !user?.id || !user?.email) {
    return { error: NextResponse.json({ error: "Sign in required" }, { status: 401 }) } as const;
  }
  if (user.role !== "Owner" && user.role !== "Admin") {
    return { error: NextResponse.json({ error: "Only the Owner or an Admin can manage MCP tokens" }, { status: 403 }) } as const;
  }
  return { actor: { id: user.id, email: user.email, role: user.role } } as const;
}
