import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Every page here is per-user and live (attendance, alerts), so classic
  // request-time rendering is used instead of Cache Components prerendering.
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
