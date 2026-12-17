/** @type {import('next').NextConfig} */
const config = {
  reactStrictMode: true,
  async rewrites() {
    return [
      // Payment scanner (static app in public/scanner). Its Supabase settings come from env vars.
      { source: "/scanner", destination: "/scanner/index.html" },
      { source: "/scanner/config.js", destination: "/api/scanner-config" },
    ];
  },
  async headers() {
    return [
      { source: "/scanner/service-worker.js", headers: [{ key: "Cache-Control", value: "no-cache" }] },
    ];
  },
};
export default config;
