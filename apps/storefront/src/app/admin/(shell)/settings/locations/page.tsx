import { hasPermission } from "@ecommerce/core/rbac";
import { listLocations } from "@ecommerce/db/settings";
import { auth } from "@/lib/auth";
import { LocationsManager } from "./LocationsClient";

export default async function LocationsSettingsPage() {
  const session = await auth();
  const role = (session?.user as unknown as { role?: string } | undefined)?.role as never;
  const canEdit = hasPermission(role, "settings.edit");
  const locations = await listLocations();
  return (
    <div className="bg-white border border-[#E5E5E5] rounded-lg p-5">
      <h2 className="font-bold text-lg">Locations</h2>
      <p className="text-sm text-[var(--color-text-muted)] mt-1">
        Stock locations. The default location (“Main Warehouse”) cannot be deactivated, and at least one location
        must stay active. Checkout reserves stock at the default location.
      </p>
      <div className="mt-4">
        <LocationsManager locations={locations} canEdit={canEdit} />
      </div>
    </div>
  );
}
