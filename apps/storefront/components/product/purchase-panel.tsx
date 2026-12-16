"use client";

import { discountPercent, findVariant, formatMoney, optionAxes, stockLabel } from "@ecom/core";
import { productAvailability, type ProductVariant, type VariantAvailability } from "@ecom/validation";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { AddToCart } from "@/components/cart/add-to-cart";

async function fetchAvailability(productId: string, signal: AbortSignal): Promise<VariantAvailability[]> {
  const res = await fetch(`/api/products/${productId}/availability`, { signal });
  if (!res.ok) throw new Error(`availability ${String(res.status)}`);
  return productAvailability.parse(await res.json());
}

const LABELS: Record<string, string> = { size: "Size", color: "Colour" };

/**
 * Variant selection + live price and stock. The page around it is cached;
 * price and stock come from /api/products/:id/availability so they're never stale.
 */
export function PurchasePanel({ productId, variants, currency }: { productId: string; variants: ProductVariant[]; currency: string }) {
  const axes = optionAxes(variants);
  const [selected, setSelected] = useState<Record<string, string>>(() => ({ ...(variants[0]?.options ?? {}) }));
  const variant = findVariant(variants, selected);

  const { data: live, isError } = useQuery({
    queryKey: ["availability", productId],
    queryFn: ({ signal }) => fetchAvailability(productId, signal),
  });
  const liveVariant = variant ? live?.find((v) => v.id === variant.id) : undefined;

  const price = liveVariant?.price_cents ?? variant?.price_cents ?? null;
  const compareAt = liveVariant ? liveVariant.compare_at_cents : (variant?.compare_at_cents ?? null);
  const off = price === null ? null : discountPercent(price, compareAt);
  const fmt = (c: number) => formatMoney(c, currency);

  return (
    <div className="space-y-6">
      <p className="text-2xl font-semibold" data-testid="price" aria-live="polite">
        {price === null ? "Unavailable" : fmt(price)}
        {off !== null && compareAt !== null && (
          <>
            <s className="ml-3 text-base font-normal text-muted-foreground">{fmt(compareAt)}</s>
            <span className="ml-2 text-base font-normal text-destructive">−{off}%</span>
          </>
        )}
      </p>

      {Object.entries(axes).map(([key, values]) => (
        <fieldset key={key}>
          <legend className="mb-2 text-sm font-medium">
            {LABELS[key] ?? key}: <span className="font-normal">{selected[key]}</span>
          </legend>
          <div className="flex flex-wrap gap-2">
            {values.map((value) => {
              const exists = findVariant(variants, { ...selected, [key]: value }) !== undefined;
              return (
                <label
                  key={value}
                  className={`cursor-pointer rounded-md border px-3 py-1.5 text-sm has-checked:border-primary has-checked:bg-muted ${exists ? "border-border" : "border-dashed border-border text-muted-foreground"}`}
                >
                  <input
                    type="radio"
                    name={key}
                    value={value}
                    checked={selected[key] === value}
                    onChange={() => { setSelected((s) => ({ ...s, [key]: value })); }}
                    className="sr-only"
                  />
                  {value}
                </label>
              );
            })}
          </div>
        </fieldset>
      ))}

      <p className="text-sm" data-testid="stock-status" aria-live="polite">
        {!variant
          ? "This combination isn't available."
          : liveVariant
            ? stockLabel(liveVariant.status, liveVariant.left)
            : isError
              ? "Stock information unavailable."
              : "Checking stock…"}
      </p>
      <AddToCart
        variantId={variant?.id ?? null}
        disabled={!variant || liveVariant?.status === "out_of_stock"}
        maxQty={liveVariant?.left ?? 99}
      />
      {variant && <p className="text-xs text-muted-foreground">SKU {variant.sku}</p>}
    </div>
  );
}
