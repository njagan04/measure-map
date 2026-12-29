import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  devIndicators: false,
  // lets a production build run beside `next dev` (NEXT_DIST_DIR=.next-build npm run build)
  distDir: process.env.NEXT_DIST_DIR || ".next",

  async redirects() {
    return [{ source: "/dashboards", destination: "/", permanent: false }];  // the home page lists the dashboards
  },
};

export default nextConfig;
