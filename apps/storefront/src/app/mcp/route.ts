/**
 * MCP endpoint — spec §16 Phase 9. Streamable HTTP transport
 * (official MCP TypeScript SDK, protocol 2025-11-25, stateful
 * sessions with Mcp-Session-Id), at POST /mcp (GET opens the SSE
 * stream, DELETE terminates the session).
 *
 * Authentication: `Authorization: Bearer <MCP token>` — scoped
 * per-staff tokens created in Settings → MCP server. Only a hash is
 * stored; a revoked or expired token is refused with 401. Sessions
 * are bound to the token that created them.
 *
 * Safety: Origin header validated (spec DNS-rebinding rule — a
 * present Origin must be same-origin or localhost; non-browser
 * clients send no Origin and are allowed), per-token rate limit
 * (60 calls/minute), request bodies capped at 1 MB. No secrets are
 * ever returned: tool results contain store data only.
 */
import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {
  MCP_MAX_REQUEST_BYTES,
  MCP_RATE_LIMIT_PER_MINUTE,
  McpRateLimiter,
} from "@ecommerce/core/mcp";
import { verifyMcpToken, type VerifiedMcpToken } from "@ecommerce/db/mcp-tokens";
import { createMcpServer } from "@/lib/mcp-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface McpSession {
  transport: WebStandardStreamableHTTPServerTransport;
  tokenId: string;
}

/** In-memory sessions for this process (one `next start` instance). */
const sessions = new Map<string, McpSession>();
/** Sessions are small but unbounded growth is still a leak: drop the
 *  oldest session once the map passes this size (a client that loses
 *  its session re-initializes, per spec). */
const MAX_SESSIONS = 1000;
const rateLimiter = new McpRateLimiter();

function jsonError(status: number, message: string, headers?: Record<string, string>) {
  return NextResponse.json({ error: message }, { status, headers });
}

/**
 * Spec DNS-rebinding rule: a request carrying an Origin header must
 * come from this site or localhost. Non-browser MCP clients send no
 * Origin header and are allowed.
 */
function originAllowed(req: Request): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    if (parsed.origin === new URL(req.url).origin) return true;
    return parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
  } catch {
    return false;
  }
}

async function authenticate(req: Request): Promise<{ verified: VerifiedMcpToken } | { error: NextResponse }> {
  const match = /^Bearer\s+(.+)$/.exec(req.headers.get("authorization") ?? "");
  if (!match) {
    return { error: jsonError(401, "Missing or invalid Authorization header. Send: Authorization: Bearer <MCP token>.") };
  }
  const verified = await verifyMcpToken(match[1].trim());
  if (!verified) {
    return { error: jsonError(401, "Invalid, expired or revoked MCP token.") };
  }
  return { verified };
}

function rateLimitResponse(tokenId: string): NextResponse | null {
  if (rateLimiter.isLimited(tokenId)) {
    return jsonError(
      429,
      `Rate limit exceeded: ${MCP_RATE_LIMIT_PER_MINUTE} requests per minute per token.`,
      { "Retry-After": "60" },
    );
  }
  rateLimiter.record(tokenId);
  return null;
}

function sessionFor(req: Request): McpSession | null {
  const sessionId = req.headers.get("mcp-session-id");
  return sessionId ? sessions.get(sessionId) ?? null : null;
}

export async function POST(req: Request) {
  if (!originAllowed(req)) return jsonError(403, "Origin not allowed.");
  const declaredLength = Number(req.headers.get("content-length") ?? "0");
  if (Number.isFinite(declaredLength) && declaredLength > MCP_MAX_REQUEST_BYTES) {
    return jsonError(413, "Request body too large.");
  }
  const auth = await authenticate(req);
  if ("error" in auth) return auth.error;
  const limited = rateLimitResponse(auth.verified.id);
  if (limited) return limited;

  const sessionId = req.headers.get("mcp-session-id");
  let session = sessionId ? sessions.get(sessionId) : undefined;
  if (sessionId && !session) {
    return jsonError(404, "MCP session not found. Send a new initialize request without a session ID.");
  }
  if (session && session.tokenId !== auth.verified.id) {
    return jsonError(401, "This session belongs to a different token.");
  }
  if (!session) {
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (id) => {
        if (sessions.size >= MAX_SESSIONS) {
          const oldest = sessions.keys().next().value;
          if (oldest) sessions.delete(oldest);
        }
        sessions.set(id, { transport, tokenId: auth.verified.id });
      },
    });
    transport.onclose = () => {
      if (transport.sessionId) sessions.delete(transport.sessionId);
    };
    const server = createMcpServer({
      tokenId: auth.verified.id,
      userId: auth.verified.userId,
      userEmail: auth.verified.userEmail,
      userRole: auth.verified.userRole,
      scopes: auth.verified.scopes,
    });
    await server.connect(transport);
    session = { transport, tokenId: auth.verified.id };
  }

  // Read the body ourselves so the 1 MB cap is enforced on the actual
  // bytes, then hand the parsed body to the transport.
  let parsed: unknown;
  try {
    const text = await req.text();
    if (text.length > MCP_MAX_REQUEST_BYTES) return jsonError(413, "Request body too large.");
    parsed = text ? JSON.parse(text) : undefined;
  } catch {
    return jsonError(400, "Request body is not valid JSON.");
  }
  return session.transport.handleRequest(req, { parsedBody: parsed });
}

export async function GET(req: Request) {
  if (!originAllowed(req)) return jsonError(403, "Origin not allowed.");
  const auth = await authenticate(req);
  if ("error" in auth) return auth.error;
  const session = sessionFor(req);
  if (!session) {
    return jsonError(404, "MCP session not found. Send a new initialize request without a session ID.");
  }
  if (session.tokenId !== auth.verified.id) {
    return jsonError(401, "This session belongs to a different token.");
  }
  return session.transport.handleRequest(req);
}

export async function DELETE(req: Request) {
  if (!originAllowed(req)) return jsonError(403, "Origin not allowed.");
  const auth = await authenticate(req);
  if ("error" in auth) return auth.error;
  const sessionId = req.headers.get("mcp-session-id");
  const session = sessionId ? sessions.get(sessionId) : undefined;
  if (!session) {
    return jsonError(404, "MCP session not found. Send a new initialize request without a session ID.");
  }
  if (session.tokenId !== auth.verified.id) {
    return jsonError(401, "This session belongs to a different token.");
  }
  const res = await session.transport.handleRequest(req);
  if (sessionId) sessions.delete(sessionId);
  return res;
}
