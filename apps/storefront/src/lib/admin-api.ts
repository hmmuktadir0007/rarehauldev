/** Shared auth gate for /api/admin/* routes (spec §4.2). */
import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { hasPermission, type Permission } from "@ecommerce/core/rbac";

export async function requireAdmin(permission: Permission) {
  const session = await auth();
  const user = session?.user as unknown as { id?: string; role?: string; name?: string } | undefined;
  if (!session?.user || !user?.role || !user?.id || !hasPermission(user.role as never, permission)) {
    return { error: NextResponse.json({ error: "Not authorised" }, { status: 403 }) } as const;
  }
  return { actor: { id: user.id, name: user.name }, session } as const;
}

export async function readJson(req: Request): Promise<Record<string, unknown> | { error: string }> {
  try {
    const body = (await req.json()) as Record<string, unknown>;
    if (!body || typeof body !== "object" || Array.isArray(body)) return { error: "Expected a JSON object body" };
    return body;
  } catch {
    return { error: "Request body is not valid JSON" };
  }
}
