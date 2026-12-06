import type { MetadataRoute } from "next";

/** robots.txt (spec §3.10): crawl the storefront, keep admin, bag,
 *  checkout and search out of the index. */
export default function robots(): MetadataRoute.Robots {
  const base = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";
  return {
    rules: [
      {
        userAgent: "*",
        allow: "/",
        disallow: ["/admin", "/bag", "/checkout", "/search", "/account", "/api/"],
      },
    ],
    sitemap: `${base}/sitemap.xml`,
  };
}
