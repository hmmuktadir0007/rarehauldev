-- Phase 9 MCP server (spec §16 Phase 9). Additive only.
-- Scoped per-staff tokens: only a SHA-256 hash of the token is stored,
-- never the raw token. Tokens are revocable and carry an expiry.
CREATE TABLE "mcp_tokens" (
  "id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "tokenHash" TEXT NOT NULL,
  "scopes" TEXT[] NOT NULL DEFAULT '{}',
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "lastUsedAt" TIMESTAMP(3),
  "revokedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "mcp_tokens_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "mcp_tokens_tokenHash_key" ON "mcp_tokens"("tokenHash");
CREATE INDEX "mcp_tokens_userId_idx" ON "mcp_tokens"("userId");
ALTER TABLE "mcp_tokens" ADD CONSTRAINT "mcp_tokens_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
