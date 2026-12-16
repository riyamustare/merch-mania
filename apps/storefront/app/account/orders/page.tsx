import { formatMoney } from "@ecom/core";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { PAYMENT_TEXT, STATUS_TEXT } from "@/lib/orders";
import { createClient } from "@/lib/supabase";

export const metadata: Metadata = { title: "Your orders", robots: { index: false } };

export default async function OrdersPage() {
  const supabase = await createClient();
  const { data: claims } = await supabase.auth.getClaims();
  const uid = claims?.claims.sub;
  if (!uid) redirect("/login?next=/account/orders");
  // RLS: own orders only. Index orders_profile_placed_idx serves this query.
  const [{ data: orders }, { data: settings }] = await Promise.all([
    supabase.from("orders")
      .select("id, order_number, access_token, status, payment_status, payment_provider, total_cents, currency, placed_at")
      .eq("profile_id", uid).order("placed_at", { ascending: false }).order("id", { ascending: false }).limit(50),
    supabase.from("store_settings").select("order_number_prefix").limit(1).maybeSingle(),
  ]);
  const prefix = settings?.order_number_prefix ?? "";

  return (
    <main className="mx-auto max-w-2xl space-y-6 p-6">
      <p><Link href="/account" className="text-sm underline">← Account</Link></p>
      <h1 className="text-2xl font-semibold">Your orders</h1>
      {(orders ?? []).length === 0 ? (
        <p className="text-sm text-muted-foreground">You haven't placed any orders yet.</p>
      ) : (
        <ul className="divide-y divide-border" data-testid="order-list">
          {(orders ?? []).map((o) => (
            <li key={o.id} className="flex items-center justify-between py-3 text-sm">
              <span>
                <Link href={`/orders/${o.id}?t=${o.access_token}`} className="font-medium underline">{prefix}{o.order_number}</Link>
                <span className="block text-muted-foreground">{new Date(o.placed_at).toLocaleDateString()} · {STATUS_TEXT[o.status] ?? o.status} · {PAYMENT_TEXT[o.payment_status] ?? o.payment_status}</span>
              </span>
              <span>{formatMoney(o.total_cents, o.currency)}</span>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
