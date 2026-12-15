import { formatMoney } from "@ecom/core";
import { createPublicClient } from "@ecom/db/server";

// Phase 1 placeholder. Phase 3 replaces this with ISR + tag revalidation.
export const revalidate = 300;

export default async function HomePage() {
  const supabase = createPublicClient();
  const { data: products } = await supabase
    .from("products")
    .select("id, slug, title, price_min_cents")
    .eq("status", "active")
    .order("created_at", { ascending: false })
    .limit(12);

  return (
    <main className="mx-auto max-w-5xl p-6">
      <h1 className="mb-6 text-2xl font-semibold">New arrivals</h1>
      <ul className="grid grid-cols-2 gap-4 md:grid-cols-4">
        {(products ?? []).map((p) => (
          <li key={p.id} className="rounded-md border border-border p-4">
            <p className="font-medium">{p.title}</p>
            {p.price_min_cents !== null && (
              <p className="text-sm text-muted-foreground">from {formatMoney(p.price_min_cents, "USD")}</p>
            )}
          </li>
        ))}
      </ul>
    </main>
  );
}
