"use client";

import { Button } from "@ecom/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { notifyCartChanged } from "@/lib/cart-client";
import { postJson, type CartView } from "@/lib/checkout-types";

export function AddToCart({ variantId, disabled, maxQty }: { variantId: string | null; disabled: boolean; maxQty: number }) {
  const [qty, setQty] = useState(1);
  const queryClient = useQueryClient();
  const add = useMutation({
    mutationFn: (v: { variantId: string; qty: number }) => postJson<CartView>("/api/cart/items", { ...v, mode: "add" }),
    onSuccess: (view) => {
      queryClient.setQueryData(["cart"], view);
      notifyCartChanged();
    },
  });
  const limit = Math.max(1, Math.min(maxQty, 99));

  return (
    <div className="space-y-3">
      <div className="flex items-end gap-3">
        <label className="text-sm">
          <span className="mb-1 block font-medium">Quantity</span>
          <input
            type="number"
            min={1}
            max={limit}
            value={qty}
            onChange={(e) => { setQty(Math.max(1, Math.min(limit, Math.floor(Number(e.target.value) || 1)))); }}
            className="w-20 rounded-md border border-border bg-background px-2 py-1.5"
            data-testid="qty"
          />
        </label>
        <Button
          type="button"
          disabled={disabled || !variantId || add.isPending}
          onClick={() => { if (variantId) add.mutate({ variantId, qty }); }}
          data-testid="add-to-cart"
        >
          {add.isPending ? "Adding…" : "Add to cart"}
        </Button>
      </div>
      <p className="text-sm" aria-live="polite" data-testid="add-to-cart-status">
        {add.isError && <span className="text-destructive">{add.error.message}</span>}
        {add.isSuccess && (
          <>Added. <Link href="/cart" className="underline">View cart</Link> · <Link href="/checkout" className="underline">Checkout</Link></>
        )}
      </p>
    </div>
  );
}
