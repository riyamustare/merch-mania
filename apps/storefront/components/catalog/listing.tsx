import { hasFilters, type CatalogQuery } from "@ecom/validation";
import { getFacets, getStoreInfo, listProducts, type Category } from "@/lib/catalog";
import { Filters } from "./filters";
import { Pagination } from "./pagination";
import { ProductGrid } from "./product-card";

/** Category listing body: shared by the default and the filtered category views. */
export async function CategoryListing({ category, query }: { category: Category; query: CatalogQuery }) {
  const basePath = `/c/${category.slug}`;
  const [list, facets, store] = await Promise.all([
    listProducts(query, category.id),
    getFacets(category.slug, category.id),
    getStoreInfo(),
  ]);

  return (
    <div className="grid gap-8 md:grid-cols-[14rem_1fr]">
      <aside>{facets && <Filters basePath={basePath} query={query} facets={facets} currency={store.currency} />}</aside>
      <section aria-labelledby="results-heading">
        <h2 id="results-heading" className="sr-only">Products</h2>
        <p className="mb-4 text-sm text-muted-foreground" role="status" data-testid="result-count">
          {list?.total ?? 0} {list?.total === 1 ? "product" : "products"}
        </p>
        {list && list.items.length > 0 ? (
          <>
            <ProductGrid items={list.items} currency={store.currency} />
            <Pagination basePath={basePath} query={query} total={list.total} />
          </>
        ) : (
          <p className="py-12 text-center text-muted-foreground">
            {hasFilters(query) ? "No products match these filters." : "No products in this category yet."}
          </p>
        )}
      </section>
    </div>
  );
}

export function ListingSkeleton() {
  return (
    <div className="grid gap-8 md:grid-cols-[14rem_1fr]" aria-busy="true" aria-label="Loading products">
      <div className="hidden h-96 rounded-md bg-muted md:block" />
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
        {Array.from({ length: 8 }, (_, i) => (
          <div key={i} className="aspect-square rounded-md bg-muted" />
        ))}
      </div>
    </div>
  );
}
