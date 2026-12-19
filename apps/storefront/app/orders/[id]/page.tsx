import { formatMoney } from "@ecom/core";
import { Alert } from "@ecom/ui";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { RefreshWhile } from "@/components/checkout/refresh-while";
import { isOnlinePayment, PROVIDER_LABEL } from "@/lib/checkout-types";
import { lookupOrder, PAYMENT_TEXT, STATUS_TEXT } from "@/lib/orders";

export const metadata: Metadata = { title: "Your order", robots: { index: false } };

const EVENT_TEXT: Record<string, string> = {
  "order.placed": "Order placed",
  "payment.succeeded": "Payment received",
  "order.cancelled": "Order cancelled",
};

async function Order({ params, searchParams }: PageProps<"/orders/[id]">) {
  const { id } = await params;
  const t = (await searchParams).t;
  const token = typeof t === "string" ? t : undefined;
  const order = await lookupOrder(id, token);
  if (!order || !token) notFound();
  const fmt = (c: number) => formatMoney(c, order.currency);
  const awaitingCard = isOnlinePayment(order.payment_provider) && order.status === "pending";
  const dm = order.delivery_method;

  return (
    <div className="space-y-6">
      <RefreshWhile active={awaitingCard} />
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold">Order <span data-testid="order-number">{order.display_number}</span></h1>
        <p className="text-sm text-muted-foreground">Placed {new Date(order.placed_at).toLocaleString()}</p>
      </header>

      <dl className="grid grid-cols-[8rem_1fr] gap-y-1 text-sm">
        <dt className="font-medium">Status</dt>
        <dd data-testid="order-status">{STATUS_TEXT[order.status] ?? order.status}</dd>
        <dt className="font-medium">Payment</dt>
        <dd data-testid="payment-status">
          {PROVIDER_LABEL[order.payment_provider]} · {PAYMENT_TEXT[order.payment_status] ?? order.payment_status}
        </dd>
        {dm && (
          <>
            <dt className="font-medium">Delivery</dt>
            <dd data-testid="order-delivery">
              {dm.name}
              {dm.slot ? ` · ${dm.slot.date} ${dm.slot.start_time}–${dm.slot.end_time}` : ""}
              {dm.pickup_location ? ` · ${dm.pickup_location.name}` : ""}
            </dd>
          </>
        )}
      </dl>

      {awaitingCard && (
        <Alert tone="warning">
          We haven't received your payment yet.{" "}
          <Link href={`/checkout/pay/${order.order_id}?t=${encodeURIComponent(token)}`} className="underline">Pay now</Link>
          {order.payment_expires_at ? ` before ${new Date(order.payment_expires_at).toLocaleTimeString()} to keep your items.` : ""}
        </Alert>
      )}
      {order.status === "cancelled" && order.payment_status === "paid" && (
        <Alert tone="info">Your payment arrived after this order expired. We'll refund it in full.</Alert>
      )}

      <table className="w-full text-sm">
        <thead className="sr-only"><tr><th>Item</th><th>Qty</th><th>Price</th></tr></thead>
        <tbody className="divide-y divide-border">
          {order.items.map((i) => (
            <tr key={`${i.sku}-${String(i.qty)}`}>
              <td className="py-2">{i.title}{i.variant_title ? ` (${i.variant_title})` : ""}</td>
              <td className="py-2 text-right">× {i.qty}</td>
              <td className="py-2 text-right">{fmt(i.unit_price_cents * i.qty)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <dl className="ml-auto max-w-xs space-y-1 text-sm">
        <div className="flex justify-between"><dt>Subtotal</dt><dd>{fmt(order.subtotal_cents)}</dd></div>
        {order.discount_cents > 0 && <div className="flex justify-between"><dt>Discounts</dt><dd>−{fmt(order.discount_cents)}</dd></div>}
        <div className="flex justify-between"><dt>Delivery</dt><dd>{fmt(order.shipping_cents)}</dd></div>
        <div className="flex justify-between"><dt>Tax</dt><dd>{fmt(order.tax_cents)}</dd></div>
        <div className="flex justify-between border-t border-border pt-1 font-semibold"><dt>Total</dt><dd data-testid="order-total">{fmt(order.total_cents)}</dd></div>
      </dl>

      <section aria-labelledby="history-h">
        <h2 id="history-h" className="mb-2 font-medium">History</h2>
        <ol className="space-y-1 text-sm">
          {order.events.map((e) => (
            <li key={`${e.type}-${e.at}`}>{new Date(e.at).toLocaleString()} · {EVENT_TEXT[e.type] ?? e.type}</li>
          ))}
        </ol>
      </section>
      <p className="text-xs text-muted-foreground">Keep this page's link: it's how you can check your order without an account.</p>
    </div>
  );
}

export default function OrderPage(props: PageProps<"/orders/[id]">) {
  return (
    <main className="mx-auto max-w-2xl p-6">
      <Suspense fallback={<p className="text-muted-foreground" aria-busy="true">Loading your order…</p>}>
        <Order {...props} />
      </Suspense>
    </main>
  );
}
