import type { NextConfig } from "next";
import path from "node:path";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  turbopack: { root: path.resolve(__dirname) },
  // The game UI talks only to the Fly Chess SNN backend (scripts/serve_demo.py).
  async rewrites() {
    const backend = process.env.FLY_CHESS_BACKEND ?? "http://127.0.0.1:8765";
    return [{ source: "/api/fly/:path*", destination: `${backend}/api/:path*` }];
  },
};

export default nextConfig;
