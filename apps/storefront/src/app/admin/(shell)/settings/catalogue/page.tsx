import { hasPermission } from "@ecommerce/core/rbac";
import { getCatalogueSettings } from "@ecommerce/db/settings";
import { auth } from "@/lib/auth";
import { saveCatalogueSettingsAction } from "@/lib/admin-settings";
import { SettingsSectionForm, type SettingsField } from "../SettingsSectionForm";

const FIELDS: SettingsField[] = [
  { name: "defaultVariantLimit", label: "Default variant limit per product", type: "number", min: 1, max: 1000, help: "Spec §5.2: maximum 250 by default, configurable up to 1,000." },
  { name: "maxImagesPerProduct", label: "Maximum images per product", type: "number", min: 1, max: 50 },
  { name: "maxImageSizeMb", label: "Maximum image size (MB)", type: "number", min: 1, max: 50 },
  { name: "allowedFormats", label: "Allowed image formats", type: "multicheck", options: [
    { value: "jpg", label: "JPG" },
    { value: "png", label: "PNG" },
    { value: "webp", label: "WebP" },
    { value: "avif", label: "AVIF" },
  ] },
  { name: "defaultProductStatus", label: "Default product status", type: "select", options: [
    { value: "draft", label: "Draft" },
    { value: "active", label: "Active" },
  ], help: "New products start here; Active still requires at least one image and one active variant." },
  { name: "skuFormat", label: "SKU format", type: "text", help: "The item-code pattern used by the generator, e.g. {STORE}-{TYPE}-{NNNN}." },
  { name: "importOnExisting", label: "When a batch import finds an existing product", type: "select", options: [
    { value: "update", label: "Update it" },
    { value: "skip", label: "Skip it" },
    { value: "fail", label: "Fail the row" },
  ] },
];

export default async function CatalogueSettingsPage() {
  const session = await auth();
  const role = (session?.user as unknown as { role?: string } | undefined)?.role as never;
  const canEdit = hasPermission(role, "settings.edit");
  const settings = await getCatalogueSettings();
  return (
    <div className="bg-white border border-[#E5E5E5] rounded-lg p-5">
      <h2 className="font-bold text-lg">Products &amp; catalogue</h2>
      <p className="text-sm text-[var(--color-text-muted)] mt-1">Defaults for new products, images and batch imports.</p>
      <div className="mt-4">
        <SettingsSectionForm fields={FIELDS} initial={settings as unknown as Record<string, unknown>} save={saveCatalogueSettingsAction} disabled={!canEdit} />
      </div>
    </div>
  );
}
