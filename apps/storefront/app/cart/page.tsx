import type { Metadata } from "next";
import { CartContents } from "@/components/cart/cart-contents";

export const metadata: Metadata = { title: "Your cart", robots: { index: false } };

/** Static shell; the cart itself loads in the browser from /api/cart. */
export default function CartPage() {
  return (
    <main className="mx-auto max-w-4xl p-6">
      <h1 className="mb-6 text-2xl font-semibold">Your cart</h1>
      <CartContents />
    </main>
  );
}
