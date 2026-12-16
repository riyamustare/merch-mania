import { cartUpdateInput } from "@ecom/validation";
import type { NextRequest } from "next/server";
import { apiError, guardPost, readCartToken, rpcErrorResponse, syncCartCookies } from "@/lib/cart-server";
import type { CartView } from "@/lib/checkout-types";
import { createClient } from "@/lib/supabase";

/** Add to cart ({mode:"add"}) or set a line's quantity ({mode:"set"}, 0 removes). */
export async function POST(request: NextRequest) {
  const token = await readCartToken();
  const guarded = await guardPost(request, "cart.write", token);
  if (guarded instanceof Response) return guarded;
  const input = cartUpdateInput.safeParse(guarded.body);
  if (!input.success) return apiError("invalid_request", 400);

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("cart_update", {
    p_variant_id: input.data.variantId,
    p_qty: input.data.qty,
    p_mode: input.data.mode,
    p_cart_token: token ?? undefined,
  });
  if (error) return rpcErrorResponse(error, "cart_update");
  const view = data as unknown as CartView;
  await syncCartCookies(view);
  return Response.json(view, { headers: { "cache-control": "no-store" } });
}
