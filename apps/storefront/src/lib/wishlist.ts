"use client";
/** Wishlist store (spec §3.5): a list of product handles in localStorage.
 *  The account wishlist page reads the same key. A custom event keeps
 *  every header count in sync across components. */
import { useCallback, useEffect, useState } from "react";

export const WISHLIST_KEY = "rarehaul-wishlist-v1";
export const WISHLIST_EVENT = "rarehaul:wishlist-changed";

export function readWishlist(): string[] {
  try {
    const raw = localStorage.getItem(WISHLIST_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((h): h is string => typeof h === "string") : [];
  } catch {
    return [];
  }
}

export function isWishlisted(handle: string): boolean {
  return readWishlist().includes(handle);
}

export function toggleWishlist(handle: string): boolean {
  const list = readWishlist();
  const next = list.includes(handle) ? list.filter((h) => h !== handle) : [...list, handle];
  try {
    localStorage.setItem(WISHLIST_KEY, JSON.stringify(next));
  } catch { /* storage unavailable: in-memory only */ }
  window.dispatchEvent(new CustomEvent(WISHLIST_EVENT, { detail: { handles: next } }));
  return next.includes(handle);
}

/** Reactive wishlist handles for header counts and buttons. */
export function useWishlist(): { handles: string[]; toggle: (handle: string) => void } {
  const [handles, setHandles] = useState<string[]>([]);
  useEffect(() => {
    setHandles(readWishlist());
    const onChange = (e: Event) => setHandles((e as CustomEvent).detail?.handles ?? readWishlist());
    window.addEventListener(WISHLIST_EVENT, onChange);
    window.addEventListener("storage", onChange);
    return () => {
      window.removeEventListener(WISHLIST_EVENT, onChange);
      window.removeEventListener("storage", onChange);
    };
  }, []);
  const toggle = useCallback((handle: string) => {
    toggleWishlist(handle);
    setHandles(readWishlist());
  }, []);
  return { handles, toggle };
}
