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
  experimental: {
    // Auth.js v5 route handlers.
    serverActions: { bodySizeLimit: "2mb" },
  },
};

export default nextConfig;
