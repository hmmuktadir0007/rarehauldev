import { t } from "@/lib/i18n";
import { requireAccount } from "@/lib/account-guard";
import { StaffAccountNote } from "../AccountNav";
import WishlistClient from "./WishlistClient";

/** Wishlist — products saved in the browser (localStorage). */
export default async function WishlistPage() {
  const account = await requireAccount();
  if (account.accountType === "staff") {
    return <StaffAccountNote locale={account.locale} />;
  }
  return (
    <div>
      <h1 className="text-3xl font-extrabold uppercase">
        {t(account.locale, "account.your_wishlist")}
      </h1>
      <WishlistClient locale={account.locale} />
    </div>
  );
}
