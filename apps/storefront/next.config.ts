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
  serverExternalPackages: ["sharp"],
  experimental: {
    // Auth.js v5 route handlers.
    serverActions: { bodySizeLimit: "2mb" },
  },
};

export default nextConfig;
