import { catalogSearchParams, parseListingKey } from "@ecom/validation";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Pagination } from "@/components/catalog/pagination";
import { ProductGrid } from "@/components/catalog/product-card";
import { getStoreInfo, listProducts } from "@/lib/catalog";
import { PLACEHOLDER_SLUG } from "@/lib/site-url";

/*
 * Search results. The public URL stays /search?q=…; proxy.ts rate-limits and
 * rewrites it here with the canonical query string as the key, so each distinct
 * search is rendered once and then served from cache (`search` cache life:
 * a few minutes, plus the `search` tag on catalogue changes).
 */
export const metadata: Metadata = { title: "Search", robots: { index: false, follow: true } };

const SORTS = [
  ["relevance", "Best match"],
  ["newest", "Newest"],
  ["price_asc", "Price: low to high"],
  ["price_desc", "Price: high to low"],
] as const;

export function generateStaticParams() {
  return [{ query: PLACEHOLDER_SLUG }];
}

export default async function SearchResultsPage({ params }: PageProps<"/search/r/[query]">) {
  const { query: key } = await params;
  const query = key === PLACEHOLDER_SLUG ? null : parseListingKey(key);
  if (!query?.query) notFound();

  const [list, store] = await Promise.all([listProducts(query, null), getStoreInfo()]);
  const total = list?.total ?? 0;

  return (
    <main className="mx-auto max-w-6xl px-4 py-8">
      <h1 className="mb-6 text-2xl font-semibold">Search</h1>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3 text-sm">
        <p role="status" data-testid="result-count">
          {total} {total === 1 ? "result" : "results"} for <strong>&ldquo;{query.query}&rdquo;</strong>
          {list?.fuzzy && total > 0 && <span className="text-muted-foreground"> (showing close matches)</span>}
        </p>
        {/* Plain links: the public URL is rewritten by proxy.ts (see Pagination). */}
        <nav aria-label="Sort results" className="flex gap-3">
          {SORTS.map(([value, label]) => (
            <a
              key={value}
              href={`/search?${catalogSearchParams(query, { sort: value, page: 1 }).toString()}`}
              aria-current={query.sort === value ? "true" : undefined}
              className={query.sort === value ? "font-semibold underline" : "hover:underline"}
            >
              {label}
            </a>
          ))}
        </nav>
      </div>
      {list && list.items.length > 0 ? (
        <>
          <ProductGrid items={list.items} currency={store.currency} />
          <Pagination basePath="/search" query={query} total={total} />
        </>
      ) : (
        <p className="py-12 text-center text-muted-foreground">No products found. Try a different word or check the spelling.</p>
      )}
    </main>
  );
}
