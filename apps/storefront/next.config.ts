import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Workspace packages ship TypeScript source; Next transpiles them.
  transpilePackages: [
    "@ecommerce/core",
    "@ecommerce/db",
    "@ecommerce/ui",
    "@ecommerce/theme-engine",
    "@ecommerce/payments",
    "@ecommerce/jobs",
    "@ecommerce/importers",
  ],
  // sharp ships a native binding: keep it external so the bundled server
  // chunk resolves it from node_modules at runtime (bundling it breaks
  // the native .node lookup on this VM).
  // pdfkit likewise: its package "browser" field resolves to the browser
  // build when bundled, which crashes at import (URL passed to fs path
  // functions). External keeps the Node build.
  serverExternalPackages: ["sharp", "pdfkit"],
  experimental: {
    // Auth.js v5 route handlers.
    serverActions: { bodySizeLimit: "2mb" },
  },
};

export default nextConfig;
