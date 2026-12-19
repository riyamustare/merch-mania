import { Forbidden } from "@/components/forbidden";
import { can, requireStaff } from "@/lib/staff";
import { getStoreSettings } from "@/lib/store-settings";
import { createClient } from "@/lib/supabase";
import { ManualOrderForm } from "./manual-order-form";

export default async function NewOrderPage() {
  const staff = await requireStaff();
  if (!can(staff, "orders.create")) return <Forbidden permission="orders.create" />;
  const supabase = await createClient();
  const [{ data: methods }, settings, { data: payments }] = await Promise.all([
    supabase.from("delivery_methods").select("id, name, type").eq("is_active", true).order("sort_order"),
    getStoreSettings(),
    // Read fresh (not the cached settings): the gateway switch must apply at once.
    supabase.from("store_settings").select("card_provider").single(),
  ]);
  const cardProvider = payments?.card_provider === "razorpay" ? "razorpay" : "stripe";
  return (
    <div className="max-w-4xl space-y-4">
      <h1 className="text-2xl font-semibold">New phone order</h1>
      <p className="text-sm text-muted-foreground">
        Placed through the same checkout rules as the storefront: the customer&apos;s delivery restrictions, discounts and stock all apply.
      </p>
      <ManualOrderForm methods={methods ?? []} currency={settings.currency} cardProvider={cardProvider} canSearchStock={can(staff, "inventory.read")} />
    </div>
  );
}
