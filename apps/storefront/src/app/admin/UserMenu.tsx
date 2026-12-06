"use client";
import { useState } from "react";
import { signOut } from "next-auth/react";

export default function UserMenu({ email, role }: { email: string; role: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative">
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-haspopup="true" className="flex items-center gap-2">
        <span className="w-8 h-8 rounded-full bg-[#111] text-white flex items-center justify-center font-bold" aria-hidden="true">
          {email.charAt(0).toUpperCase()}
        </span>
        <span className="hidden md:block text-sm text-left">
          <span className="block font-semibold leading-tight">{email}</span>
          <span className="block text-[var(--color-text-muted)] leading-tight">{role}</span>
        </span>
      </button>
      {open && (
        <div className="absolute right-0 mt-2 w-56 bg-white border border-[#E5E5E5] shadow-lg rounded p-2 z-50">
          <p className="px-3 py-2 text-sm"><strong>{email}</strong><br /><span className="text-[var(--color-text-muted)]">{role}</span></p>
          <button type="button" onClick={() => signOut({ callbackUrl: "/" })} className="w-full text-left px-3 py-2 text-sm hover:bg-[#F5F5F5] rounded">
            Sign out
          </button>
        </div>
      )}
    </div>
  );
}
