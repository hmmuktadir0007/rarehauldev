# Connecting Muse to OVHcloud — step-by-step guide

Goal: let Muse manage the OVHcloud VPS that will host Rarehaul (rarehaul.store),
and manage OVH DNS/records if needed. Written 2026-12-06. Verified facts only;
unverified items are marked as such.

## Recommended route: official OVHcloud MCP server (OAuth2, no API keys)

OVHcloud runs an official, hosted MCP server. It uses OAuth2 (browser login),
so there are no keys to create, copy or rotate. One connection per section.

- MCP hub (lists all sections): https://mcp.eu.ovhcloud.com/
- Region: Europe (the user's account region). Canada/US use mcp.ca / mcp.us.
- VPS section URL: `https://mcp.eu.ovhcloud.com/mcp/v1_vps`
- Domain/DNS section URL: `https://mcp.eu.ovhcloud.com/mcp/v1_domain`
- Protected-resource metadata (verified 2026-12-06):
  - `https://mcp.eu.ovhcloud.com/mcp` → resource
    `https://mcp.eu.ovhcloud.com/mcp`, authorization server
    `https://mcp.eu.ovhcloud.com/oauth-proxy`, scopes `["all"]`
  - `https://mcp.eu.ovhcloud.com/mcp/v1_domain` → resource
    `https://mcp.eu.ovhcloud.com/mcp/v1_domain`, same authorization server
- Section list (verified 2026-12-06, 78 sections):
  `https://mcp.eu.ovhcloud.com/api/mcp/sections` — includes `v1_vps`,
  `v1_dedicated_server`, `v1_domain`, `v1_cloud_instance`, `v1_hosting_web`.

### Steps (any standard MCP client: Claude Code, Goose, VS Code, Cursor)

1. In your MCP client, add a remote MCP server (Streamable HTTP):
   - Name: `OVHcloud VPS`
   - URL: `https://mcp.eu.ovhcloud.com/mcp/v1_vps`
   - No custom headers — leave headers empty.
   - (Claude Code CLI: `claude mcp add --transport http ovhcloud-vps https://mcp.eu.ovhcloud.com/mcp/v1_vps`)
2. The first time the client contacts the server, a browser window opens on
   the OVHcloud login page. Log in with the OVHcloud account that owns the VPS.
3. The client reuses that session afterwards. Test with a read-only request:
   `List my VPS services.` (or: `List my OVHcloud domain names.` on the
   `v1_domain` section).
4. Add more sections the same way if needed (one connection per section):
   `v1_domain` for DNS, `v1_dedicated_server` for dedicated servers.
5. Safety: the agent acts with your OVH permissions. Read every confirmation
   before accepting, especially deletes and nameserver changes.

### Connecting the same MCP server inside Muse

Muse's secure connection flow supports OAuth2 MCP servers, but it needs the
OAuth authorize + token endpoint URLs up front, and OVH does not publish them
in discoverable metadata (the authorization server
`https://mcp.eu.ovhcloud.com/oauth-proxy` returns 404 for its
`/.well-known/oauth-authorization-server` and `/authorize` paths from here —
UNVERIFIED: these may work from a browser session). Until those two endpoint
URLs are known, do not guess them — a wrong setup means starting over.

To finish this inside Muse, find the endpoints in OVH's MCP documentation
or hub and share them, then Muse can start the secure OAuth connection for
the `v1_vps` section (resource
`https://mcp.eu.ovhcloud.com/mcp/v1_vps`, scope `all`).

## Fallback route: classic OVH API keys (AK / AS / CK)

Use only if the MCP route is unavailable. These keys are for scripts/tools
that sign requests — e.g. a deploy script running on the VPS itself.

1. Go to https://eu.api.ovh.com/createToken/ (Europe; US:
   https://api.us.ovhcloud.com/createToken/, Canada:
   https://ca.api.ovh.com/createToken/) and log in with the OVHcloud account.
2. Fill in: script name (e.g. `rarehaul-deploy`), description, validity
   (unlimited unless you want expiry).
3. Rights — add one row per method (click `+` for each). For VPS management,
   minimum useful set:
   - `GET /vps/*` (read)
   - `POST /vps/*`, `PUT /vps/*`, `DELETE /vps/*` (only if the script must
     change things; otherwise leave them out)
   - For DNS via OVH: `GET /domain/*`, `POST /domain/*`, `PUT /domain/*`
   - Do NOT add PATCH — the form errors on it.
   - `/*` on a method grants that method on every API endpoint; prefer the
     narrow `/vps/*` paths above.
4. Click **Create keys**. You get three values, shown once:
   - Application Key (AK), Application Secret (AS), Consumer Key (CK).
   Save them immediately — the secret is never shown again.
5. Validate the consumer key: OVH sends a validation link (email or on
   screen). Open it while logged in to the same account. The key does not
   work until validated.
6. Requests are signed: header `X-Ovh-Signature` =
   `"$1$" + SHA1_HEX(AS + "+" + CK + "+" + METHOD + "+" + URL + "+" + BODY +
   "+" + TIMESTAMP)`, plus `X-Ovh-Application: AK`,
   `X-Ovh-Consumer: CK`, `X-Ovh-Timestamp`. Use an official wrapper
   (Python `ovh`, Go `go-ovh`) instead of hand-rolling the signature.
7. Test read-only: `GET /vps` (list VPS services) or `GET /me`.

Important: Muse's secure connection flow does NOT support this scheme
(signed request, three secrets), so these keys cannot be stored as a Muse
connector. Keep them in the OVH account / the VPS deploy script, never in
chat, and never commit them to git.

## VPS access for deployment (separate from the OVH API)

Deploying Rarehaul to the VPS uses SSH, not the OVH API:

1. Add Muse's public key to the VPS user's `~/.ssh/authorized_keys`:
   `ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIObtXJaX/V57uBELoLRrAAPkvcC/uuqOfmBjWiPirb+z hatch`
2. Send Muse the VPS IP address (or hostname) and the SSH username.
3. Muse will verify SSH, inspect the server (OS, Node, Postgres, what is
   already running), and plan the rarehaul.store deployment. Deployment
   happens only after the build is confirmed.
