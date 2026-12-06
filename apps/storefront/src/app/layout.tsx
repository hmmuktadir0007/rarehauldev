import type { Metadata } from "next";
import type { CSSProperties } from "react";
import "./globals.css";
import { BagProvider } from "@/components/BagProvider";
import SiteHeader, { type NavCategory } from "@/components/SiteHeader";
import SiteFooter from "@/components/SiteFooter";
import BagDrawer from "@/components/BagDrawer";
import { LocaleProvider } from "@/components/LocaleProvider";
import { auth } from "@/lib/auth";
import { getActiveProducts, getCategories } from "@/lib/catalog-server";
import { getLocale, getThemeSettings, themeCssVars } from "@/lib/theme";

export const metadata: Metadata = {
  title: "Rarehaul — Shop Men, Women & Kids",
  description: "Rarehaul — quality apparel for men, women and kids in Bangladesh. Cash on Delivery, easy returns.",
  metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000"),
};

async function buildNav(): Promise<NavCategory[]> {
  const [categories, active] = await Promise.all([getCategories(), getActiveProducts()]);
  const top = categories.filter((c) => !c.parentId);
  return top.map((c) => {
    const children = categories.filter((x) => x.parentId === c.id).map((x) => ({ slug: x.slug, name: x.name }));
    const featured = active
      .filter((p) => p.category === c.slug)
      .slice(0, 2)
      .map((p) => ({ handle: p.handle, title: p.title, image: p.images[0]?.url ?? null, alt: p.images[0]?.altText ?? p.title }));
    return { slug: c.slug, name: c.name, children, featured };
  });
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const [session, nav, locale] = await Promise.all([auth(), buildNav(), getLocale()]);
  const settings = getThemeSettings();
  const signedIn = Boolean(session?.user);
  return (
    <html lang={locale}>
      <body style={themeCssVars() as CSSProperties}>
        <LocaleProvider locale={locale}>
          <BagProvider>
            <SiteHeader
              announcement={settings.announcement_text}
              announcementDismissible={settings.announcement_dismissible}
              categories={nav}
              signedIn={signedIn}
            />
            <main id="main">{children}</main>
            <SiteFooter categories={nav} locale={locale} />
            <BagDrawer />
          </BagProvider>
        </LocaleProvider>
      </body>
    </html>
  );
}
