"use client";
/**
 * MCP tokens admin UI (spec §16 Phase 9): create tokens (raw token
 * shown once), list tokens with status, revoke, and recent MCP calls
 * from the audit log. All mutations go through /api/admin/mcp-tokens
 * (Owner/Admin only, server-enforced).
 */
import { useState } from "react";
import { useRouter } from "next/navigation";
import { MCP_SCOPES, MCP_SCOPE_DESCRIPTIONS, MCP_SCOPE_LABELS, MCP_TOKEN_EXPIRY_DAYS, type McpScope } from "@ecommerce/core/mcp-scopes";

interface StaffOption {
  id: string;
  email: string;
  name: string | null;
  role: string;
}

interface TokenRow {
  id: string;
  name: string;
  userEmail: string;
  userName: string | null;
  userRole: string;
  scopes: McpScope[];
  expiresAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  status: "active" | "revoked" | "expired";
}

interface CallRow {
  id: string;
  tool: string;
  args: string;
  success: boolean;
  error: string | null;
  userEmail: string;
  createdAt: string;
}

function fmtDate(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

export default function McpTokensClient({
  endpoint: _endpoint,
  staff,
  tokens,
  calls,
}: {
  endpoint: string;
  staff: StaffOption[];
  tokens: TokenRow[];
  calls: CallRow[];
}) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [userId, setUserId] = useState("");
  const [scopes, setScopes] = useState<McpScope[]>(["products:read", "orders:read", "stats:read", "inventory:read"]);
  const [expiry, setExpiry] = useState(90);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [newToken, setNewToken] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [revoking, setRevoking] = useState<string | null>(null);

  function toggleScope(scope: McpScope) {
    setScopes((prev) => (prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope]));
  }

  async function createToken(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNewToken(null);
    setBusy(true);
    try {
      const res = await fetch("/api/admin/mcp-tokens", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, userId: userId || undefined, scopes, expiresInDays: expiry }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? "Could not create the token.");
        return;
      }
      setNewToken(data.rawToken as string);
      setName("");
      router.refresh();
    } catch {
      setError("Could not create the token. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function revoke(id: string, tokenName: string) {
    if (!window.confirm(`Revoke the token "${tokenName}"? AI clients using it will be refused immediately.`)) return;
    setRevoking(id);
    try {
      const res = await fetch(`/api/admin/mcp-tokens/${id}/revoke`, { method: "POST" });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(data.error ?? "Could not revoke the token.");
        return;
      }
      router.refresh();
    } catch {
      setError("Could not revoke the token. Try again.");
    } finally {
      setRevoking(null);
    }
  }

  async function copyToken() {
    if (!newToken) return;
    try {
      await navigator.clipboard.writeText(newToken);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard unavailable — the token is visible above; select it manually.
    }
  }

  return (
    <div className="space-y-6">
      <div className="bg-white border border-[#E5E5E5] rounded-lg p-5">
        <h2 className="font-bold text-lg">Create a token</h2>
        <p className="text-sm text-[var(--color-text-muted)] mt-1">
          One token per staff member and client. Scopes are capped by that person&apos;s role — a scope their role
          doesn&apos;t have is rejected.
        </p>
        <form onSubmit={createToken} className="mt-4 space-y-4">
          <div>
            <label htmlFor="mcp-name" className="block text-sm font-semibold">Token name</label>
            <input
              id="mcp-name"
              className="mt-1 w-full max-w-md border border-[#D9D9D9] rounded px-3 py-2"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Claude — stock checks"
              required
              minLength={2}
              maxLength={80}
            />
          </div>
          <div>
            <label htmlFor="mcp-user" className="block text-sm font-semibold">Staff member</label>
            <select
              id="mcp-user"
              className="mt-1 w-full max-w-md border border-[#D9D9D9] rounded px-3 py-2 bg-white"
              value={userId}
              onChange={(e) => setUserId(e.target.value)}
            >
              <option value="">Me (signed in as this admin)</option>
              {staff.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name ? `${s.name} — ${s.email}` : s.email} ({s.role})
                </option>
              ))}
            </select>
          </div>
          <fieldset>
            <legend className="text-sm font-semibold">Scopes</legend>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              {MCP_SCOPES.map((scope) => (
                <label key={scope} className="flex gap-2 items-start border border-[#E5E5E5] rounded px-3 py-2 cursor-pointer">
                  <input type="checkbox" className="mt-1" checked={scopes.includes(scope)} onChange={() => toggleScope(scope)} />
                  <span>
                    <span className="block text-sm font-semibold">{MCP_SCOPE_LABELS[scope]}</span>
                    <span className="block text-[13px] text-[var(--color-text-muted)]">{MCP_SCOPE_DESCRIPTIONS[scope]}</span>
                    <code className="text-[12px] text-[var(--color-text-muted)]">{scope}</code>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          <div>
            <label htmlFor="mcp-expiry" className="block text-sm font-semibold">Expires after</label>
            <select
              id="mcp-expiry"
              className="mt-1 border border-[#D9D9D9] rounded px-3 py-2 bg-white"
              value={expiry}
              onChange={(e) => setExpiry(Number(e.target.value))}
            >
              {MCP_TOKEN_EXPIRY_DAYS.map((d) => (
                <option key={d} value={d}>{d} days</option>
              ))}
            </select>
          </div>
          {error ? (
            <p role="alert" className="text-sm text-[#D30005]">{error}</p>
          ) : null}
          <button type="submit" className="btn !py-2.5" disabled={busy}>
            {busy ? "Creating…" : "Create token"}
          </button>
        </form>
        {newToken ? (
          <div className="mt-5 border border-[#2E7D32] bg-[#F1F8E9] rounded-lg p-4" role="alert">
            <p className="font-bold text-[#2E7D32]">Token created — copy it now. It will never be shown again.</p>
            <p className="mt-2 break-all font-mono text-sm bg-white border border-[#D9D9D9] rounded px-3 py-2">{newToken}</p>
            <button type="button" className="btn !py-2 mt-3" onClick={copyToken}>
              {copied ? "Copied" : "Copy token"}
            </button>
          </div>
        ) : null}
      </div>

      <div className="bg-white border border-[#E5E5E5] rounded-lg p-5">
        <h2 className="font-bold text-lg">Tokens</h2>
        {tokens.length === 0 ? (
          <p className="text-sm text-[var(--color-text-muted)] mt-2">No tokens yet. Create one above to connect an AI assistant.</p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left border-b border-[#E5E5E5]">
                  <th className="py-2 pr-3">Name</th>
                  <th className="py-2 pr-3">Staff</th>
                  <th className="py-2 pr-3">Scopes</th>
                  <th className="py-2 pr-3">Created</th>
                  <th className="py-2 pr-3">Last used</th>
                  <th className="py-2 pr-3">Expires</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2" />
                </tr>
              </thead>
              <tbody>
                {tokens.map((t) => (
                  <tr key={t.id} className="border-b border-[#F0F0F0] align-top">
                    <td className="py-2 pr-3 font-semibold">{t.name}</td>
                    <td className="py-2 pr-3">{t.userName ? `${t.userName} (${t.userEmail})` : t.userEmail}<span className="block text-[13px] text-[var(--color-text-muted)]">{t.userRole}</span></td>
                    <td className="py-2 pr-3">{t.scopes.map((s) => MCP_SCOPE_LABELS[s] ?? s).join(", ")}</td>
                    <td className="py-2 pr-3">{fmtDate(t.createdAt)}</td>
                    <td className="py-2 pr-3">{t.lastUsedAt ? fmtDate(t.lastUsedAt) : "Never"}</td>
                    <td className="py-2 pr-3">{fmtDate(t.expiresAt)}</td>
                    <td className="py-2 pr-3">
                      <span className={t.status === "active" ? "text-[#2E7D32] font-semibold" : "text-[#D30005] font-semibold"}>
                        {t.status === "active" ? "Active" : t.status === "revoked" ? "Revoked" : "Expired"}
                      </span>
                    </td>
                    <td className="py-2 text-right">
                      {t.status === "active" ? (
                        <button
                          type="button"
                          className="text-[#D30005] underline underline-offset-2 disabled:opacity-50"
                          disabled={revoking === t.id}
                          onClick={() => revoke(t.id, t.name)}
                        >
                          {revoking === t.id ? "Revoking…" : "Revoke"}
                        </button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="bg-white border border-[#E5E5E5] rounded-lg p-5">
        <h2 className="font-bold text-lg">Recent MCP calls</h2>
        <p className="text-sm text-[var(--color-text-muted)] mt-1">Every tool call, including denied ones, from the audit log. Times in Asia/Dhaka.</p>
        {calls.length === 0 ? (
          <p className="text-sm text-[var(--color-text-muted)] mt-2">No MCP calls yet.</p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left border-b border-[#E5E5E5]">
                  <th className="py-2 pr-3">Tool</th>
                  <th className="py-2 pr-3">Arguments</th>
                  <th className="py-2 pr-3">Result</th>
                  <th className="py-2 pr-3">Token owner</th>
                  <th className="py-2">Time</th>
                </tr>
              </thead>
              <tbody>
                {calls.map((c) => (
                  <tr key={c.id} className="border-b border-[#F0F0F0] align-top">
                    <td className="py-2 pr-3 font-mono text-[13px]">{c.tool}</td>
                    <td className="py-2 pr-3 font-mono text-[13px] break-all max-w-64">{c.args || "—"}</td>
                    <td className="py-2 pr-3">
                      {c.success ? (
                        <span className="text-[#2E7D32] font-semibold">OK</span>
                      ) : (
                        <span className="text-[#D30005] font-semibold">Denied / failed{c.error ? ` — ${c.error}` : ""}</span>
                      )}
                    </td>
                    <td className="py-2 pr-3">{c.userEmail}</td>
                    <td className="py-2">{c.createdAt}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
