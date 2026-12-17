import Link from "next/link";
import { SalesChart, type DayPoint } from "./_dashboard/sales-chart";
import { formatDateTime, formatMoney } from "@/lib/format";
import { can, requireStaff } from "@/lib/staff";
import { getStoreSettings } from "@/lib/store-settings";
import { createClient } from "@/lib/supabase";

interface DashboardData {
  refreshed_at: string | null;
  today: { orders: number; gross_cents: number; refunded_cents: number; aov_cents: number; conversion: number | null; carts: number };
  yesterday: { orders: number; gross_cents: number };
  awaiting_payment: number;
  awaiting_fulfilment: number;
  awaiting_pickup: number;
  low_stock: number;
  out_of_stock: number;
  low_stock_threshold: number;
  last_30_days: DayPoint[];
  top_products: { product_id: string; title: string; units: number; revenue_cents: number }[];
}

function Delta({ now, before }: { now: number; before: number }) {
  if (before === 0) return null;
  const pct = Math.round(((now - before) / before) * 100);
  return (
    <span className="text-xs text-muted-foreground">
      {pct >= 0 ? "▲" : "▼"} {Math.abs(pct)}% vs yesterday
    </span>
  );
}

function Tile({ label, value, children, href }: { label: string; value: string; children?: React.ReactNode; href?: string }) {
  const body = (
    <>
      <p className="text-xs font-medium text-muted-foreground">{label}</p>
      <p className="text-2xl font-semibold tabular-nums">{value}</p>
      {children}
    </>
  );
  return href ? (
    <Link href={href} className="block rounded-md border border-border p-4 hover:bg-muted/60">{body}</Link>
  ) : (
    <div className="rounded-md border border-border p-4">{body}</div>
  );
}

// Every number here comes from materialized views refreshed every 5 minutes
// by pg_cron (never live aggregates over the orders table).
export default async function Dashboard() {
  const staff = await requireStaff();
  const settings = await getStoreSettings();
  let data: DashboardData | null = null;
  if (can(staff, "reports.read")) {
    const supabase = await createClient();
    const res = await supabase.rpc("admin_dashboard");
    if (res.error) console.error("admin_dashboard failed", res.error);
    else data = res.data as unknown as DashboardData;
  }
  const money = (c: number) => formatMoney(c, settings.currency);

  return (
    <div className="space-y-6">
      <div className="flex items-baseline justify-between">
        <h1 className="text-2xl font-semibold">Dashboard</h1>
        {data?.refreshed_at && (
          <p className="text-xs text-muted-foreground">Updated {formatDateTime(data.refreshed_at, settings.timezone)} · refreshes every 5 minutes</p>
        )}
      </div>

      {data ? (
        <>
          <section aria-label="Today" className="grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-6">
            <Tile label="Sales today" value={money(data.today.gross_cents)}>
              <Delta now={data.today.gross_cents} before={data.yesterday.gross_cents} />
            </Tile>
            <Tile label="Orders today" value={String(data.today.orders)}>
              <Delta now={data.today.orders} before={data.yesterday.orders} />
            </Tile>
            <Tile label="Average order value" value={money(data.today.aov_cents)} />
            <Tile
              label="Conversion"
              value={data.today.conversion === null ? "—" : `${(data.today.conversion * 100).toFixed(1)}%`}
            >
              <span className="text-xs text-muted-foreground">orders ÷ {data.today.carts} active carts</span>
            </Tile>
            <Tile label="Pending orders" value={String(data.awaiting_fulfilment)} href="/orders?status=confirmed">
              <span className="text-xs text-muted-foreground">
                to fulfil · {data.awaiting_payment} awaiting payment{data.awaiting_pickup ? ` · ${data.awaiting_pickup} ready for pickup` : ""}
              </span>
            </Tile>
            <Tile label="Low stock" value={String(data.low_stock)} href="/inventory?stock=low">
              <span className="text-xs text-muted-foreground">
                ≤ {data.low_stock_threshold} left · {data.out_of_stock} sold out
              </span>
            </Tile>
          </section>

          <div className="grid gap-6 lg:grid-cols-[2fr_1fr]">
            <section className="rounded-md border border-border p-4">
              <SalesChart days={data.last_30_days} currency={settings.currency} />
            </section>
            <section className="rounded-md border border-border p-4">
              <h2 className="mb-2 text-sm font-medium">Top products, last 30 days</h2>
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs text-muted-foreground">
                    <th className="py-1 font-medium">Product</th>
                    <th className="py-1 text-right font-medium">Units</th>
                    <th className="py-1 text-right font-medium">Revenue</th>
                  </tr>
                </thead>
                <tbody>
                  {data.top_products.map((p) => (
                    <tr key={p.product_id} className="border-t border-border">
                      <td className="max-w-48 truncate py-1.5">
                        {can(staff, "catalog.read") ? <Link className="hover:underline" href={`/catalog/${p.product_id}`}>{p.title}</Link> : p.title}
                      </td>
                      <td className="py-1.5 text-right tabular-nums">{p.units}</td>
                      <td className="py-1.5 text-right tabular-nums">{money(p.revenue_cents)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          </div>
        </>
      ) : (
        <p className="text-sm text-muted-foreground">
          Welcome back. Sales reports need the <code>reports.read</code> permission; use the menu for your work queues.
        </p>
      )}

      <details className="text-sm">
        <summary className="cursor-pointer text-muted-foreground">Your access ({staff.role})</summary>
        <ul className="mt-2 flex flex-wrap gap-2 text-xs" data-testid="permissions">
          {[...staff.permissions].sort().map((p) => (
            <li key={p} className="rounded bg-muted px-2 py-1">{p}</li>
          ))}
        </ul>
      </details>
    </div>
  );
}
