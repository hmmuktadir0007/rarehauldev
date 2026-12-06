"use client";
/** Mobile filter sheet (spec §3.4): full-screen overlay holding the same
 *  filter panel the desktop sidebar shows. */
import { useEffect, useState, type ReactNode } from "react";
import { useT } from "./LocaleProvider";

export default function FilterSheet({ children, activeCount }: { children: ReactNode; activeCount: number }) {
  const t = useT();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    if (open) {
      document.addEventListener("keydown", onKey);
      document.body.style.overflow = "hidden";
    }
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = "";
    };
  }, [open ]);

  return (
    <div className="lg:hidden">
      <button type="button" onClick={() => setOpen(true)} className="btn btn--secondary !py-2 !px-5" aria-expanded={open}>
        {t("collection.filters")}{activeCount > 0 ? ` (${activeCount})` : ""}
      </button>
      {open && (
        <div className="fixed inset-0 z-50 bg-[var(--color-background)] overflow-y-auto" role="dialog" aria-modal="true" aria-label={t("collection.filters")}>
          <div className="flex items-center justify-between px-4 h-16 border-b border-[var(--color-border)] sticky top-0 bg-[var(--color-background)]">
            <span className="font-bold uppercase">{t("collection.filters")}</span>
            <button type="button" onClick={() => setOpen(false)} aria-label={t("general.close")} className="text-3xl leading-none px-2">×</button>
          </div>
          <div className="px-6 py-6" onClick={(e) => {
            if ((e.target as HTMLElement).closest("a")) setOpen(false);
          }}>
            {children}
          </div>
          <div className="sticky bottom-0 bg-[var(--color-background)] border-t border-[var(--color-border)] p-4">
            <button type="button" onClick={() => setOpen(false)} className="btn w-full">{t("collection.apply")}</button>
          </div>
        </div>
      )}
    </div>
  );
}
