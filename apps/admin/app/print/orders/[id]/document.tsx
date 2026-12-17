import { notFound } from "next/navigation";
import { addressLines, type OrderDetail } from "@/app/(admin)/orders/[id]/types";
import { Forbidden } from "@/components/forbidden";
import { formatDate, formatMoney } from "@/lib/format";
import { can, requireStaff } from "@/lib/staff";
import { getStoreSettings } from "@/lib/store-settings";
import { createClient } from "@/lib/supabase";
import { PrintButton } from "./print-button";

/**
 * Invoice and packing slip as print-optimised HTML: the browser's
 * Print → Save as PDF produces the PDF (no server-side PDF renderer to run
 * or scale; documents are generated on demand, never stored).
 */
export async function OrderDocument({ id, kind }: { id: string; kind: "invoice" | "packing-slip" }) {
  const staff = await requireStaff();
  if (!can(staff, "orders.read")) return <Forbidden permission="orders.read" />;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const supabase = await createClient();
  const [{ data, error }, settings] = await Promise.all([supabase.rpc("admin_order_detail", { p_order_id: id }), getStoreSettings()]);
  if (error) notFound();
  const { order: o, items } = data as unknown as OrderDetail;
  const money = (c: number) => formatMoney(c, o.currency);
  const invoice = kind === "invoice";

  return (
    <article className="space-y-6 text-sm">
      <PrintButton />
      <header className="flex items-start justify-between">
        <div>
          <p className="text-xl font-semibold">{settings.storeName}</p>
          <p className="text-neutral-600">{invoice ? "Invoice" : "Packing slip"}</p>
        </div>
        <div className="text-right">
          <p className="font-semibold">{o.display_number}</p>
          <p>{formatDate(o.placed_at, settings.timezone)}</p>
          {invoice && <p>Payment: {o.payment_provider === "cod" ? "Cash on delivery" : "Card"} ({o.payment_status.replace(/_/g, " ")})</p>}
        </div>
      </header>
      <div className="grid grid-cols-2 gap-6">
        <div>
          <p className="font-medium">{o.delivery_method_snapshot.type === "pickup" ? "Collect at" : "Ship to"}</p>
          {addressLines(o.shipping_address).map((l) => <p key={l}>{l}</p>)}
          <p className="mt-1 text-neutral-600">{o.delivery_method_snapshot.name}</p>
        </div>
        {invoice && (
          <div>
            <p className="font-medium">Bill to</p>
            {addressLines(o.billing_address).map((l) => <p key={l}>{l}</p>)}
            {o.contact_email && <p>{o.contact_email}</p>}
          </div>
        )}
      </div>
      <table className="w-full border-collapse">
        <thead>
          <tr className="border-b border-black text-left">
            {!invoice && <th className="w-8 py-1">✓</th>}
            <th className="py-1">Item</th>
            <th className="py-1">SKU</th>
            <th className="py-1 text-right">Qty</th>
            {invoice && <th className="py-1 text-right">Unit</th>}
            {invoice && <th className="py-1 text-right">Amount</th>}
          </tr>
        </thead>
        <tbody>
          {items.map((i) => (
            <tr key={i.id} className="border-b border-neutral-300">
              {!invoice && <td className="py-1">☐</td>}
              <td className="py-1">{i.title}{i.variant_title ? ` · ${i.variant_title}` : ""}</td>
              <td className="py-1 font-mono text-xs">{i.sku}</td>
              <td className="py-1 text-right">{invoice ? i.qty : i.qty - i.refunded_qty}</td>
              {invoice && <td className="py-1 text-right">{money(i.unit_price_cents)}</td>}
              {invoice && <td className="py-1 text-right">{money(i.unit_price_cents * i.qty - i.discount_cents)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
      {invoice ? (
        <dl className="ml-auto grid w-64 grid-cols-2 gap-y-1">
          <dt>Subtotal</dt><dd className="text-right">{money(o.subtotal_cents)}</dd>
          {o.discount_cents > 0 && (<><dt>Discounts</dt><dd className="text-right">−{money(o.discount_cents)}</dd></>)}
          <dt>Delivery</dt><dd className="text-right">{money(o.shipping_cents)}</dd>
          <dt>Tax</dt><dd className="text-right">{money(o.tax_cents)}</dd>
          <dt className="font-semibold">Total</dt><dd className="text-right font-semibold">{money(o.total_cents)}</dd>
          {o.refunded_cents > 0 && (<><dt>Refunded</dt><dd className="text-right">−{money(o.refunded_cents)}</dd></>)}
        </dl>
      ) : (
        o.customer_note && <p className="rounded border border-neutral-400 p-2">Customer note: {o.customer_note}</p>
      )}
    </article>
  );
}
