import { placeOrderInput, placeOrderRpcArgs } from "@ecom/validation";
import type { NextRequest } from "next/server";
import { apiError, guardPost, readCartToken, rpcErrorResponse, syncCartCookies } from "@/lib/cart-server";
import type { OrderResult } from "@/lib/checkout-types";
import { createClient } from "@/lib/supabase";

/**
 * Places the order in one database transaction (stock, slot, discounts,
 * totals). Safe to retry: the client sends the same idempotency key, and a
 * replay returns the original order. Card payment starts on the pay page.
 */
export async function POST(request: NextRequest) {
  const token = await readCartToken();
  const guarded = await guardPost(request, "checkout.place", token);
  if (guarded instanceof Response) return guarded;
  const input = placeOrderInput.safeParse(guarded.body);
  if (!input.success) return apiError("invalid_request", 400, { issues: input.error.issues.map((i) => i.path.join(".")) });

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("place_order", placeOrderRpcArgs(input.data, token));
  if (error) return rpcErrorResponse(error, "place_order");
  const order = data as unknown as OrderResult;
  // The cart is empty now (or was already, on a replay).
  await syncCartCookies({ token, item_count: 0 });
  return Response.json(order, { status: order.replayed ? 200 : 201, headers: { "cache-control": "no-store" } });
}
