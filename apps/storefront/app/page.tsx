import { parseCatalogParams } from "@ecom/validation";
import Link from "next/link";
import { ProductGrid } from "@/components/catalog/product-card";
import { getCategories, getStoreInfo, listProducts } from "@/lib/catalog";

// Fully static: cached catalog data only, refreshed by the `home` / `categories` tags.
export default async function HomePage() {
  const [store, categories, newest] = await Promise.all([getStoreInfo(), getCategories(), listProducts(parseCatalogParams({}), null)]);
  const top = categories.filter((c) => c.parent_id === null);

  return (
    <main className="mx-auto max-w-6xl space-y-12 px-4 py-8">
      <section className="rounded-lg bg-muted px-6 py-12">
        <h1 className="text-3xl font-semibold">{store.storeName}</h1>
        <p className="mt-2 text-muted-foreground">New arrivals every week across {String(top.length)} departments.</p>
      </section>

      <section aria-labelledby="departments">
        <h2 id="departments" className="mb-4 text-xl font-semibold">Shop by department</h2>
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          {top.map((c) => (
            <li key={c.id}>
              <Link href={`/c/${c.slug}`} className="block rounded-md border border-border px-4 py-6 text-center font-medium hover:bg-muted">
                {c.name}
              </Link>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="new-arrivals">
        <h2 id="new-arrivals" className="mb-4 text-xl font-semibold">New arrivals</h2>
        <ProductGrid items={(newest?.items ?? []).slice(0, 8)} currency={store.currency} />
      </section>
    </main>
  );
}
