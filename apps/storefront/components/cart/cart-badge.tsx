"use client";

import Link from "next/link";
import { useCartCount } from "@/lib/cart-client";

export function CartBadge() {
  const count = useCartCount();
  return (
    <Link href="/cart" className="relative text-sm hover:underline" data-testid="cart-link">
      Cart
      <span
        className={`ml-1 inline-flex min-w-5 justify-center rounded-full bg-primary px-1.5 text-xs text-primary-foreground ${count ? "" : "invisible"}`}
        data-testid="cart-count"
        aria-label={`${String(count)} item${count === 1 ? "" : "s"} in cart`}
      >
        {count}
      </span>
    </Link>
  );
}
