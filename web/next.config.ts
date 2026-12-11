import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Dev only: let a phone open the dev server through VS Code port
  // forwarding (*.devtunnels.ms) or the laptop's Wi-Fi address.
  allowedDevOrigins: ["*.devtunnels.ms", "192.168.1.83"],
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
