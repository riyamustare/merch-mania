import { readCartToken, rpcErrorResponse, syncCartCookies } from "@/lib/cart-server";
import type { CartView } from "@/lib/checkout-types";
import { createClient } from "@/lib/supabase";

/** The shopper's cart with live prices and stock. Never cached. */
export async function GET() {
  const supabase = await createClient();
  const token = await readCartToken();
  const { data, error } = await supabase.rpc("cart_view", { p_cart_token: token ?? undefined });
  if (error) return rpcErrorResponse(error, "cart_view");
  const view = data as unknown as CartView;
  await syncCartCookies(view);
  return Response.json(view, { headers: { "cache-control": "no-store" } });
}
