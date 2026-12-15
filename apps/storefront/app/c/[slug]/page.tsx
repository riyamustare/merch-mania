import { parseCatalogParams } from "@ecom/validation";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { CategoryListing } from "@/components/catalog/listing";
import { getCategory } from "@/lib/catalog";
import { PLACEHOLDER_SLUG } from "@/lib/site-url";
import { CategoryHeader } from "./category-header";

/*
 * Default (unfiltered) category view: fully static, generated on first visit and
 * kept until its `category:<id>` tag is revalidated. URLs with filter/sort/page
 * params are rewritten by proxy.ts to ./f/[query], cached per canonical query.
 */
export function generateStaticParams() {
  return [{ slug: PLACEHOLDER_SLUG }];
}

export async function generateMetadata({ params }: PageProps<"/c/[slug]">): Promise<Metadata> {
  const { slug } = await params;
  const found = slug === PLACEHOLDER_SLUG ? null : await getCategory(slug);
  if (!found) return { title: "Not found" };
  return {
    title: found.category.name,
    description: found.category.description || `Shop ${found.category.name}`,
    alternates: { canonical: `/c/${slug}` },
  };
}

export default async function CategoryPage({ params }: PageProps<"/c/[slug]">) {
  const { slug } = await params;
  if (slug === PLACEHOLDER_SLUG) notFound();
  const found = await getCategory(slug);
  if (!found) notFound();

  return (
    <main className="mx-auto max-w-6xl px-4 py-8">
      <CategoryHeader category={found.category} parent={found.parent} subcategories={found.children} />
      <CategoryListing category={found.category} query={parseCatalogParams({}, { categorySlug: slug })} />
    </main>
  );
}
