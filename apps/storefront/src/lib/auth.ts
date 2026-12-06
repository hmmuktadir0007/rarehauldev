/**
 * Auth.js (NextAuth v5) — spec §2 / §14.
 * Credentials provider: email + password, Argon2id, minimum 10 chars for
 * staff (Phase 3: customers sign in with the same provider, minimum 8).
 * Google provider: registered only when GOOGLE_CLIENT_ID/SECRET are set
 * (otherwise the button is hidden — Phase 1 stub).
 * JWT sessions; the role travels in the token so RBAC checks can run
 * server-side on every admin page. Users come from Prisma in Phase 2,
 * with the Phase 1 seed users kept as the no-DB fallback (lib/users.ts).
 * Phase 3 adds `accountType` ("staff" | "customer") to the token and
 * session so storefront account pages can tell the two apart.
 * Phase 8 hardening (§14): login rate limiting (5 failures / 15 min per
 * account AND per IP) is enforced in `authorize` before the password is
 * checked, and the JWT expiry is set per account type in the `jwt`
 * callback — 60 minutes for staff, 30 days for customers.
 */
import NextAuth from "next-auth";
import Credentials from "next-auth/providers/credentials";
import Google from "next-auth/providers/google";
import { hkdfSync, randomUUID } from "node:crypto";
import { EncryptJWT } from "jose";
import { clientIpFromHeaders, RATE_LIMIT_MESSAGE } from "@ecommerce/core/rate-limit";
import { CUSTOMER_SESSION_SECONDS, sessionExpiryEpochSeconds } from "@ecommerce/core/session";
import { findUserByEmail } from "./users";
import { loginRateLimiter } from "./login-rate-limit";

const googleConfigured = Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);

export const { handlers, auth, signIn, signOut } = NextAuth({
  // The cookie itself lives 30 days (the longest session); the JWT `exp`
  // inside it enforces the per-account-type limit (60 min staff, 30 days
  // customer) — see the custom `jwt.encode` below. A lingering staff
  // cookie is harmless once its token has expired.
  session: { strategy: "jwt", maxAge: CUSTOMER_SESSION_SECONDS },
  trustHost: true,
  jwt: {
    /**
     * Custom encode — the stock Auth.js encode always sets `exp` from the
     * global maxAge, which would give customers the staff 60-minute
     * lifetime too. This mirrors @auth/core's encode exactly (HKDF-derived
     * A256GCM key, `Auth.js Generated Encryption Key (<salt>)` info string)
     * except that a `token.exp` set by the `jwt` callback is honoured.
     * Decode stays stock, so previously issued tokens keep working.
     */
    async encode({ token, secret, maxAge, salt }) {
      const encryptionKey = new Uint8Array(
        hkdfSync(
          "sha256",
          secret as string,
          salt,
          `Auth.js Generated Encryption Key (${salt})`,
          32,
        ),
      );
      const exp =
        typeof token?.exp === "number"
          ? token.exp
          : Math.floor(Date.now() / 1000) + (maxAge ?? CUSTOMER_SESSION_SECONDS);
      return await new EncryptJWT(token ?? {})
        .setProtectedHeader({ alg: "dir", enc: "A256GCM" })
        .setIssuedAt()
        .setExpirationTime(exp)
        .setJti(randomUUID())
        .encrypt(encryptionKey);
    },
  },
  providers: [
    Credentials({
      name: "Email and password",
      credentials: {
        email: { label: "Email", type: "email" },
        password: { label: "Password", type: "password" },
      },
      async authorize(credentials, req) {
        const email = String(credentials?.email ?? "").trim().toLowerCase();
        const password = String(credentials?.password ?? "");
        if (!email || !password) return null;
        // Rate limit BEFORE the password check, so the limit cannot be
        // probed and a correct password does not help once blocked. The
        // IP comes from X-Forwarded-For (first hop) when the app sits
        // behind a trusted reverse proxy, else the direct peer.
        const ip = req?.headers ? clientIpFromHeaders(req.headers as unknown as { get(name: string): string | null }) : "unknown";
        const attempt = { account: email, ip };
        if (loginRateLimiter.isBlocked(attempt)) {
          // Thrown, not returned-null: Auth.js surfaces it as an error
          // page instead of a plain "wrong password", so the lockout is
          // distinguishable from a bad password.
          throw new Error(RATE_LIMIT_MESSAGE);
        }
        const user = await findUserByEmail(email); // DB users first, seed users as fallback
        if (!user || !user.passwordHash) {
          loginRateLimiter.recordFailure(attempt);
          return null;
        }
        // Dynamic import: keeps argon2 (native) out of the Edge middleware bundle.
        const { verifyPassword } = await import("@ecommerce/core/password");
        const ok = await verifyPassword(user.passwordHash, password);
        if (!ok) {
          loginRateLimiter.recordFailure(attempt);
          return null;
        }
        loginRateLimiter.recordSuccess(attempt);
        return {
          id: user.id,
          email: user.email,
          name: user.name,
          role: user.role,
          accountType: user.accountType,
        } as never;
      },
    }),
    ...(googleConfigured
      ? [Google({ clientId: process.env.GOOGLE_CLIENT_ID!, clientSecret: process.env.GOOGLE_CLIENT_SECRET! })]
      : []),
  ],
  callbacks: {
    async jwt({ token, user }) {
      if (user) {
        token.role = (user as unknown as { role?: string }).role ?? "Read-only";
        token.userId = user.id;
        token.accountType =
          (user as unknown as { accountType?: string }).accountType ?? "staff";
        // Per-account-type session expiry (§14): 60 min staff, 30 days
        // customer. The stock Auth.js encode overwrites `token.exp` from
        // the global maxAge, so the custom `jwt.encode` below is what
        // actually honours this value (verified by scripts/e2e-hardening.mjs).
        token.exp = sessionExpiryEpochSeconds(token.accountType as string);
      }
      return token;
    },
    async session({ session, token }) {
      (session.user as unknown as Record<string, unknown>).role = token.role;
      (session.user as unknown as Record<string, unknown>).id = token.userId;
      (session.user as unknown as Record<string, unknown>).accountType =
        token.accountType ?? "staff";
      return session;
    },
  },
  pages: { signIn: "/admin/login" },
});

export const googleSignInEnabled = googleConfigured;
