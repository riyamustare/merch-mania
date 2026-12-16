"use client";

import { formatMoney } from "@ecom/core";
import { Button } from "@ecom/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Image from "next/image";
import Link from "next/link";
import { notifyCartChanged } from "@/lib/cart-client";
import { postJson, type CartLine, type CartView } from "@/lib/checkout-types";

async function fetchCart(): Promise<CartView> {
  const res = await fetch("/api/cart", { cache: "no-store" });
  if (!res.ok) throw new Error("Could not load your cart.");
  return (await res.json()) as CartView;
}

export function useCart() {
  return useQuery({ queryKey: ["cart"], queryFn: fetchCart, staleTime: 0 });
}

function lineNote(line: CartLine): string | null {
  if (!line.purchasable) return "No longer available. Remove it to check out.";
  if (line.available < line.qty) return line.available > 0 ? `Only ${String(line.available)} left.` : "Out of stock.";
  return null;
}

export function CartContents() {
  const queryClient = useQueryClient();
  const { data: cart, isPending, isError } = useCart();
  const update = useMutation({
    mutationFn: (v: { variantId: string; qty: number }) => postJson<CartView>("/api/cart/items", { ...v, mode: "set" }),
    onSuccess: (view) => {
      queryClient.setQueryData(["cart"], view);
      notifyCartChanged();
    },
  });

  if (isPending) return <p className="text-muted-foreground">Loading your cart…</p>;
  if (isError) return <p className="text-destructive">We couldn't load your cart. Please refresh the page.</p>;
  if (cart.items.length === 0) {
    return (
      <div className="space-y-4" data-testid="cart-empty">
        <p>Your cart is empty.</p>
        <Link href="/" className="underline">Continue shopping</Link>
      </div>
    );
  }
  const fmt = (c: number) => formatMoney(c, cart.currency);
  const blocked = cart.items.some((l) => lineNote(l) !== null);

  return (
    <div className="grid gap-8 md:grid-cols-[1fr_18rem]">
      <ul className="divide-y divide-border" data-testid="cart-lines">
        {cart.items.map((line) => {
          const note = lineNote(line);
          return (
            <li key={line.variant_id} className="flex gap-4 py-4" data-testid="cart-line">
              <div className="relative size-20 shrink-0 overflow-hidden rounded-md bg-muted">
                {line.image && <Image src={line.image.path} alt={line.image.alt || line.title} fill sizes="80px" className="object-cover" />}
              </div>
              <div className="flex-1 space-y-1">
                <Link href={`/p/${line.slug}`} className="font-medium hover:underline">{line.title}</Link>
                {line.variant_title && <p className="text-sm text-muted-foreground">{line.variant_title}</p>}
                <p className="text-sm">
                  {fmt(line.unit_price_cents)}
                  {line.unit_price_cents < line.list_price_cents && <s className="ml-2 text-muted-foreground">{fmt(line.list_price_cents)}</s>}
                </p>
                {note && <p className="text-sm text-destructive" data-testid="line-problem">{note}</p>}
              </div>
              <div className="flex flex-col items-end gap-2">
                <label className="text-sm">
                  <span className="sr-only">Quantity for {line.title}</span>
                  <select
                    value={line.qty}
                    disabled={update.isPending}
                    onChange={(e) => { update.mutate({ variantId: line.variant_id, qty: Number(e.target.value) }); }}
                    className="rounded-md border border-border bg-background px-2 py-1"
                    data-testid="line-qty"
                  >
                    {Array.from({ length: Math.max(10, line.qty) }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n}</option>)}
                  </select>
                </label>
                <button
                  type="button"
                  className="text-sm text-muted-foreground underline"
                  onClick={() => { update.mutate({ variantId: line.variant_id, qty: 0 }); }}
                  data-testid="line-remove"
                >
                  Remove
                </button>
                <p className="text-sm font-medium">{fmt(line.unit_price_cents * line.qty)}</p>
              </div>
            </li>
          );
        })}
      </ul>
      <aside className="h-fit space-y-4 rounded-md border border-border p-4">
        <p className="flex justify-between"><span>Subtotal</span><span data-testid="cart-subtotal">{fmt(cart.subtotal_cents)}</span></p>
        <p className="text-sm text-muted-foreground">Delivery, discounts and tax are calculated at checkout.</p>
        {update.isError && <p className="text-sm text-destructive" role="alert">{update.error.message}</p>}
        {blocked ? (
          <Button type="button" disabled className="w-full">Fix the items above to check out</Button>
        ) : (
          <Link href="/checkout" className="block rounded-md bg-primary px-4 py-2 text-center text-primary-foreground" data-testid="go-checkout">
            Checkout
          </Link>
        )}
      </aside>
    </div>
  );
}
