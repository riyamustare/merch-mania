import { formatMoney } from "@ecom/core";
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { OnlinePayment } from "@/components/checkout/online-payment";
import { isOnlinePayment } from "@/lib/checkout-types";
import { lookupOrder } from "@/lib/orders";

export const metadata: Metadata = { title: "Payment", robots: { index: false } };

async function Pay({ params, searchParams }: PageProps<"/checkout/pay/[id]">) {
  const { id } = await params;
  const t = (await searchParams).t;
  const token = typeof t === "string" ? t : undefined;
  const order = await lookupOrder(id, token);
  if (!order || !token) notFound();
  const orderUrl = `/orders/${order.order_id}?t=${encodeURIComponent(token)}`;
  if (!isOnlinePayment(order.payment_provider) || order.payment_status === "paid" || order.status === "cancelled") redirect(orderUrl);

  return (
    <div className="space-y-6">
      <p>
        Order <strong data-testid="order-number">{order.display_number}</strong> ·{" "}
        <span data-testid="pay-amount">{formatMoney(order.total_cents, order.currency)}</span>
      </p>
      {order.payment_expires_at && (
        <p className="text-sm text-muted-foreground">
          Your items are reserved until {new Date(order.payment_expires_at).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}.
        </p>
      )}
      <OnlinePayment orderId={order.order_id} accessToken={token} returnUrl={orderUrl} />
    </div>
  );
}

export default function PayPage(props: PageProps<"/checkout/pay/[id]">) {
  return (
    <main className="mx-auto max-w-lg space-y-4 p-6">
      <h1 className="text-2xl font-semibold">Payment</h1>
      <Suspense fallback={<p className="text-muted-foreground" aria-busy="true">Loading…</p>}>
        <Pay {...props} />
      </Suspense>
    </main>
  );
}
