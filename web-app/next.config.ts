import type { NextConfig } from "next";

// Cross-origin isolation is required for the multi-threaded Stockfish build
// (SharedArrayBuffer). Everything is served from localhost, so this is safe.
const isolationHeaders = [
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  { key: "Cross-Origin-Embedder-Policy", value: "require-corp" },
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  async rewrites() {
    const backend = process.env.FLY_CHESS_BACKEND ?? "http://127.0.0.1:8765";
    return [
      {
        source: "/api/fly/:path*",
        destination: `${backend}/api/:path*`,
      },
    ];
  },
  async headers() {
    return [
      { source: "/:path*", headers: isolationHeaders },
      {
        source: "/engine/:file*",
        headers: [
          { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
          { key: "Cache-Control", value: "public, max-age=31536000, immutable" },
        ],
      },
    ];
  },
};

export default nextConfig;
