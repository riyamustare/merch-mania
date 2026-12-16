import { getStripeProvider } from "@ecom/server";
import { uuid } from "@ecom/validation";
import type { NextRequest } from "next/server";
import { z } from "zod";
import { apiError, guardPost, rpcErrorResponse } from "@/lib/cart-server";
import type { OrderLookup } from "@/lib/checkout-types";
import { createClient } from "@/lib/supabase";

const body = z.object({ accessToken: uuid });

/**
 * Starts (or resumes) card payment for an unpaid Stripe order. Idempotent: the
 * PaymentIntent is created with key `order-<id>`, so retries and reloads get
 * the same one. The amount always comes from the order, never the browser.
 */
export async function POST(request: NextRequest, { params }: RouteContext<"/api/orders/[id]/payment">) {
  const { id } = await params;
  const guarded = await guardPost(request, "checkout.place", id);
  if (guarded instanceof Response) return guarded;
  const input = body.safeParse(guarded.body);
  if (!uuid.safeParse(id).success || !input.success) return apiError("invalid_request", 400);

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("order_lookup", { p_order_id: id, p_access_token: input.data.accessToken });
  if (error) return rpcErrorResponse(error, "order_lookup");
  const order = data as unknown as OrderLookup | null;
  if (!order) return apiError("order_not_found", 404);
  if (order.payment_provider !== "stripe" || !["pending", "failed", "requires_action"].includes(order.payment_status) || order.status === "cancelled") {
    return Response.json({ status: order.payment_status, orderStatus: order.status }, { status: 409, headers: { "cache-control": "no-store" } });
  }

  const stripe = getStripeProvider();
  if (!stripe) return apiError("payment_unavailable", 503);
  try {
    const session = await stripe.createPayment({
      orderId: order.order_id,
      orderNumber: order.display_number,
      amountCents: order.total_cents,
      currency: order.currency,
      email: order.contact_email ?? undefined,
    });
    // First write wins; a no-op when the PaymentIntent is already attached.
    const attach = await supabase.rpc("checkout_attach_payment", {
      p_order_id: order.order_id, p_access_token: input.data.accessToken, p_provider_ref: session.providerRef,
    });
    if (attach.error) return rpcErrorResponse(attach.error, "checkout_attach_payment");
    return Response.json(
      { clientSecret: session.clientSecret, publishableKey: process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY ?? "", amountCents: order.total_cents, currency: order.currency },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (err) {
    console.error(JSON.stringify({ level: "error", msg: "stripe createPayment failed", orderId: order.order_id, error: String(err) }));
    return apiError("payment_failed", 502);
  }
}
