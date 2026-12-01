import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  devIndicators: false,
  serverExternalPackages: ["pg", "@electric-sql/pglite"],
  experimental: {
    // The persisted dev cache can leave the browser and server on different builds after a
    // restart, and Fast Refresh then reloads the page in a loop.
    turbopackFileSystemCacheForDev: false,
    serverActions: {
      bodySizeLimit: "2mb",
    },
  },
};

export default nextConfig;
