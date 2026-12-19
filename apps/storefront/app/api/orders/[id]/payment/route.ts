import { getPaymentProvider, isOnlineProvider, paymentPublicKey, type PaymentSession } from "@ecom/server";
import { uuid } from "@ecom/validation";
import type { NextRequest } from "next/server";
import { z } from "zod";
import { apiError, guardPost, rpcErrorResponse } from "@/lib/cart-server";
import type { OrderLookup, PaymentStart } from "@/lib/checkout-types";
import { createClient } from "@/lib/supabase";

const body = z.object({ accessToken: uuid });

/**
 * Starts (or resumes) online payment for an unpaid order, with the gateway the
 * order was placed with (Stripe or Razorpay). Idempotent: an order that already
 * has a gateway payment reuses it, so retries and reloads never create a second
 * charge. The amount always comes from the order, never the browser.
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
  const name = order.payment_provider;
  if (!isOnlineProvider(name) || !["pending", "failed", "requires_action"].includes(order.payment_status) || order.status === "cancelled") {
    return Response.json({ status: order.payment_status, orderStatus: order.status }, { status: 409, headers: { "cache-control": "no-store" } });
  }

  const gateway = getPaymentProvider(name);
  if (!gateway) return apiError("payment_unavailable", 503);
  try {
    const existing = order.payment?.provider === name ? order.payment.provider_ref : null;
    let session: PaymentSession = existing
      ? await gateway.retrievePayment(existing)
      : await gateway.createPayment({
          orderId: order.order_id,
          orderNumber: order.display_number,
          amountCents: order.total_cents,
          currency: order.currency,
          email: order.contact_email ?? undefined,
        });
    if (!existing) {
      // First write wins. If a concurrent request attached another payment
      // first, use that one so the shopper only ever pays one.
      const attach = await supabase.rpc("checkout_attach_payment", {
        p_order_id: order.order_id, p_access_token: input.data.accessToken, p_provider_ref: session.providerRef,
      });
      if (attach.error) return rpcErrorResponse(attach.error, "checkout_attach_payment");
      if (attach.data && attach.data !== session.providerRef) session = await gateway.retrievePayment(attach.data);
    }
    const start: PaymentStart = {
      provider: name,
      clientSecret: session.clientSecret,
      // NEXT_PUBLIC_* is inlined at build time only when written out literally,
      // so the Stripe key is read here rather than inside @ecom/server.
      publicKey: name === "stripe" ? (process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY ?? "") : paymentPublicKey(name),
      amountCents: order.total_cents,
      currency: order.currency,
      orderNumber: order.display_number,
      email: order.contact_email,
      phone: order.contact_phone,
    };
    return Response.json(start, { headers: { "cache-control": "no-store" } });
  } catch (err) {
    console.error(JSON.stringify({ level: "error", msg: "payment start failed", provider: name, orderId: order.order_id, error: String(err) }));
    return apiError("payment_failed", 502);
  }
}
