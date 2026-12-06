"use client";
/** Product grid with "Load more" (spec §3.4): 24 per page, default.
 *  The button reveals the next page client-side; the URL keeps the
 *  filters and sort so the page can be shared and reloaded. */
import { useState, type ReactNode } from "react";
import { useT } from "./LocaleProvider";

const PAGE_SIZE = 24;

export default function LoadMoreGrid({ children, total }: { children: ReactNode[]; total: number }) {
  const t = useT();
  const [shown, setShown] = useState(PAGE_SIZE);
  const items = children.slice(0, shown);
  return (
    <div>
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-4 md:gap-6">{items}</div>
      <p className="text-sm text-[var(--color-text-muted)] text-center mt-6" aria-live="polite">
        {t("collection.showing", { shown: Math.min(shown, total), total })}
      </p>
      {shown < total && (
        <div className="text-center mt-4">
          <button type="button" onClick={() => setShown((n) => n + PAGE_SIZE)} className="btn btn--secondary">
            {t("collection.load_more")}
          </button>
        </div>
      )}
    </div>
  );
}
