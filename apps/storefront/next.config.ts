import type { NextConfig } from "next";

const securityHeaders = [
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(self)" },
];

const config: NextConfig = {
  env: { APP_NAME: "storefront" },
  poweredByHeader: false,
  transpilePackages: ["@ecom/core", "@ecom/db", "@ecom/ui", "@ecom/validation"],

  // Cache Components: pages are prerendered shells + `use cache` data tagged
  // per product/category, refreshed on demand by /api/revalidate.
  cacheComponents: true,
  partialPrefetching: true,
  cacheLife: {
    // Catalog data changes via tags; the time-based revalidate is only a safety
    // net in case a revalidation message is ever lost.
    catalog: { stale: 300, revalidate: 3600, expire: 60 * 60 * 24 * 7 },
    // Search result sets drift as products change; keep them short-lived.
    search: { stale: 60, revalidate: 300, expire: 3600 },
  },

  // On-demand ISR pages (products, categories, filter and search keys) live in
  // a bounded in-memory LRU rather than on disk: search keys are unbounded, so
  // disk entries would grow forever. Evicted pages are simply re-rendered.
  // Several instances: use a shared cacheHandler (e.g. Redis) so tag
  // revalidation reaches all of them; see docs/decisions.md.
  cacheMaxMemorySize: 256 * 1024 * 1024,
  experimental: { isrFlushToDisk: false },

  images: {
    // Product images come from Supabase Storage: resized there (image
    // transformations) and served by its CDN, not by this server.
    loader: "custom",
    loaderFile: "./lib/image-loader.ts",
    deviceSizes: [360, 640, 828, 1080, 1200],
    imageSizes: [96, 160, 256, 384],
  },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default config;
