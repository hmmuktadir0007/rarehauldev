import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { t } from "@/lib/i18n";
import {
  CustomerValidationError,
  changeCustomerPassword,
  getCustomerById,
  updateCustomerDetails,
} from "@/lib/customers";
import { requireAccount } from "@/lib/account-guard";
import { StaffAccountNote } from "../AccountNav";

/** Edit name/phone and change password. */
export default async function DetailsPage({
  searchParams,
}: {
  searchParams: Promise<{ msg?: string; error?: string }>;
}) {
  const params = await searchParams;
  const account = await requireAccount();
  if (account.accountType === "staff") {
    return <StaffAccountNote locale={account.locale} />;
  }
  const customer = await getCustomerById(account.id);

  async function updateDetailsAction(formData: FormData) {
    "use server";
    const session = await requireAccount();
    try {
      await updateCustomerDetails(session.id, {
        firstName: String(formData.get("firstName") ?? ""),
        lastName: String(formData.get("lastName") ?? ""),
        phone: String(formData.get("phone") ?? ""),
      });
    } catch (error) {
      if (error instanceof CustomerValidationError) {
        redirect(`/account/details?error=${error.code}`);
      }
      throw error;
    }
    revalidatePath("/account/details");
    redirect("/account/details?msg=updated");
  }

  async function changePasswordAction(formData: FormData) {
    "use server";
    const session = await requireAccount();
    const newPassword = String(formData.get("newPassword") ?? "");
    const confirmPassword = String(formData.get("confirmPassword") ?? "");
    if (newPassword !== confirmPassword) {
      redirect("/account/details?error=password_mismatch");
    }
    try {
      await changeCustomerPassword(
        session.id,
        String(formData.get("currentPassword") ?? ""),
        newPassword
      );
    } catch (error) {
      if (error instanceof CustomerValidationError) {
        redirect(`/account/details?error=${error.code}`);
      }
      throw error;
    }
    revalidatePath("/account/details");
    redirect("/account/details?msg=password_updated");
  }

  const errorText =
    params.error === "password_too_short"
      ? t(account.locale, "account.password_too_short")
      : params.error === "password_mismatch"
        ? t(account.locale, "account.password_mismatch")
        : params.error === "wrong_password"
          ? account.locale === "bn"
            ? "বর্তমান পাসওয়ার্ডটি সঠিক নয়।"
            : "Your current password is incorrect."
          : params.error === "password_same_as_current"
            ? account.locale === "bn"
              ? "নতুন পাসওয়ার্ড বর্তমান পাসওয়ার্ড থেকে আলাদা হতে হবে।"
              : "The new password must be different from the current password."
            : params.error === "invalid_phone"
              ? account.locale === "bn"
                ? "সঠিক বাংলাদেশি ফোন নম্বর দিন।"
                : "Please enter a valid Bangladesh phone number."
              : null;

  return (
    <div>
      <h1 className="text-3xl font-extrabold uppercase">{t(account.locale, "account.details")}</h1>
      {params.msg === "updated" && (
        <p role="status" className="mt-4 text-[#007D48]">
          {t(account.locale, "account.update_success")}
        </p>
      )}
      {params.msg === "password_updated" && (
        <p role="status" className="mt-4 text-[#007D48]">
          {t(account.locale, "account.password_updated")}
        </p>
      )}
      {errorText && (
        <p role="alert" className="mt-4 text-sm text-[#D30005]">
          {errorText}
        </p>
      )}

      <section className="mt-6 max-w-md">
        <h2 className="text-xl font-bold">{t(account.locale, "account.details")}</h2>
        <form action={updateDetailsAction} className="mt-4 space-y-4">
          <div>
            <label htmlFor="details-first-name" className="font-semibold text-sm">
              {t(account.locale, "account.first_name")}
            </label>
            <input
              id="details-first-name"
              name="firstName"
              type="text"
              autoComplete="given-name"
              defaultValue={customer?.firstName ?? ""}
              className="mt-1 w-full border border-[#E5E5E5] rounded px-3 py-2"
            />
          </div>
          <div>
            <label htmlFor="details-last-name" className="font-semibold text-sm">
              {t(account.locale, "account.last_name")}
            </label>
            <input
              id="details-last-name"
              name="lastName"
              type="text"
              autoComplete="family-name"
              defaultValue={customer?.lastName ?? ""}
              className="mt-1 w-full border border-[#E5E5E5] rounded px-3 py-2"
            />
          </div>
          <div>
            <label htmlFor="details-phone" className="font-semibold text-sm">
              {t(account.locale, "account.phone")}
            </label>
            <input
              id="details-phone"
              name="phone"
              type="tel"
              autoComplete="tel"
              defaultValue={customer?.phone ?? ""}
              placeholder="01XXXXXXXXX"
              className="mt-1 w-full border border-[#E5E5E5] rounded px-3 py-2"
            />
          </div>
          <p className="text-sm text-[var(--color-text-muted)]">
            {t(account.locale, "account.email")}: {account.email}
          </p>
          <button type="submit" className="btn">
            {t(account.locale, "account.save")}
          </button>
        </form>
      </section>

      <section className="mt-10 max-w-md">
        <h2 className="text-xl font-bold">{t(account.locale, "account.change_password")}</h2>
        <form action={changePasswordAction} className="mt-4 space-y-4">
          <div>
            <label htmlFor="details-current-password" className="font-semibold text-sm">
              {t(account.locale, "account.current_password")}
            </label>
            <input
              id="details-current-password"
              name="currentPassword"
              type="password"
              autoComplete="current-password"
              required
              className="mt-1 w-full border border-[#E5E5E5] rounded px-3 py-2"
            />
          </div>
          <div>
            <label htmlFor="details-new-password" className="font-semibold text-sm">
              {t(account.locale, "account.new_password")}
            </label>
            <input
              id="details-new-password"
              name="newPassword"
              type="password"
              autoComplete="new-password"
              required
              minLength={8}
              className="mt-1 w-full border border-[#E5E5E5] rounded px-3 py-2"
            />
          </div>
          <div>
            <label htmlFor="details-confirm-password" className="font-semibold text-sm">
              {t(account.locale, "account.confirm_password")}
            </label>
            <input
              id="details-confirm-password"
              name="confirmPassword"
              type="password"
              autoComplete="new-password"
              required
              minLength={8}
              className="mt-1 w-full border border-[#E5E5E5] rounded px-3 py-2"
            />
          </div>
          <button type="submit" className="btn">
            {t(account.locale, "account.change_password")}
          </button>
        </form>
      </section>
    </div>
  );
}
