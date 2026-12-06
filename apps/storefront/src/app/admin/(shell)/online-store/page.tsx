import Link from "next/link";
import ThemesLibrary from "./ThemesLibrary";

/** Online Store — theme library (spec §3A). Server component renders the client library. */
export default function AdminOnlineStorePage() {
  return (
    <div>
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-2xl font-extrabold">Online Store</h1>
          <p className="text-[var(--color-text-muted)] mt-1">Themes, theme editor, code editor, versions and notification templates.</p>
        </div>
        <Link href="/admin/online-store/notifications" className="btn btn--secondary !py-2.5">
          Notification templates
        </Link>
      </div>
      <ThemesLibrary />
    </div>
  );
}
