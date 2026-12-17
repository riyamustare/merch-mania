import { isCancellable, isEditable, isRefundable, type FulfillmentStatus, type OrderStatus, type PaymentStatus } from "@ecom/core";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Forbidden } from "@/components/forbidden";
import { badgeClass, formatDateTime, formatMoney, humanize } from "@/lib/format";
import { can, requireStaff } from "@/lib/staff";
import { getStoreSettings } from "@/lib/store-settings";
import { createClient } from "@/lib/supabase";
import { EditAddress, EditDelivery } from "./edit-forms";
import { OrderActions } from "./order-actions";
import { RefundPanel } from "./refund-panel";
import { Timeline } from "./timeline";
import { addressLines, type OrderDetail } from "./types";

export default async function OrderPage({ params }: PageProps<"/orders/[id]">) {
  const { id } = await params;
  const staff = await requireStaff();
  if (!can(staff, "orders.read")) return <Forbidden permission="orders.read" />;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();

  const supabase = await createClient();
  const [{ data, error }, settings] = await Promise.all([supabase.rpc("admin_order_detail", { p_order_id: id }), getStoreSettings()]);
  if (error) {
    if (error.message === "not_found") notFound();
    throw new Error(`admin_order_detail failed: ${error.message}`);
  }
  const d = data as unknown as OrderDetail;
  const o = d.order;
  const state = { status: o.status as OrderStatus, paymentStatus: o.payment_status as PaymentStatus, fulfillmentStatus: o.fulfillment_status as FulfillmentStatus };
  const money = (c: number) => formatMoney(c, o.currency);
  const editable = isEditable(state) && can(staff, "orders.edit");

  let deliveryOptions = null;
  if (editable) {
    const today = new Date().toISOString().slice(0, 10);
    const [methods, pickups, slots] = await Promise.all([
      supabase.from("delivery_methods").select("id, name, type").eq("is_active", true).order("sort_order"),
      supabase.from("pickup_locations").select("id, name, method_id").eq("is_active", true).order("name"),
      supabase.from("delivery_slots").select("id, method_id, date, start_time, end_time, capacity, booked").gte("date", today).order("date").order("start_time").limit(200),
    ]);
    deliveryOptions = {
      methods: methods.data ?? [],
      pickups: pickups.data ?? [],
      slots: (slots.data ?? []).filter((s) => s.booked < s.capacity),
    };
  }
  const storefront = process.env.STOREFRONT_URL ?? "";

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <p className="text-sm"><Link href="/orders" className="text-muted-foreground hover:underline">← Orders</Link></p>
          <h1 className="text-2xl font-semibold" data-testid="order-number">{o.display_number}</h1>
          <p className="text-sm text-muted-foreground">Placed {formatDateTime(o.placed_at, settings.timezone)}</p>
          <p className="flex flex-wrap gap-2 text-sm" data-testid="order-badges">
            <span className={badgeClass(o.status)} data-testid="order-status">{humanize(o.status)}</span>
            <span className={badgeClass(o.payment_status)} data-testid="payment-status">{humanize(o.payment_status)}</span>
            <span className={badgeClass(o.fulfillment_status)} data-testid="fulfillment-status">{humanize(o.fulfillment_status)}</span>
            <span className="text-muted-foreground">{o.payment_provider === "cod" ? "Cash on delivery" : "Card"}</span>
          </p>
        </div>
        <OrderActions
          orderId={o.id}
          status={o.status}
          fulfillmentStatus={o.fulfillment_status}
          deliveryType={o.delivery_method_snapshot.type ?? ""}
          paymentProvider={o.payment_provider}
          paymentStatus={o.payment_status}
          canEdit={can(staff, "orders.edit")}
          canFulfil={can(staff, "orders.fulfil")}
          canCancel={can(staff, "orders.cancel") && isCancellable(state)}
        />
      </div>

      {d.pay_token && storefront && (
        <p className="rounded-md border border-border bg-muted/50 p-3 text-sm">
          Awaiting card payment. Pay-by-link for the customer:{" "}
          <code className="break-all">{`${storefront}/checkout/pay/${o.id}?t=${d.pay_token}`}</code>
        </p>
      )}

      <div className="grid gap-6 lg:grid-cols-[2fr_1fr]">
        <div className="space-y-6">
          <section className="rounded-md border border-border">
            <h2 className="border-b border-border px-4 py-2 text-sm font-medium">Items</h2>
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-muted-foreground">
                  <th className="px-4 py-2 font-medium">Item</th>
                  <th className="px-4 py-2 font-medium">SKU</th>
                  <th className="px-4 py-2 text-right font-medium">Qty</th>
                  <th className="px-4 py-2 text-right font-medium">Price</th>
                  <th className="px-4 py-2 text-right font-medium">Line</th>
                </tr>
              </thead>
              <tbody>
                {d.items.map((i) => (
                  <tr key={i.id} className="border-t border-border">
                    <td className="px-4 py-2">
                      {i.title}
                      {i.variant_title && <span className="text-muted-foreground"> · {i.variant_title}</span>}
                      {i.refunded_qty > 0 && <span className="ml-2 text-xs text-purple-800">{i.refunded_qty} refunded</span>}
                    </td>
                    <td className="px-4 py-2 font-mono text-xs">{i.sku}</td>
                    <td className="px-4 py-2 text-right tabular-nums">{i.qty}</td>
                    <td className="px-4 py-2 text-right tabular-nums">{money(i.unit_price_cents)}</td>
                    <td className="px-4 py-2 text-right tabular-nums">{money(i.unit_price_cents * i.qty - i.discount_cents)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="text-sm">
                {[
                  ["Subtotal", o.subtotal_cents],
                  ...(o.discount_cents ? [[`Discounts${o.discount_codes.length ? ` (${o.discount_codes.join(", ")})` : ""}`, -o.discount_cents] as const] : []),
                  [`Delivery (${o.delivery_method_snapshot.name ?? "—"})`, o.shipping_cents],
                  ["Tax", o.tax_cents],
                ].map(([label, v]) => (
                  <tr key={String(label)}>
                    <td colSpan={4} className="px-4 py-1 text-right text-muted-foreground">{label}</td>
                    <td className="px-4 py-1 text-right tabular-nums">{money(Number(v))}</td>
                  </tr>
                ))}
                <tr className="border-t border-border font-semibold">
                  <td colSpan={4} className="px-4 py-2 text-right">Total</td>
                  <td className="px-4 py-2 text-right tabular-nums" data-testid="order-total">{money(o.total_cents)}</td>
                </tr>
                {o.refunded_cents > 0 && (
                  <tr>
                    <td colSpan={4} className="px-4 py-1 text-right text-muted-foreground">Refunded</td>
                    <td className="px-4 py-1 text-right tabular-nums" data-testid="refunded-total">−{money(o.refunded_cents)}</td>
                  </tr>
                )}
              </tfoot>
            </table>
          </section>

          {(can(staff, "orders.refund") || d.refunds.length > 0) && (
            <RefundPanel
              orderId={o.id}
              currency={o.currency}
              items={d.items}
              refunds={d.refunds}
              refundableCents={o.total_cents - o.refunded_cents}
              canRefund={can(staff, "orders.refund") && isRefundable(state)}
              timezone={settings.timezone}
            />
          )}

          <Timeline orderId={o.id} events={d.events} canNote={can(staff, "orders.edit")} timezone={settings.timezone} currency={o.currency} />
        </div>

        <aside className="space-y-6 text-sm">
          <section className="space-y-1 rounded-md border border-border p-4">
            <h2 className="mb-1 font-medium">Customer</h2>
            {d.customer ? (
              <>
                <p>
                  {can(staff, "customers.read") ? (
                    <Link href={`/customers/${d.customer.id}`} className="hover:underline">{d.customer.full_name || d.customer.email}</Link>
                  ) : (
                    d.customer.full_name || d.customer.email
                  )}
                  {d.customer.status === "blocked" && <span className={`ml-2 ${badgeClass("blocked")}`}>Blocked</span>}
                </p>
                <p className="text-muted-foreground">
                  {d.customer.orders_count} orders · {formatMoney(d.customer.lifetime_value_cents, o.currency)} lifetime
                </p>
              </>
            ) : (
              <p className="text-muted-foreground">Guest checkout</p>
            )}
            <p>{o.contact_email}</p>
            <p>{o.contact_phone}</p>
            {o.customer_note && <p className="mt-2 rounded bg-muted p-2">“{o.customer_note}”</p>}
          </section>

          <section className="space-y-2 rounded-md border border-border p-4">
            <h2 className="font-medium">Delivery</h2>
            <p>
              {o.delivery_method_snapshot.name}
              {o.delivery_method_snapshot.slot && (
                <span className="text-muted-foreground">
                  {" "}· {o.delivery_method_snapshot.slot.date} {o.delivery_method_snapshot.slot.start_time.slice(0, 5)}–{o.delivery_method_snapshot.slot.end_time.slice(0, 5)}
                </span>
              )}
            </p>
            <address className="not-italic text-muted-foreground" data-testid="shipping-address">
              {addressLines(o.shipping_address).map((l) => <span key={l} className="block">{l}</span>)}
            </address>
            {editable && deliveryOptions && (
              <>
                <EditDelivery orderId={o.id} currentMethodId={o.delivery_method_id} options={deliveryOptions} />
                {o.delivery_method_snapshot.type !== "pickup" && <EditAddress orderId={o.id} kind="shipping" address={o.shipping_address} />}
              </>
            )}
          </section>

          <section className="space-y-2 rounded-md border border-border p-4">
            <h2 className="font-medium">Billing address</h2>
            <address className="not-italic text-muted-foreground">
              {addressLines(o.billing_address).map((l) => <span key={l} className="block">{l}</span>)}
            </address>
            {editable && <EditAddress orderId={o.id} kind="billing" address={o.billing_address} />}
          </section>

          <section className="space-y-2 rounded-md border border-border p-4">
            <h2 className="font-medium">Payments</h2>
            {d.payments.map((p) => (
              <p key={p.id} className="flex justify-between gap-2">
                <span>
                  {p.provider === "cod" ? "Cash on delivery" : "Card"} <span className={badgeClass(p.status)}>{humanize(p.status)}</span>
                </span>
                <span className="tabular-nums">{money(p.amount_cents)}</span>
              </p>
            ))}
            {d.reservations.length > 0 && (
              <p className="text-xs text-muted-foreground">
                Holding {d.reservations.reduce((n, r) => n + r.qty, 0)} units of stock ({[...new Set(d.reservations.map((r) => r.location))].join(", ")})
              </p>
            )}
          </section>

          <section className="flex gap-3 print:hidden">
            <Link className="underline" href={`/print/orders/${o.id}/invoice`} target="_blank">Print invoice</Link>
            <Link className="underline" href={`/print/orders/${o.id}/packing-slip`} target="_blank">Print packing slip</Link>
          </section>
        </aside>
      </div>
    </div>
  );
}
