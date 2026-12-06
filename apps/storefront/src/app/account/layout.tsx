import { auth } from "@/lib/auth";
import { getLocale } from "@/lib/theme";
import AccountNav from "./AccountNav";

export default async function AccountLayout({ children }: { children: React.ReactNode }) {
  const session = await auth();
  const locale = await getLocale();
  const accountType = (
    session?.user as unknown as { accountType?: string } | undefined
  )?.accountType;
  return (
    <div className="max-w-[1600px] mx-auto px-4 md:px-6 lg:px-12 py-6">
      {session?.user && accountType === "customer" && <AccountNav locale={locale} />}
      {children}
    </div>
  );
}
