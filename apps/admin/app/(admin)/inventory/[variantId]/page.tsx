import Link from "next/link";
import { notFound } from "next/navigation";
import { Forbidden } from "@/components/forbidden";
import { formatDateTime, humanize } from "@/lib/format";
import { can, requireStaff } from "@/lib/staff";
import { getStoreSettings } from "@/lib/store-settings";
import { createClient } from "@/lib/supabase";
import { VariantAdjust } from "./variant-adjust";

interface VariantStock {
  variant: { id: string; sku: string; title: string; product_id: string; product_title: string };
  levels: { location_id: string; location: string; code: string; is_active: boolean; on_hand: number; reserved: number; available: number }[];
  adjustments: { id: string; delta: number; reason: string; reason_code: string; created_at: string; location: string; actor_email: string | null }[];
  reservations: { id: string; qty: number; location: string; expires_at: string; order_id: string | null; cart_id: string | null; order_number: string | null }[];
}

/** Stock per location, who is holding stock (reservations), and the adjustment history. */
export default async function VariantStockPage({ params }: PageProps<"/inventory/[variantId]">) {
  const { variantId } = await params;
  const staff = await requireStaff();
  if (!can(staff, "inventory.read")) return <Forbidden permission="inventory.read" />;
  if (!/^[0-9a-f-]{36}$/i.test(variantId)) notFound();
  const supabase = await createClient();
  const [{ data, error }, settings] = await Promise.all([supabase.rpc("admin_variant_stock", { p_variant_id: variantId }), getStoreSettings()]);
  if (error) notFound();
  const s = data as unknown as VariantStock;
  const tz = settings.timezone;

  return (
    <div className="space-y-6">
      <div>
        <p className="text-sm"><Link href="/inventory" className="text-muted-foreground hover:underline">← Inventory</Link></p>
        <h1 className="text-2xl font-semibold">{s.variant.product_title}{s.variant.title ? ` · ${s.variant.title}` : ""}</h1>
        <p className="font-mono text-sm text-muted-foreground">{s.variant.sku}</p>
      </div>
      <section className="grid gap-3 sm:grid-cols-3" aria-label="Stock by location">
        {s.levels.map((l) => (
          <div key={l.location_id} className="rounded-md border border-border p-3 text-sm" data-testid={`level-${l.code}`}>
            <p className="font-medium">{l.location}{!l.is_active ? " (inactive)" : ""}</p>
            <p className="text-2xl font-semibold tabular-nums">{l.available}</p>
            <p className="text-xs text-muted-foreground">available · {l.on_hand} on hand · {l.reserved} reserved</p>
          </div>
        ))}
      </section>
      {can(staff, "inventory.adjust") && (
        <VariantAdjust variantId={s.variant.id} locations={s.levels.filter((l) => l.is_active).map((l) => ({ id: l.location_id, name: l.location }))} />
      )}
      <section className="space-y-2">
        <h2 className="text-sm font-medium">Reservations ({s.reservations.length})</h2>
        {s.reservations.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nothing reserved.</p>
        ) : (
          <table className="w-full text-sm">
            <thead><tr className="text-left text-xs text-muted-foreground"><th className="py-1 font-medium">For</th><th className="py-1 font-medium">Location</th><th className="py-1 text-right font-medium">Qty</th><th className="py-1 font-medium">Expires</th></tr></thead>
            <tbody>
              {s.reservations.map((r) => (
                <tr key={r.id} className="border-t border-border">
                  <td className="py-1">{r.order_id ? (can(staff, "orders.read") ? <Link className="hover:underline" href={`/orders/${r.order_id}`}>{r.order_number}</Link> : r.order_number) : "Cart"}</td>
                  <td className="py-1">{r.location}</td>
                  <td className="py-1 text-right tabular-nums">{r.qty}</td>
                  <td className="py-1">{r.expires_at === "infinity" ? "Until fulfilled" : formatDateTime(r.expires_at, tz)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      <section className="space-y-2">
        <h2 className="text-sm font-medium">Stock history (latest 100)</h2>
        <table className="w-full text-sm" data-testid="stock-history">
          <thead><tr className="text-left text-xs text-muted-foreground"><th className="py-1 font-medium">When</th><th className="py-1 font-medium">Location</th><th className="py-1 text-right font-medium">Change</th><th className="py-1 font-medium">Reason</th><th className="py-1 font-medium">By</th></tr></thead>
          <tbody>
            {s.adjustments.map((a) => (
              <tr key={a.id} className="border-t border-border">
                <td className="py-1 whitespace-nowrap">{formatDateTime(a.created_at, tz)}</td>
                <td className="py-1">{a.location}</td>
                <td className="py-1 text-right tabular-nums">{a.delta > 0 ? `+${a.delta}` : a.delta}</td>
                <td className="py-1">{humanize(a.reason_code)} · {a.reason}</td>
                <td className="py-1 text-muted-foreground">{a.actor_email ?? "system"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}
