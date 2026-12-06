import Link from "next/link";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { t } from "@/lib/i18n";
import {
  CustomerValidationError,
  addAddress,
  deleteAddress,
  getCustomerById,
  listAddresses,
  setDefaultAddress,
  updateAddress,
  type AddressInput,
} from "@/lib/customers";
import { requireAccount } from "@/lib/account-guard";
import { StaffAccountNote } from "../AccountNav";

const FIELD_LABELS: Array<{ name: keyof AddressInput; label: string; required: boolean }> = [
  { name: "label", label: "Label (e.g. Home, Office)", required: true },
  { name: "fullName", label: "Full name", required: true },
  { name: "phone", label: "Phone", required: true },
  { name: "addressLine", label: "Address line", required: true },
  { name: "area", label: "Area", required: false },
  { name: "district", label: "District", required: true },
  { name: "division", label: "Division", required: true },
  { name: "postcode", label: "Postcode", required: false },
];

function inputClass(): string {
  return "mt-1 w-full border border-[#E5E5E5] rounded px-3 py-2";
}

function parseAddressForm(formData: FormData): AddressInput {
  const out: Record<string, string> = {};
  for (const f of FIELD_LABELS) out[f.name] = String(formData.get(f.name) ?? "").trim();
  return out as unknown as AddressInput;
}

/** Saved addresses: add / edit / delete / set default. */
export default async function AddressesPage({
  searchParams,
}: {
  searchParams: Promise<{ edit?: string; saved?: string; deleted?: string; error?: string }>;
}) {
  const params = await searchParams;
  const account = await requireAccount();
  if (account.accountType === "staff") {
    return <StaffAccountNote locale={account.locale} />;
  }
  const customer = await getCustomerById(account.id);
  const addresses = customer ? listAddresses(customer) : [];
  const editing = params.edit ? addresses.find((a) => a.id === params.edit) : undefined;

  async function addAction(formData: FormData) {
    "use server";
    const session = await requireAccount();
    try {
      await addAddress(session.id, parseAddressForm(formData));
    } catch (error) {
      if (error instanceof CustomerValidationError) {
        redirect(`/account/addresses?error=${error.code}`);
      }
      throw error;
    }
    revalidatePath("/account/addresses");
    redirect("/account/addresses?saved=1");
  }

  async function updateAction(formData: FormData) {
    "use server";
    const session = await requireAccount();
    const addressId = String(formData.get("addressId") ?? "");
    try {
      await updateAddress(session.id, addressId, parseAddressForm(formData));
    } catch (error) {
      if (error instanceof CustomerValidationError) {
        redirect(`/account/addresses?error=${error.code}`);
      }
      throw error;
    }
    revalidatePath("/account/addresses");
    redirect("/account/addresses?saved=1");
  }

  async function deleteAction(formData: FormData) {
    "use server";
    const session = await requireAccount();
    await deleteAddress(session.id, String(formData.get("addressId") ?? ""));
    revalidatePath("/account/addresses");
    redirect("/account/addresses?deleted=1");
  }

  async function setDefaultAction(formData: FormData) {
    "use server";
    const session = await requireAccount();
    await setDefaultAddress(session.id, String(formData.get("addressId") ?? ""));
    revalidatePath("/account/addresses");
  }

  const formFields = (defaults?: Partial<AddressInput>) => (
    <>
      {FIELD_LABELS.map((f) => (
        <div key={f.name}>
          <label htmlFor={`addr-${f.name}`} className="font-semibold text-sm">
            {f.label}
            {f.required ? " *" : ""}
          </label>
          <input
            id={`addr-${f.name}`}
            name={f.name}
            type={f.name === "phone" ? "tel" : "text"}
            required={f.required}
            defaultValue={String(defaults?.[f.name] ?? "")}
            className={inputClass()}
          />
        </div>
      ))}
    </>
  );

  return (
    <div>
      <h1 className="text-3xl font-extrabold uppercase">{t(account.locale, "account.addresses")}</h1>
      {params.saved === "1" && (
        <p role="status" className="mt-4 text-[#007D48]">
          {t(account.locale, "account.address_saved")}
        </p>
      )}
      {params.deleted === "1" && (
        <p role="status" className="mt-4 text-[#007D48]">
          {t(account.locale, "account.address_deleted")}
        </p>
      )}
      {params.error && (
        <p role="alert" className="mt-4 text-sm text-[#D30005]">
          {params.error === "invalid_phone"
            ? "Please enter a valid Bangladesh phone number."
            : "Please fill in all required address fields."}
        </p>
      )}

      {addresses.length === 0 ? (
        <p className="mt-4 text-[var(--color-text-muted)]">{t(account.locale, "account.no_addresses")}</p>
      ) : (
        <ul className="mt-6 space-y-3 max-w-3xl">
          {addresses.map((a) => (
            <li key={a.id} className="border border-[#E5E5E5] rounded px-4 py-3">
              <p className="font-bold">
                {a.label}{" "}
                {a.isDefault && (
                  <span className="text-xs font-bold uppercase bg-[#F5F5F5] px-2 py-1 rounded">
                    {t(account.locale, "account.default_address")}
                  </span>
                )}
              </p>
              <address className="not-italic text-sm text-[var(--color-text-muted)] mt-1">
                {[a.fullName, a.addressLine, a.area, a.district, a.division, a.postcode]
                  .filter(Boolean)
                  .join(", ")}
                <br />
                {a.phone}
              </address>
              <div className="mt-3 flex flex-wrap gap-2">
                <Link href={`/account/addresses?edit=${a.id}`} className="btn btn--secondary !py-2 !px-4 text-sm">
                  {t(account.locale, "account.edit")}
                </Link>
                {!a.isDefault && (
                  <form action={setDefaultAction}>
                    <input type="hidden" name="addressId" value={a.id} />
                    <button type="submit" className="btn btn--secondary !py-2 !px-4 text-sm">
                      {t(account.locale, "account.set_default")}
                    </button>
                  </form>
                )}
                <form action={deleteAction}>
                  <input type="hidden" name="addressId" value={a.id} />
                  <button type="submit" className="btn btn--secondary !py-2 !px-4 text-sm">
                    {t(account.locale, "account.delete")}
                  </button>
                </form>
              </div>
            </li>
          ))}
        </ul>
      )}

      {editing ? (
        <section className="mt-8 max-w-md">
          <h2 className="text-xl font-bold">
            {t(account.locale, "account.edit")} — {editing.label}
          </h2>
          <form action={updateAction} className="mt-4 space-y-4">
            <input type="hidden" name="addressId" value={editing.id} />
            {formFields(editing)}
            <div className="flex gap-2">
              <button type="submit" className="btn">
                {t(account.locale, "account.save")}
              </button>
              <Link href="/account/addresses" className="btn btn--secondary">
                {t(account.locale, "account.cancel")}
              </Link>
            </div>
          </form>
        </section>
      ) : (
        <section className="mt-8 max-w-md">
          <h2 className="text-xl font-bold">{t(account.locale, "account.add_address")}</h2>
          <form action={addAction} className="mt-4 space-y-4">
            {formFields()}
            <button type="submit" className="btn">
              {t(account.locale, "account.save")}
            </button>
          </form>
        </section>
      )}
    </div>
  );
}
