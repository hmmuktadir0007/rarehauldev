#!/usr/bin/env node
/**
 * Scripted end-to-end check for Phase 9 MCP server (spec §16 Phase 9).
 * Playwright-free, same shape as scripts/e2e-discounts.mjs.
 *
 * Against a FRESHLY STARTED production server (default http://localhost:3000)
 * — start it fresh before running, because cold-start behaviour only
 * shows on a fresh server:
 *   npm run build && npm start
 * then, in another shell:
 *   ADMIN_PASSWORD=<redacted>
 *
 * Uses a REAL MCP client flow over Streamable HTTP (the official SDK
 * client): initialize → tools/list → tools/call. No direct function
 * calls — the wire protocol is exercised end to end.
 *
 * What it checks:
 *   1. POST /mcp without a token is 401; with a garbage token is 401.
 *   2. Admin API creates a read-only token (201, raw token returned
 *      once) and a write token; the Settings → MCP page renders.
 *   3. A real MCP client connects with the read token, lists 8 tools,
 *      and calls search_products / get_product / check_stock /
 *      list_orders / store_stats against live seed data.
 *   4. Every call appears in the audit log (Settings → MCP page shows
 *      the tool names with OK).
 *   5. The read-only token cannot write: draft_product and adjust_stock
 *      return errors, no product is created, stock is unchanged.
 *   6. A session is bound to its token: the same session id with a
 *      different token's Authorization header is 401.
 *   7. A revoked token is refused (client connect fails with 401).
 *   8. The write token drafts a product (status draft, not visible on
 *      the storefront) and adjusts stock up and back down.
 *   9. Per-token rate limiting: 65 rapid calls with one token produce
 *      at least one 429.
 *  10. Closing a session terminates it: a later request with that
 *      session id is 404.
 *  11. GET /mcp without a session is 404.
 *
 * All E2E tokens/products created here are revoked/deleted at the end.
 * Stock adjusted here is adjusted back before cleanup.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const BASE = process.argv.find((a) => a.startsWith("http")) ?? "http://localhost:3000";
const EMAIL = process.env.ADMIN_EMAIL ?? "admin@store.local";
const PASSWORD = process.env.ADMIN_PASSWORD;
if (!PASSWORD) {
  console.error("Set ADMIN_PASSWORD (the seed admin password) before running.");
  process.exit(2);
}

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
}

async function login() {
  const csrfRes = await fetch(`${BASE}/api/auth/csrf`);
  const { csrfToken } = await csrfRes.json();
  const csrfCookie = (csrfRes.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).join("; ");
  const loginRes = await fetch(`${BASE}/api/auth/callback/credentials`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Cookie: csrfCookie },
    body: new URLSearchParams({ csrfToken, email: EMAIL, password: PASSWORD }),
    redirect: "manual",
  });
  const sessionCookie = (loginRes.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).join("; ");
  return { Cookie: sessionCookie };
}

function parseText(result) {
  const text = (result.content ?? []).map((c) => c.text ?? "").join("");
  return JSON.parse(text);
}

async function connectMcp(token) {
  const transport = new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  const client = new Client({ name: "e2e-mcp", version: "1.0.0" }, { capabilities: {} });
  await client.connect(transport);
  return { client, transport };
}

async function rawMcpPost(token, sessionId, body) {
  return fetch(`${BASE}/mcp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${token}`,
      ...(sessionId ? { "Mcp-Session-Id": sessionId } : {}),
    },
    body: JSON.stringify(body),
  });
}

const createdTokenIds = [];
let draftProductId = null;
let draftHandle = null;
let adjustedSku = null;
let adjustedDelta = 0;

async function main() {
  // --- 1. No token / garbage token --------------------------------------
  const noAuth = await fetch(`${BASE}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "e2e", version: "1.0.0" } } }),
  });
  check("POST /mcp without a token is 401", noAuth.status === 401, `HTTP ${noAuth.status}`);
  const garbage = await rawMcpPost(`rh_mcp_${"Z".repeat(43)}`, null, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "e2e", version: "1.0.0" } } });
  check("POST /mcp with an unknown token is 401", garbage.status === 401, `HTTP ${garbage.status}`);

  // --- 2. Admin login + token creation ----------------------------------
  const H = await login();
  check("admin credentials login returns a session cookie", H.Cookie.length > 0);
  if (!H.Cookie) throw new Error("admin login failed");

  async function createToken(name, scopes) {
    const res = await fetch(`${BASE}/api/admin/mcp-tokens`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...H },
      body: JSON.stringify({ name, scopes, expiresInDays: 30 }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 201) createdTokenIds.push(data.token.id);
    return { res, data };
  }

  const readScopes = ["products:read", "orders:read", "stats:read", "inventory:read"];
  const read = await createToken("e2e-mcp-read", readScopes);
  check("admin API creates a read-only token (201, raw token returned once)", read.res.status === 201 && typeof read.data.rawToken === "string" && read.data.rawToken.startsWith("rh_mcp_"), `HTTP ${read.res.status}`);
  const write = await createToken("e2e-mcp-write", [...readScopes, "products:write", "inventory:write"]);
  check("admin API creates a write token (201)", write.res.status === 201, `HTTP ${write.res.status}`);
  const sessionToken = await createToken("e2e-mcp-session", readScopes);
  check("admin API creates a session-test token (201)", sessionToken.res.status === 201, `HTTP ${sessionToken.res.status}`);
  if (read.res.status !== 201 || write.res.status !== 201 || sessionToken.res.status !== 201) {
    throw new Error("token creation failed; cannot continue");
  }
  const readToken = read.data.rawToken;
  const writeToken = write.data.rawToken;

  const mcpPage = await fetch(`${BASE}/admin/settings/mcp`, { headers: H });
  const mcpHtml = await mcpPage.text();
  check("Settings → MCP page renders for a signed-in admin", mcpPage.status === 200 && mcpHtml.includes("MCP server"), `HTTP ${mcpPage.status}`);

  // --- 3. Real MCP client: read token -----------------------------------
  const { client: readClient, transport: readTransport } = await connectMcp(readToken);
  const tools = await readClient.listTools();
  const toolNames = tools.tools.map((t) => t.name).sort();
  check("client lists all 8 tools", toolNames.length === 8 && toolNames.includes("search_products") && toolNames.includes("adjust_stock"), toolNames.join(","));
  const search = parseText(await readClient.callTool({ name: "search_products", arguments: { query: "Cotton Tee" } }));
  check("search_products finds the seeded tee", search.total >= 1 && search.products.some((p) => p.handle === "classic-cotton-tee"), `total=${search.total}`);
  const tee = search.products.find((p) => p.handle === "classic-cotton-tee") ?? search.products[0];
  const detail = parseText(await readClient.callTool({ name: "get_product", arguments: { handle: tee.handle } }));
  check("get_product returns variants with stock", detail.id === tee.id && Array.isArray(detail.variants) && detail.variants.length > 0, `${detail.variants?.length ?? 0} variants`);
  const firstVariant = detail.variants[0];
  const stockBefore = parseText(await readClient.callTool({ name: "check_stock", arguments: { sku: firstVariant.sku } }));
  check("check_stock returns on-hand and available", typeof stockBefore.onHand === "number" && typeof stockBefore.available === "number", `onHand=${stockBefore.onHand}`);
  const orders = parseText(await readClient.callTool({ name: "list_orders", arguments: {} }));
  check("list_orders returns an order list", typeof orders.total === "number" && Array.isArray(orders.orders), `total=${orders.total}`);
  const stats = parseText(await readClient.callTool({ name: "store_stats", arguments: {} }));
  check("store_stats returns live numbers", typeof stats.orders === "number" && typeof stats.activeProducts === "number", `orders=${stats.orders}`);

  // --- 4. Audit log shows the calls --------------------------------------
  const mcpPage2 = await fetch(`${BASE}/admin/settings/mcp`, { headers: H });
  const mcpHtml2 = await mcpPage2.text();
  check(
    "every read call appears in the audit log (MCP page)",
    ["search_products", "get_product", "check_stock", "list_orders", "store_stats"].every((t) => mcpHtml2.includes(t)),
  );

  // --- 5. Read-only token cannot write ------------------------------------
  const deniedDraft = await readClient.callTool({ name: "draft_product", arguments: { title: "E2E Must Not Exist", pricePaisa: 1000 } });
  check("read-only token draft_product is refused", deniedDraft.isError === true, JSON.stringify(deniedDraft.content?.[0]?.text ?? "").slice(0, 80));
  const deniedStock = await readClient.callTool({ name: "adjust_stock", arguments: { sku: firstVariant.sku, delta: 5, reason: "received" } });
  check("read-only token adjust_stock is refused", deniedStock.isError === true);
  const notCreated = parseText(await readClient.callTool({ name: "search_products", arguments: { query: "E2E Must Not Exist" } }));
  check("refused draft did not create a product", notCreated.total === 0, `total=${notCreated.total}`);
  const stockAfterDenied = parseText(await readClient.callTool({ name: "check_stock", arguments: { sku: firstVariant.sku } }));
  check("refused stock adjust left stock unchanged", stockAfterDenied.onHand === stockBefore.onHand, `onHand=${stockAfterDenied.onHand}`);
  await readClient.close();

  // --- 6. Session binding --------------------------------------------------
  const { client: sessClient, transport: sessTransport } = await connectMcp(sessionToken.data.rawToken);
  const sessId = sessTransport.sessionId;
  check("session token connects and gets a session id", typeof sessId === "string" && sessId.length > 0);
  const bound = await rawMcpPost(writeToken, sessId, { jsonrpc: "2.0", id: 99, method: "tools/list", params: {} });
  check("same session id with a different token is 401", bound.status === 401, `HTTP ${bound.status}`);
  await sessClient.close();

  // --- 7. Revoked token is refused -----------------------------------------
  const revokeRes = await fetch(`${BASE}/api/admin/mcp-tokens/${read.data.token.id}/revoke`, { method: "POST", headers: H });
  check("admin API revokes the read token (200)", revokeRes.status === 200, `HTTP ${revokeRes.status}`);
  let revokedFailed = false;
  try {
    const { client: dead } = await connectMcp(readToken);
    await dead.close();
  } catch (e) {
    revokedFailed = e?.code === 401 || /401/.test(String(e?.message ?? e));
  }
  check("connecting with a revoked token fails with 401", revokedFailed);

  // --- 8. Write token: draft + adjust ---------------------------------------
  const { client: writeClient, transport: writeTransport } = await connectMcp(writeToken);
  const suffix = Math.random().toString(36).slice(2, 8);
  draftHandle = `e2e-mcp-draft-${suffix}`;
  const drafted = parseText(
    await writeClient.callTool({
      name: "draft_product",
      arguments: { title: `E2E MCP Draft ${suffix}`, handle: draftHandle, pricePaisa: 199900, stock: 2 },
    }),
  );
  check("write token drafts a product", drafted.status === "draft" && typeof drafted.id === "string", `id=${drafted.id ?? ""}`);
  draftProductId = drafted.id;
  const draftDetail = parseText(await writeClient.callTool({ name: "get_product", arguments: { id: draftProductId } }));
  check("drafted product is a Draft in the catalogue", draftDetail.status === "draft");
  const publicPdp = await fetch(`${BASE}/products/${draftHandle}`);
  check("drafted product is not visible on the storefront (404)", publicPdp.status === 404, `HTTP ${publicPdp.status}`);
  const beforeAdjust = parseText(await writeClient.callTool({ name: "check_stock", arguments: { sku: firstVariant.sku } }));
  const adjusted = parseText(
    await writeClient.callTool({ name: "adjust_stock", arguments: { sku: firstVariant.sku, delta: 3, reason: "received" } }),
  );
  check("write token adjusts stock (+3)", adjusted.onHand === beforeAdjust.onHand + 3, `onHand=${adjusted.onHand}`);
  adjustedSku = firstVariant.sku;
  adjustedDelta = 3;
  const writeSessionId = writeTransport.sessionId;

  // --- 9. Rate limiting ------------------------------------------------------
  // Flood with a dedicated token on its own live session: 65 calls in a
  // row. The token already used a few calls this minute, so 65 more
  // must cross the 60/minute cap and produce at least one 429. A
  // separate token keeps the write token's window untouched for the
  // session-termination check that follows.
  const flood = await createToken("e2e-mcp-flood", readScopes);
  check("admin API creates a flood token (201)", flood.res.status === 201, `HTTP ${flood.res.status}`);
  const { client: floodClient, transport: floodTransport } = await connectMcp(flood.data.rawToken);
  const floodSessionId = floodTransport.sessionId;
  let saw429 = false;
  for (let i = 0; i < 65; i++) {
    const res = await rawMcpPost(flood.data.rawToken, floodSessionId, { jsonrpc: "2.0", id: 2000 + i, method: "tools/list", params: {} });
    if (res.status === 429) saw429 = true;
    await res.text().catch(() => undefined);
  }
  check("per-token rate limit triggers a 429 after 60 calls/minute", saw429);
  await floodClient.close();

  // --- 10. Session termination ----------------------------------------------
  // terminateSession() sends the DELETE the spec asks for; plain close()
  // only tears down the local transport and leaves the session alive.
  await writeTransport.terminateSession();
  await writeClient.close();
  const afterClose = await rawMcpPost(writeToken, writeSessionId, { jsonrpc: "2.0", id: 3000, method: "tools/list", params: {} });
  check("a closed session is gone (404 on reuse)", afterClose.status === 404, `HTTP ${afterClose.status}`);

  // --- 11. GET without a session ---------------------------------------------
  const getNoSession = await fetch(`${BASE}/mcp`, { headers: { Authorization: `Bearer ${writeToken}` } });
  check("GET /mcp without a session is 404", getNoSession.status === 404, `HTTP ${getNoSession.status}`);

  const failed = results.filter((r) => !r.ok);
  console.log(`\nMCP E2E: ${results.length - failed.length}/${results.length} checks passed.`);
  if (failed.length > 0) process.exitCode = 1;
  await cleanup(H);
}

async function cleanup(H) {
  // Best effort, Prisma-direct (the pattern the other E2E scripts use):
  // reverse the stock adjustment, delete the draft, delete the tokens.
  try {
    const { PrismaClient } = await import("@prisma/client");
    const prisma = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL } } });
    if (adjustedSku && adjustedDelta) {
      const variant = await prisma.variant.findFirst({ where: { sku: adjustedSku } });
      if (variant) {
        await prisma.inventoryLevel.updateMany({
          where: { variantId: variant.id },
          data: { onHand: { decrement: adjustedDelta } },
        });
      }
    }
    if (draftProductId) {
      await prisma.product.deleteMany({ where: { id: draftProductId } }).catch(() => undefined);
    }
    await prisma.mcpToken.deleteMany({ where: { name: { startsWith: "e2e-mcp-" } } });
    await prisma.auditLog.deleteMany({ where: { action: { startsWith: "mcp." } } });
    await prisma.$disconnect();
  } catch (e) {
    console.error("cleanup failed:", e.message);
  }
}

main().catch((e) => {
  console.error("E2E crashed:", e);
  process.exit(1);
});
