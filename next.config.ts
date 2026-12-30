import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // POST /api/orders counts PDF pages with pdf.js. Loading it from node_modules
  // (not bundled) lets it find its worker file in the Node runtime.
  serverExternalPackages: ["pdfjs-dist"],
  images: {
    remotePatterns: [],
  },
};

export default nextConfig;
