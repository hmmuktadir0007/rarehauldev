import { redirect } from "next/navigation";

/** Settings home redirects to the first section (spec §13). */
export default function AdminSettingsPage() {
  redirect("/admin/settings/store");
}
