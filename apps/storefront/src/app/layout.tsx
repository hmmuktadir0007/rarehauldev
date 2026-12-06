import type { Metadata } from "next";
import type { CSSProperties } from "react";
import Script from "next/script";
import "./globals.css";
import { BagProvider } from "@/components/BagProvider";
import SiteHeader, { type NavCategory } from "@/components/SiteHeader";
import SiteFooter from "@/components/SiteFooter";
import BagDrawer from "@/components/BagDrawer";
import { LocaleProvider } from "@/components/LocaleProvider";
import { auth } from "@/lib/auth";
import { getActiveProducts, getCategories } from "@/lib/catalog-server";
import { getLocale, getThemeSettings } from "@/lib/theme";
import { liveThemeCssVarsRecord, settingsFromFiles, themeFilesForRequest } from "@/lib/theme-render";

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
  // Phase 3A: CSS variables + announcement copy come from the LIVE theme's
  // settings (Postgres), falling back to the repo theme files. Changing
  // the primary colour in the theme editor and publishing it therefore
  // recolours the whole site, including the React shell.
  const { files } = await themeFilesForRequest();
  const liveSettings = settingsFromFiles(files) as {
    announcement_text?: string;
    announcement_dismissible?: boolean;
  };
  const settings = {
    announcement_text: String(liveSettings.announcement_text ?? getThemeSettings().announcement_text),
    announcement_dismissible: Boolean(liveSettings.announcement_dismissible ?? getThemeSettings().announcement_dismissible),
  };
  const cssVars = await liveThemeCssVarsRecord();
  const signedIn = Boolean(session?.user);
  return (
    <html lang={locale}>
      <body style={cssVars as unknown as CSSProperties}>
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
            {/* Theme JS (assets/theme.js from the live theme) runs the
                section inits registered by the theme — e.g. the size guide
                modal's unit toggle and tabs (spec §3A.8, §7.4). */}
            <Script src="/theme-assets/theme.js" strategy="afterInteractive" />
          </BagProvider>
        </LocaleProvider>
      </body>
    </html>
  );
}
