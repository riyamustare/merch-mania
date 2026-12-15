import { discountPercent, formatMoney, priceLabel } from "@ecom/core";
import type { ProductCard as ProductCardData } from "@ecom/validation";
import Image from "next/image";
import Link from "next/link";

export function ProductCard({ product, currency, priority = false }: { product: ProductCardData; currency: string; priority?: boolean }) {
  const fmt = (c: number) => formatMoney(c, currency);
  const price = priceLabel({ minCents: product.price_min_cents, maxCents: product.price_max_cents }, fmt);
  const off = product.price_min_cents === null ? null : discountPercent(product.price_min_cents, product.compare_at_cents);

  return (
    <article className="group relative flex flex-col gap-2" data-testid="product-card">
      <div className="relative aspect-square overflow-hidden rounded-md bg-muted">
        {product.image && (
          <Image
            src={product.image.path}
            alt={product.image.alt || product.title}
            fill
            sizes="(min-width: 1024px) 25vw, (min-width: 640px) 33vw, 50vw"
            className="object-cover transition-transform group-hover:scale-105"
            preload={priority}
          />
        )}
        {off !== null && (
          <span className="absolute left-2 top-2 rounded bg-destructive px-1.5 py-0.5 text-xs font-semibold text-destructive-foreground">
            −{off}%
          </span>
        )}
      </div>
      <h3 className="text-sm font-medium leading-snug">
        {/* The whole card is clickable through the stretched link. */}
        <Link href={`/p/${product.slug}`} className="after:absolute after:inset-0 focus-visible:underline">
          {product.title}
        </Link>
      </h3>
      {product.brand && <p className="text-xs text-muted-foreground">{product.brand}</p>}
      <p className="text-sm">
        {price}
        {product.compare_at_cents !== null && off !== null && (
          <s className="ml-2 text-muted-foreground">{fmt(product.compare_at_cents)}</s>
        )}
      </p>
      {!product.in_stock && <p className="text-xs font-medium text-muted-foreground">Out of stock</p>}
    </article>
  );
}

export function ProductGrid({ items, currency, priorityCount = 4 }: { items: ProductCardData[]; currency: string; priorityCount?: number }) {
  return (
    <ul className="grid grid-cols-2 gap-x-4 gap-y-8 sm:grid-cols-3 lg:grid-cols-4" aria-label="Products">
      {items.map((p, i) => (
        <li key={p.id}>
          <ProductCard product={p} currency={currency} priority={i < priorityCount} />
        </li>
      ))}
    </ul>
  );
}
