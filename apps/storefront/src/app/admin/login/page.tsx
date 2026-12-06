import { redirect } from "next/navigation";
import { auth, googleSignInEnabled } from "@/lib/auth";
import LoginForm from "./LoginForm";

/** Admin sign-in (spec §14): email + password, Argon2id. Google when configured. */
export default async function AdminLoginPage() {
  const session = await auth();
  if (session?.user) redirect("/admin");
  return (
    <div className="min-h-screen bg-[#F5F5F5] flex items-center justify-center p-4">
      <div className="bg-white border border-[#E5E5E5] rounded-lg p-8 w-full max-w-md">
        <h1 className="text-2xl font-extrabold uppercase">Rarehaul Admin</h1>
        <p className="text-[var(--color-text-muted)] text-sm mt-1">Sign in with your staff account.</p>
        <LoginForm googleEnabled={googleSignInEnabled} />
        <p className="text-xs text-[var(--color-text-muted)] mt-6">
          Development seed login: <code>admin@store.local</code> — see README.md.
          Change the seeded password before any real deployment.
        </p>
      </div>
    </div>
  );
}
