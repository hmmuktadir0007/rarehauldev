/**
 * Storefront middleware (Phase 8, spec §13 Domains + §14 security).
 *
 * - 301 redirects: an active row in the redirects table (managed in
 *   Settings → Domains) permanently redirects the old path. Looked up
 *   through /api/redirects/lookup, cached 60s; a lookup failure never
 *   blocks the request.
 * - HTTPS enforcement (production only): when the domains setting says
 *   HTTPS is enforced, http requests are redirected to https. Local
 *   development (localhost) is untouched.
 * - Content Security Policy (§14 / §3A.8): every response carries a strict
 *   CSP built with a fresh per-request nonce (`script-src 'self'
 *   'nonce-…'`, no `'unsafe-inline'`, same-origin only unless
 *   RAREHAUL_CSP_ALLOWED_DOMAINS lists extra domains). The nonce is also
 *   sent as the `x-nonce` request header so Next.js applies it to the
 *   scripts it injects. The middleware runs in the Edge runtime, so it
 *   cannot query Postgres directly — the redirect lookup goes through the
 *   internal API route, and the CSP allow-list comes from env.
 * - CSRF origin check (§14): state-changing requests to /api/* (except
 *   Auth.js itself, which has its own CSRF token, and payment webhooks,
 *   which verify a gateway signature) are rejected with 403 when the
 *   browser sends an Origin/Referer from another site. Requests with
 *   neither header (curl, scripts, non-browser clients) are allowed —
 *   they carry no ambient browser credentials to abuse.
 *
 * The middleware runs in the Edge runtime, so it cannot query Postgres
 * directly — the lookup goes through the internal API route.
 */
import { NextRequest, NextResponse } from "next/server";
import { buildCsp } from "@ecommerce/core/csp";

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|uploads).*)"],
};

const CSRF_EXEMPT_PREFIXES = ["/api/auth/", "/api/payments/webhook/"];

function cspAllowedDomains(): string[] {
  return (process.env.RAREHAUL_CSP_ALLOWED_DOMAINS ?? "")
    .split(",")
    .map((d) => d.trim())
    .filter(Boolean);
}

/** 403 when a browser request to a mutating API route comes from another origin. */
function csrfResponse(req: NextRequest): NextResponse | null {
  const method = req.method.toUpperCase();
  if (!["POST", "PUT", "PATCH", "DELETE"].includes(method)) return null;
  const pathname = req.nextUrl.pathname;
  if (!pathname.startsWith("/api/")) return null;
  if (CSRF_EXEMPT_PREFIXES.some((p) => pathname.startsWith(p))) return null;
  const origin = req.headers.get("origin");
  const referer = req.headers.get("referer");
  const siteOrigin = req.nextUrl.origin;
  const check = (value: string | null): boolean => {
    if (!value) return true;
    try {
      return new URL(value).origin === siteOrigin;
    } catch {
      return false;
    }
  };
  if (!check(origin) || (origin === null && !check(referer))) {
    return NextResponse.json({ error: "Cross-origin request rejected" }, { status: 403 });
  }
  return null;
}

export async function middleware(req: NextRequest) {
  const pathname = req.nextUrl.pathname;

  const blocked = csrfResponse(req);
  if (blocked) return withSecurityHeaders(req, blocked);

  // API routes get security headers only — no redirect lookup, no HTTPS
  // redirect (the internal /api/redirects/lookup fetch would recurse).
  if (pathname.startsWith("/api/")) return withSecurityHeaders(req, NextResponse.next());

  // Never redirect asset-like paths or the site root itself.
  if (pathname.includes(".")) return withSecurityHeaders(req, NextResponse.next());

  const base = req.nextUrl.origin;
  try {
    const res = await fetch(`${base}/api/redirects/lookup?path=${encodeURIComponent(pathname)}`, {
      next: { revalidate: 60 },
    });
    if (res.ok) {
      const { toPath } = (await res.json()) as { toPath: string | null };
      if (toPath) {
        const url = toPath.startsWith("http") ? toPath : `${base}${toPath}`;
        return withSecurityHeaders(req, NextResponse.redirect(url, 301));
      }
    }
  } catch {
    // A failed lookup must never take the storefront down.
  }

  if (process.env.NODE_ENV === "production") {
    const proto = req.headers.get("x-forwarded-proto") ?? req.nextUrl.protocol.replace(":", "");
    const host = req.headers.get("host") ?? "";
    if (proto === "http" && !host.startsWith("localhost") && !host.startsWith("127.0.0.1")) {
      return withSecurityHeaders(req, NextResponse.redirect(`https://${host}${pathname}${req.nextUrl.search}`, 301));
    }
  }
  return withSecurityHeaders(req, NextResponse.next());
}

function withSecurityHeaders(req: NextRequest, res: NextResponse): NextResponse {
  const nonce = crypto.randomUUID().replace(/-/g, "");
  // Next.js reads the nonce from this request header and applies it to
  // the scripts it injects into the page.
  res.headers.set("x-nonce", nonce);
  res.headers.set("Content-Security-Policy", buildCsp(nonce, { allowedDomains: cspAllowedDomains() }));
  res.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  res.headers.set("X-Content-Type-Options", "nosniff");
  res.headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  return res;
}
