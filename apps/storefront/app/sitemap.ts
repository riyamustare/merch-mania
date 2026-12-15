import type { MetadataRoute } from "next";
import { getSitemapEntries } from "@/lib/catalog";
import { SITE_URL } from "@/lib/site-url";

// One file is fine up to 50,000 URLs; split with generateSitemaps beyond that.
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const { products, categories } = await getSitemapEntries();
  return [
    { url: `${SITE_URL}/`, changeFrequency: "daily", priority: 1 },
    ...categories.map((c) => ({ url: `${SITE_URL}/c/${c.slug}`, lastModified: c.updated_at, changeFrequency: "daily" as const, priority: 0.8 })),
    ...products.map((p) => ({ url: `${SITE_URL}/p/${p.slug}`, lastModified: p.updated_at, changeFrequency: "weekly" as const, priority: 0.6 })),
  ];
}
