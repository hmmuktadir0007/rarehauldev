import { headers } from "next/headers";
import { auth } from "@/lib/auth";
import { listMcpTokens, listRecentMcpCalls } from "@ecommerce/db/mcp-tokens";
import { listStaff } from "@ecommerce/db/staff";
import { formatDhakaDateTime } from "@/lib/format-dhaka";
import McpTokensClient from "./McpTokensClient";

/**
 * Settings → MCP server (spec §16 Phase 9): scoped per-staff tokens,
 * connection instructions, and recent MCP calls from the audit log.
 * Owner/Admin only.
 */
export default async function McpSettingsPage() {
  const session = await auth();
  const role = (session?.user as unknown as { role?: string } | undefined)?.role;
  if (role !== "Owner" && role !== "Admin") {
    return (
      <div>
        <h2 className="font-bold text-lg">MCP server</h2>
        <p role="alert" className="mt-4 text-[#D30005]">Only the Owner or an Admin can manage MCP tokens.</p>
      </div>
    );
  }
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
  const protocol = host.includes("localhost") || host.startsWith("127.") ? "http" : "https";
  const endpoint = `${protocol}://${host}/mcp`;

  const [tokens, staff, calls] = await Promise.all([
    listMcpTokens().catch(() => []),
    listStaff().catch(() => []),
    listRecentMcpCalls(50).catch(() => []),
  ]);

  return (
    <div className="space-y-6">
      <div className="bg-white border border-[#E5E5E5] rounded-lg p-5">
        <h2 className="font-bold text-lg">MCP server</h2>
        <p className="text-sm text-[var(--color-text-muted)] mt-1">
          Let an AI assistant (Muse, Claude, Cursor or any MCP client) read products, stock and orders — and, with a
          write scope, create draft products and adjust stock. Every call is gated by the token&apos;s scopes and
          written to the audit log. There is no master key: each token belongs to one staff member, carries only the
          scopes that person&apos;s role allows, expires, and can be revoked at any time.
        </p>
      </div>

      <div className="bg-white border border-[#E5E5E5] rounded-lg p-5">
        <h2 className="font-bold text-lg">Connect a client</h2>
        <p className="text-sm text-[var(--color-text-muted)] mt-1">
          The MCP endpoint is <code className="bg-[#F5F5F5] px-1.5 py-0.5 rounded text-[13px]">{endpoint}</code>
          {" "}(Streamable HTTP). Most MCP clients accept a remote server configured with a URL and an
          Authorization header, for example:
        </p>
        <pre className="mt-3 bg-[#111] text-white text-[13px] leading-relaxed rounded-lg p-4 overflow-x-auto">{`{
  "mcpServers": {
    "rarehaul": {
      "url": "${endpoint}",
      "headers": {
        "Authorization": "Bearer <paste your token here>"
      }
    }
  }
}`}</pre>
        <ul className="mt-3 text-sm text-[var(--color-text-muted)] list-disc pl-5 space-y-1">
          <li>Create a token below and paste it into the client&apos;s configuration. It is shown once, when created.</li>
          <li>The client connects with <code className="bg-[#F5F5F5] px-1 py-0.5 rounded text-[13px]">initialize</code>, then lists tools and calls them — the server answers over the same HTTP connection.</li>
          <li>Each token is limited to 60 tool calls per minute. A revoked or expired token is refused immediately.</li>
          <li>Read tools never change anything. The two write tools can only create Draft products (never publish) and adjust stock with a recorded reason.</li>
        </ul>
      </div>

      <McpTokensClient
        endpoint={endpoint}
        staff={staff.filter((s) => s.isActive).map((s) => ({ id: s.id, email: s.email, name: s.name, role: s.role }))}
        tokens={tokens.map((t) => ({
          id: t.id,
          name: t.name,
          userEmail: t.userEmail,
          userName: t.userName,
          userRole: t.userRole,
          scopes: t.scopes,
          expiresAt: t.expiresAt.toISOString(),
          lastUsedAt: t.lastUsedAt?.toISOString() ?? null,
          revokedAt: t.revokedAt?.toISOString() ?? null,
          createdAt: t.createdAt.toISOString(),
          status: t.status,
        }))}
        calls={calls.map((c) => ({
          id: c.id,
          tool: (c.before as { tool?: string } | null)?.tool ?? "—",
          args: (c.before as { args?: string } | null)?.args ?? "",
          success: (c.after as { success?: boolean } | null)?.success ?? false,
          error: (c.after as { error?: string | null } | null)?.error ?? null,
          userEmail: c.user.email,
          createdAt: formatDhakaDateTime(c.createdAt),
        }))}
      />
    </div>
  );
}
