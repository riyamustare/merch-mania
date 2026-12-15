import { formatMoney } from "@ecom/core";
import { Button } from "@ecom/ui";
import type { CatalogFacets, CatalogQuery } from "@ecom/validation";
import { AutoSubmit } from "./auto-submit";

const OPTION_LABELS: Record<string, string> = { size: "Size", color: "Colour" };

/**
 * Filters + sort as a plain GET form: works without JavaScript and produces
 * shareable, crawlable URLs. AutoSubmit applies changes instantly when JS runs.
 */
export function Filters({ basePath, query, facets, currency }: { basePath: string; query: CatalogQuery; facets: CatalogFacets; currency: string }) {
  const priceHint =
    facets.price_min_cents !== null && facets.price_max_cents !== null
      ? `${formatMoney(facets.price_min_cents, currency)} – ${formatMoney(facets.price_max_cents, currency)}`
      : null;

  return (
    <form action={basePath} method="get" className="space-y-6 text-sm" aria-label="Filter products" id="filters">
      <AutoSubmit />
      <div>
        <label htmlFor="sort" className="mb-1 block font-medium">Sort by</label>
        <select id="sort" name="sort" defaultValue={query.sort} className="h-9 w-full rounded-md border border-border bg-background px-2">
          <option value="newest">Newest</option>
          <option value="price_asc">Price: low to high</option>
          <option value="price_desc">Price: high to low</option>
          <option value="title">Name</option>
        </select>
      </div>

      <label className="flex items-center gap-2">
        <input type="checkbox" name="in_stock" value="1" defaultChecked={query.inStock} className="size-4" />
        In stock only
      </label>

      <fieldset>
        <legend className="mb-1 font-medium">Price</legend>
        <div className="flex items-center gap-2">
          <input aria-label="Minimum price" name="min" type="number" min={0} step="1" inputMode="numeric" placeholder="Min"
            defaultValue={query.priceMinCents === null ? "" : query.priceMinCents / 100}
            className="h-9 w-full rounded-md border border-border bg-background px-2" />
          <span aria-hidden>–</span>
          <input aria-label="Maximum price" name="max" type="number" min={0} step="1" inputMode="numeric" placeholder="Max"
            defaultValue={query.priceMaxCents === null ? "" : query.priceMaxCents / 100}
            className="h-9 w-full rounded-md border border-border bg-background px-2" />
        </div>
        {priceHint && <p className="mt-1 text-xs text-muted-foreground">{priceHint}</p>}
      </fieldset>

      {Object.entries(facets.options).map(([key, values]) => (
        <fieldset key={key}>
          <legend className="mb-1 font-medium">{OPTION_LABELS[key] ?? key}</legend>
          <ul className="flex flex-wrap gap-2">
            {values.map((v) => (
              <li key={v.value}>
                <label className="flex items-center gap-1.5 rounded-md border border-border px-2 py-1 has-checked:border-primary has-checked:bg-muted">
                  <input type="checkbox" name={key} value={v.value} defaultChecked={query.options[key]?.includes(v.value) ?? false} className="size-3.5" />
                  {v.value} <span className="text-xs text-muted-foreground">({v.count})</span>
                </label>
              </li>
            ))}
          </ul>
        </fieldset>
      ))}

      {facets.brands.length > 0 && (
        <fieldset>
          <legend className="mb-1 font-medium">Brand</legend>
          <ul className="max-h-56 space-y-1 overflow-y-auto pr-1">
            {facets.brands.map((b) => (
              <li key={b.value}>
                <label className="flex items-center gap-2">
                  <input type="checkbox" name="brand" value={b.value} defaultChecked={query.brands.includes(b.value)} className="size-4" />
                  {b.value} <span className="text-xs text-muted-foreground">({b.count})</span>
                </label>
              </li>
            ))}
          </ul>
        </fieldset>
      )}

      <div className="flex gap-2">
        <Button type="submit" size="sm">Apply</Button>
        <a href={basePath} className="inline-flex h-9 items-center rounded-md px-3 hover:bg-muted">Clear</a>
      </div>
    </form>
  );
}
