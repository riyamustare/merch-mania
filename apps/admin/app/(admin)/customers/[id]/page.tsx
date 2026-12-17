import Link from "next/link";
import { notFound } from "next/navigation";
import { Forbidden } from "@/components/forbidden";
import { badgeClass, formatDateTime, formatMoney, humanize } from "@/lib/format";
import { can, requireStaff } from "@/lib/staff";
import { getStoreSettings } from "@/lib/store-settings";
import { createClient } from "@/lib/supabase";
import { AccountDeliveryForm, type AccountDelivery } from "./account-delivery-form";
import { CustomerAccess, CustomerGroupForm, CustomerInternalForm } from "./customer-forms";
import { CustomerOrders } from "./customer-orders";

interface CustomerDetail {
  profile: { id: string; full_name: string | null; email: string | null; email_verified: boolean; phone: string | null; phone_verified: boolean; status: string; customer_group_id: string | null; created_at: string; anonymized_at: string | null };
  is_staff: boolean;
  auth: { email_confirmed_at: string | null; phone_confirmed_at: string | null; last_sign_in_at: string | null; providers: string[]; active_sessions: number };
  group: { name: string } | null;
  internal: { tags: string[]; notes: string };
  account_delivery: AccountDelivery | null;
  addresses: { id: string; label: string | null; full_name: string; line1: string; line2: string | null; city: string; region: string | null; postal_code: string | null; country: string; is_default: boolean }[];
  stats: { orders_count: number; lifetime_value_cents: number; aov_cents: number; cancelled_count: number; first_order_at: string | null; last_order_at: string | null };
}

export default async function CustomerPage({ params }: PageProps<"/customers/[id]">) {
  const { id } = await params;
  const staff = await requireStaff();
  if (!can(staff, "customers.read")) return <Forbidden permission="customers.read" />;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const supabase = await createClient();
  const [{ data, error }, settings, groups, methods] = await Promise.all([
    supabase.rpc("admin_customer_detail", { p_profile_id: id }),
    getStoreSettings(),
    supabase.from("customer_groups").select("id, name").order("name"),
    supabase.from("delivery_methods").select("id, name, type, is_active").order("sort_order"),
  ]);
  if (error) {
    if (error.message === "not_found") notFound();
    throw new Error(`admin_customer_detail failed: ${error.message}`);
  }
  const c = data as unknown as CustomerDetail;
  const p = c.profile;
  const money = (v: number) => formatMoney(v, settings.currency);

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <p className="text-sm"><Link href="/customers" className="text-muted-foreground hover:underline">← Customers</Link></p>
        <h1 className="text-2xl font-semibold">{p.full_name || p.email || p.phone}</h1>
        <p className="flex flex-wrap gap-2 text-sm">
          <span className={badgeClass(p.status)} data-testid="customer-status">{humanize(p.status)}</span>
          {c.group && <span className="rounded bg-muted px-1.5 py-0.5 text-xs">{c.group.name}</span>}
          {c.is_staff && <span className="rounded bg-muted px-1.5 py-0.5 text-xs">Staff account</span>}
          <span className="text-muted-foreground">Customer since {formatDateTime(p.created_at, settings.timezone)}</span>
        </p>
      </div>

      <section aria-label="Order stats" className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {[
          ["Orders", String(c.stats.orders_count)],
          ["Lifetime value", money(c.stats.lifetime_value_cents)],
          ["Average order", money(c.stats.aov_cents)],
          ["Last order", c.stats.last_order_at ? formatDateTime(c.stats.last_order_at, settings.timezone) : "—"],
        ].map(([label, value]) => (
          <div key={label} className="rounded-md border border-border p-3">
            <p className="text-xs text-muted-foreground">{label}</p>
            <p className="text-lg font-semibold tabular-nums">{value}</p>
          </div>
        ))}
      </section>

      <div className="grid gap-6 lg:grid-cols-[2fr_1fr]">
        <div className="space-y-6">
          {can(staff, "orders.read") && <CustomerOrders profileId={p.id} currency={settings.currency} timezone={settings.timezone} />}
          <AccountDeliveryForm
            profileId={p.id}
            methods={methods.data ?? []}
            settings={c.account_delivery}
            canEdit={can(staff, "customers.edit_delivery")}
          />
        </div>
        <aside className="space-y-6 text-sm">
          <section className="space-y-1 rounded-md border border-border p-4">
            <h2 className="mb-1 font-medium">Contact and sign-in</h2>
            <p>
              {p.email ?? "No email"}{" "}
              {p.email && <span className={badgeClass(c.auth.email_confirmed_at ? "succeeded" : "pending")}>{c.auth.email_confirmed_at ? "verified" : "unverified"}</span>}
            </p>
            <p>
              {p.phone ?? "No phone"}{" "}
              {p.phone && <span className={badgeClass(c.auth.phone_confirmed_at ? "succeeded" : "pending")}>{c.auth.phone_confirmed_at ? "verified" : "unverified"}</span>}
            </p>
            <p className="text-muted-foreground">Signs in with: {c.auth.providers.length ? c.auth.providers.join(", ") : "—"}</p>
            <p className="text-muted-foreground">Last sign-in: {formatDateTime(c.auth.last_sign_in_at, settings.timezone)}</p>
            <p className="text-muted-foreground" data-testid="active-sessions">Active sessions: {c.auth.active_sessions}</p>
            {can(staff, "customers.block") && !c.is_staff && <CustomerAccess profileId={p.id} status={p.status} />}
          </section>
          <CustomerGroupForm profileId={p.id} groupId={p.customer_group_id} groups={groups.data ?? []} canEdit={can(staff, "customers.edit")} />
          <CustomerInternalForm profileId={p.id} tags={c.internal.tags} notes={c.internal.notes} canEdit={can(staff, "customers.edit")} />
          <section className="space-y-2 rounded-md border border-border p-4">
            <h2 className="font-medium">Addresses</h2>
            {c.addresses.length === 0 && <p className="text-muted-foreground">None saved.</p>}
            {c.addresses.map((a) => (
              <address key={a.id} className="not-italic text-muted-foreground">
                {a.is_default && <span className="mr-1 text-xs font-medium text-foreground">Default</span>}
                {a.label && <span className="block text-foreground">{a.label}</span>}
                <span className="block">{a.full_name}, {a.line1}{a.line2 ? `, ${a.line2}` : ""}</span>
                <span className="block">{[a.postal_code, a.city, a.region, a.country].filter(Boolean).join(" ")}</span>
              </address>
            ))}
          </section>
        </aside>
      </div>
    </div>
  );
}
