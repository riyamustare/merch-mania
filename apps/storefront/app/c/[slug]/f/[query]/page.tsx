import { parseListingKey } from "@ecom/validation";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { CategoryListing } from "@/components/catalog/listing";
import { getCategory } from "@/lib/catalog";
import { PLACEHOLDER_SLUG } from "@/lib/site-url";
import { CategoryHeader } from "../../category-header";

/*
 * Filtered / sorted / paginated category view. The public URL stays
 * /c/<slug>?…; proxy.ts rewrites it here with the canonical query string as
 * the key. Like the default view it is generated on first visit and cached
 * (in-process and by the CDN) until the category's tag is revalidated.
 */
export function generateStaticParams() {
  return [{ slug: PLACEHOLDER_SLUG, query: PLACEHOLDER_SLUG }];
}

async function resolve(params: PageProps<"/c/[slug]/f/[query]">["params"]) {
  const { slug, query: key } = await params;
  if (slug === PLACEHOLDER_SLUG) return null;
  const query = parseListingKey(key, { categorySlug: slug });
  if (!query) return null;
  const found = await getCategory(slug);
  return found ? { ...found, query } : null;
}

export async function generateMetadata({ params }: PageProps<"/c/[slug]/f/[query]">): Promise<Metadata> {
  const found = await resolve(params);
  if (!found) return { title: "Not found" };
  // Filter combinations aren't indexed: they all point at the category page.
  return { title: found.category.name, alternates: { canonical: `/c/${found.category.slug}` }, robots: { index: false, follow: true } };
}

export default async function FilteredCategoryPage({ params }: PageProps<"/c/[slug]/f/[query]">) {
  const found = await resolve(params);
  if (!found) notFound();

  return (
    <main className="mx-auto max-w-6xl px-4 py-8">
      <CategoryHeader category={found.category} parent={found.parent} subcategories={found.children} />
      <CategoryListing category={found.category} query={found.query} />
    </main>
  );
}
