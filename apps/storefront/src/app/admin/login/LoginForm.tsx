"use client";
import { useState } from "react";
import { signIn } from "next-auth/react";
import { useRouter } from "next/navigation";

export default function LoginForm({ googleEnabled }: { googleEnabled: boolean }) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    const result = await signIn("credentials", { email, password, redirect: false });
    setLoading(false);
    if (result?.error) {
      setError("Incorrect email or password. Please try again.");
      return;
    }
    router.push("/admin");
    router.refresh();
  };

  return (
    <form onSubmit={submit} className="mt-6 space-y-4">
      <div>
        <label htmlFor="login-email" className="font-semibold text-sm">Email</label>
        <input id="login-email" type="email" autoComplete="email" required value={email}
          onChange={(e) => setEmail(e.target.value)}
          className="mt-1 w-full border border-[#E5E5E5] rounded px-3 py-2" />
      </div>
      <div>
        <label htmlFor="login-password" className="font-semibold text-sm">Password</label>
        <input id="login-password" type="password" autoComplete="current-password" required value={password}
          onChange={(e) => setPassword(e.target.value)}
          className="mt-1 w-full border border-[#E5E5E5] rounded px-3 py-2" />
      </div>
      {error && <p role="alert" className="text-sm text-[#D30005]">{error}</p>}
      <button type="submit" className="btn w-full" disabled={loading}>
        {loading ? "Signing in…" : "Sign in"}
      </button>
      {googleEnabled && (
        <button type="button" className="btn btn--secondary w-full" onClick={() => signIn("google", { callbackUrl: "/admin" })}>
          Sign in with Google
        </button>
      )}
    </form>
  );
}
