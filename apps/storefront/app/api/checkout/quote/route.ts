import { checkoutQuoteInput, quoteRpcArgs } from "@ecom/validation";
import type { NextRequest } from "next/server";
import { apiError, guardPost, readCartToken, rpcErrorResponse, syncCartCookies } from "@/lib/cart-server";
import type { Quote } from "@/lib/checkout-types";
import { createClient } from "@/lib/supabase";

/**
 * Prices the cart for the current checkout choices: delivery options, fees,
 * discounts, tax and total, from the same database function place_order uses.
 */
export async function POST(request: NextRequest) {
  const token = await readCartToken();
  const guarded = await guardPost(request, "checkout.quote", token);
  if (guarded instanceof Response) return guarded;
  const input = checkoutQuoteInput.safeParse(guarded.body);
  if (!input.success) return apiError("invalid_request", 400, { issues: input.error.issues.map((i) => i.path.join(".")) });

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("checkout_quote", quoteRpcArgs(input.data, token));
  if (error) return rpcErrorResponse(error, "checkout_quote");
  const quote = data as unknown as Quote;
  await syncCartCookies(quote);
  return Response.json(quote, { headers: { "cache-control": "no-store" } });
}
