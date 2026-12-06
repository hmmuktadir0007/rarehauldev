import Link from "next/link";

/** Online Store (spec §13): links ONLY — theme changes are never made from settings. */
export default function OnlineStoreSettingsPage() {
  return (
    <div className="bg-white border border-[#E5E5E5] rounded-lg p-5">
      <h2 className="font-bold text-lg">Online Store</h2>
      <p className="text-sm text-[var(--color-text-muted)] mt-1">
        Theme settings, colour schemes, navigation and code are edited in the Online Store area, never from this
        settings page.
      </p>
      <ul className="mt-4 space-y-3 text-[15px]">
        <li>
          <Link href="/admin/online-store/themes" className="underline font-semibold">Themes</Link>
          <span className="text-[var(--color-text-muted)]"> — visual theme editor, code editor, versions and publishing.</span>
        </li>
        <li>
          <Link href="/admin/online-store/notifications" className="underline font-semibold">Notification templates</Link>
          <span className="text-[var(--color-text-muted)]"> — order emails and SMS (Liquid; sending is not connected yet).</span>
        </li>
        <li>
          <Link href="/admin/content" className="underline font-semibold">Content</Link>
          <span className="text-[var(--color-text-muted)]"> — pages, menus and banners.</span>
        </li>
      </ul>
    </div>
  );
}
