/**
 * MCP tokens — spec §16 Phase 9. Prisma-backed token management.
 *
 * - Only the SHA-256 hash of a token is stored (see @ecommerce/core/mcp);
 *   the raw token is returned once, at creation, and never again.
 * - A token's scopes must be a subset of its owner's effective role
 *   permissions (built-in role + custom role) — a token can never
 *   exceed its owner's role.
 * - Token creation and revocation are Owner/Admin-only and audit-logged.
 * - Every MCP tool call is written to the audit log (action "mcp.call")
 *   with the tool name, an audit-safe argument summary and the result.
 */
import { prisma } from "../prisma/client";
import { getEffectivePermissions } from "./staff";
import { listAudit } from "./catalogue";
import {
  MCP_TOKEN_DEFAULT_EXPIRY_DAYS,
  disallowedScopes,
  generateMcpToken,
  hashMcpToken,
  isMcpScope,
  validateMcpExpiryDays,
  validateMcpScopes,
  validateMcpTokenName,
  type McpScope,
} from "@ecommerce/core/mcp";
import type { Actor } from "./catalogue";

export class McpTokenValidationError extends Error {
  readonly errors: string[];
  constructor(errors: string[]) {
    super(errors.join(" "));
    this.errors = errors;
  }
}

export interface McpTokenView {
  id: string;
  name: string;
  userId: string;
  userEmail: string;
  userName: string | null;
  userRole: string;
  scopes: McpScope[];
  expiresAt: Date;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
  status: "active" | "revoked" | "expired";
}

export function tokenStatus(row: { revokedAt: Date | null; expiresAt: Date }): McpTokenView["status"] {
  if (row.revokedAt) return "revoked";
  if (row.expiresAt.getTime() <= Date.now()) return "expired";
  return "active";
}

function toView(row: {
  id: string;
  name: string;
  userId: string;
  scopes: string[];
  expiresAt: Date;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
  user: { email: string; name: string | null; role: string };
}): McpTokenView {
  return {
    id: row.id,
    name: row.name,
    userId: row.userId,
    userEmail: row.user.email,
    userName: row.user.name,
    userRole: row.user.role,
    scopes: row.scopes.filter(isMcpScope),
    expiresAt: row.expiresAt,
    lastUsedAt: row.lastUsedAt,
    revokedAt: row.revokedAt,
    createdAt: row.createdAt,
    status: tokenStatus(row),
  };
}

const TOKEN_INCLUDE = { user: { select: { email: true, name: true, role: true } } } as const;

export async function listMcpTokens(): Promise<McpTokenView[]> {
  const rows = await prisma.mcpToken.findMany({
    include: TOKEN_INCLUDE,
    orderBy: { createdAt: "desc" },
  });
  return rows.map(toView);
}

export interface CreateMcpTokenInput {
  name: string;
  /** Staff user the token belongs to. Defaults to the creating admin. */
  userId?: string;
  scopes: McpScope[];
  expiresInDays?: number;
}

/**
 * Create a token. The raw token is returned once, in `rawToken` — the
 * caller must show it to the admin now; it is never stored or shown
 * again. Throws McpTokenValidationError on any bad input.
 */
export async function createMcpToken(
  input: CreateMcpTokenInput,
  actor: Actor,
): Promise<{ token: McpTokenView; rawToken: string }> {
  if (actor.role !== "Owner" && actor.role !== "Admin") {
    throw new McpTokenValidationError(["Only the Owner or an Admin can create MCP tokens."]);
  }
  const errors: string[] = [];
  const nameError = validateMcpTokenName(input.name);
  if (nameError) errors.push(nameError);
  const scopesError = validateMcpScopes(input.scopes);
  if (scopesError) errors.push(scopesError);
  const expiryDays = input.expiresInDays ?? MCP_TOKEN_DEFAULT_EXPIRY_DAYS;
  const expiryError = validateMcpExpiryDays(expiryDays);
  if (expiryError) errors.push(expiryError);
  if (errors.length > 0) throw new McpTokenValidationError(errors);

  const ownerId = input.userId ?? actor.id;
  const owner = await prisma.user.findUnique({ where: { id: ownerId } });
  if (!owner) throw new McpTokenValidationError(["The staff member for this token does not exist."]);
  if (!owner.isActive) throw new McpTokenValidationError(["Tokens cannot be created for a deactivated staff member."]);
  const ownerPermissions = await getEffectivePermissions(ownerId);
  const disallowed = disallowedScopes(input.scopes, ownerPermissions);
  if (disallowed.length > 0) {
    throw new McpTokenValidationError([
      `These scopes exceed ${owner.email}'s role permissions: ${disallowed.join(", ")}.`,
    ]);
  }

  const rawToken = generateMcpToken();
  const created = await prisma.mcpToken.create({
    data: {
      name: input.name.trim(),
      userId: ownerId,
      tokenHash: hashMcpToken(rawToken),
      scopes: [...input.scopes],
      expiresAt: new Date(Date.now() + expiryDays * 24 * 60 * 60 * 1000),
    },
    include: TOKEN_INCLUDE,
  });
  await prisma.auditLog.create({
    data: {
      userId: actor.id,
      action: "mcp.token_create",
      entity: "McpToken",
      entityId: created.id,
      after: { name: created.name, userId: ownerId, scopes: input.scopes, expiresAt: created.expiresAt.toISOString() },
    },
  });
  return { token: toView(created), rawToken };
}

export interface VerifiedMcpToken {
  id: string;
  userId: string;
  userEmail: string;
  userName: string | null;
  userRole: string;
  scopes: McpScope[];
  expiresAt: Date;
}

/**
 * Verify a raw bearer token. Returns null when the token is unknown,
 * revoked or expired. A verified token has its last-used timestamp
 * updated (best effort — a failure there never rejects the call).
 */
export async function verifyMcpToken(rawToken: string): Promise<VerifiedMcpToken | null> {
  const row = await prisma.mcpToken.findUnique({
    where: { tokenHash: hashMcpToken(rawToken) },
    include: TOKEN_INCLUDE,
  });
  if (!row) return null;
  if (row.revokedAt) return null;
  if (row.expiresAt.getTime() <= Date.now()) return null;
  if (!row.user) return null;
  // Stamp last-used. Awaited (one indexed update) so a caller reading
  // the token right after verification sees it; a failure here must
  // never reject an otherwise valid token.
  try {
    await prisma.mcpToken.update({ where: { id: row.id }, data: { lastUsedAt: new Date() } });
  } catch {
    // Ignore — last-used is informational.
  }
  return {
    id: row.id,
    userId: row.userId,
    userEmail: row.user.email,
    userName: row.user.name,
    userRole: row.user.role,
    scopes: row.scopes.filter(isMcpScope),
    expiresAt: row.expiresAt,
  };
}

export async function revokeMcpToken(id: string, actor: Actor): Promise<McpTokenView> {
  if (actor.role !== "Owner" && actor.role !== "Admin") {
    throw new McpTokenValidationError(["Only the Owner or an Admin can revoke MCP tokens."]);
  }
  const row = await prisma.mcpToken.findUnique({ where: { id }, include: TOKEN_INCLUDE });
  if (!row) throw new McpTokenValidationError(["That token does not exist."]);
  if (row.revokedAt) return toView(row);
  const revoked = await prisma.mcpToken.update({
    where: { id },
    data: { revokedAt: new Date() },
    include: TOKEN_INCLUDE,
  });
  await prisma.auditLog.create({
    data: {
      userId: actor.id,
      action: "mcp.token_revoke",
      entity: "McpToken",
      entityId: id,
      before: { name: row.name, userId: row.userId },
      after: { revokedAt: revoked.revokedAt?.toISOString() ?? null },
    },
  });
  return toView(revoked);
}

/** Write one audit entry per MCP tool call (who, which token, which tool). */
export async function recordMcpCall(input: {
  tokenId: string;
  userId: string;
  tool: string;
  argsSummary: string;
  success: boolean;
  error?: string;
  durationMs: number;
}): Promise<void> {
  await prisma.auditLog.create({
    data: {
      userId: input.userId,
      action: "mcp.call",
      entity: "McpToken",
      entityId: input.tokenId,
      before: { tool: input.tool, args: input.argsSummary },
      after: { success: input.success, error: input.error ?? null, durationMs: input.durationMs },
    },
  });
}

/** Recent MCP calls from the audit log, newest first. */
export async function listRecentMcpCalls(limit = 50) {
  const { items } = await listAudit({ action: "mcp.call", page: 1, pageSize: limit });
  return items;
}
