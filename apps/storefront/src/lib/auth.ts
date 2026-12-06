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
 */
import NextAuth from "next-auth";
import Credentials from "next-auth/providers/credentials";
import Google from "next-auth/providers/google";
import { findUserByEmail } from "./users";

const googleConfigured = Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);

export const { handlers, auth, signIn, signOut } = NextAuth({
  session: { strategy: "jwt", maxAge: 60 * 60 }, // admin idle timeout 60 min (§14)
  trustHost: true,
  providers: [
    Credentials({
      name: "Email and password",
      credentials: {
        email: { label: "Email", type: "email" },
        password: { label: "Password", type: "password" },
      },
      async authorize(credentials) {
        const email = String(credentials?.email ?? "").trim().toLowerCase();
        const password = String(credentials?.password ?? "");
        if (!email || !password) return null;
        const user = await findUserByEmail(email); // DB users first, seed users as fallback
        if (!user || !user.passwordHash) return null;
        // Dynamic import: keeps argon2 (native) out of the Edge middleware bundle.
        const { verifyPassword } = await import("@ecommerce/core/password");
        const ok = await verifyPassword(user.passwordHash, password);
        if (!ok) return null;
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
