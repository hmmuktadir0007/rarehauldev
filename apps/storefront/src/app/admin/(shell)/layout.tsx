import Link from "next/link";
import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { canAccessAdmin } from "@ecommerce/core/rbac";
import UserMenu from "../UserMenu";

/**
 * Admin shell (spec §4.1): sidebar navigation, top bar with global search,
 * notifications bell, user menu. Every admin page is server-side guarded:
 * signed-in staff only, role checked on the server (never only in the UI).
 */
const NAV: Array<{ href: string; label: string; section?: string }> = [
  { href: "/admin", label: "Home" },
  { href: "/admin/orders", label: "Orders" },
  { href: "/admin/products", label: "Products" },
  { href: "/admin/categories", label: "Categories" },
  { href: "/admin/collections", label: "Collections" },
  { href: "/admin/customers", label: "Customers" },
  { href: "/admin/inventory", label: "Inventory" },
  { href: "/admin/discounts", label: "Discounts" },
  { href: "/admin/size-charts", label: "Size Charts" },
  { href: "/admin/imports", label: "Imports" },
  { href: "/admin/imports/sources", label: "Import Sources" },
  { href: "/admin/online-store", label: "Online Store" },
  { href: "/admin/content", label: "Content" },
  { href: "/admin/analytics", label: "Analytics" },
  { href: "/admin/audit", label: "Audit Log" },
  { href: "/admin/settings", label: "Settings" },
];

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const session = await auth();
  if (!session?.user) redirect("/admin/login");
  const role = (session.user as unknown as { role?: string }).role ?? "Read-only";
  if (!canAccessAdmin(role as never)) {
    return (
      <div className="min-h-screen flex items-center justify-center p-6">
        <div className="max-w-md text-center">
          <h1 className="text-2xl font-bold">Access denied</h1>
          <p className="mt-2 text-[var(--color-text-muted)]">Your account does not have access to the admin panel.</p>
          <Link href="/" className="btn mt-6">Back to store</Link>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#F5F5F5] flex">
      <aside className="w-60 bg-[#111] text-white flex flex-col shrink-0">
        <Link href="/admin" className="px-5 py-5 text-xl font-extrabold uppercase tracking-tight">Rarehaul <span className="text-[var(--color-text-muted)] text-sm normal-case font-semibold">Admin</span></Link>
        <nav aria-label="Admin" className="flex-1 px-3 pb-4 space-y-1 text-[15px]">
          {NAV.map((item) => (
            <Link key={item.href} href={item.href} className="block px-3 py-2 rounded hover:bg-white/10">
              {item.label}
            </Link>
          ))}
        </nav>
        <Link href="/" className="px-5 py-4 text-sm text-white/70 border-t border-white/10">← View storefront</Link>
      </aside>
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="bg-white border-b border-[#E5E5E5] px-6 py-3 flex items-center gap-4 sticky top-0 z-30">
          <form action="/admin/products" role="search" className="flex items-center bg-[#F5F5F5] rounded-full px-4 py-2 flex-1 max-w-md">
            <label htmlFor="admin-search" className="sr-only">Search products, orders, customers</label>
            <input id="admin-search" name="search" type="search" placeholder="Search products, orders, customers" className="bg-transparent outline-none flex-1 text-[15px]" />
            <button type="submit" aria-label="Search">⌕</button>
          </form>
          <div className="ml-auto flex items-center gap-4">
            <button type="button" aria-label="Notifications, no new notifications" title="No new notifications" className="text-xl">🔔</button>
            <UserMenu email={session.user.email ?? ""} role={role} />
          </div>
        </header>
        <main className="p-6 max-w-[1200px] w-full mx-auto">{children}</main>
      </div>
    </div>
  );
}
