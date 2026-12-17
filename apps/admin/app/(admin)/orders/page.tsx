import { Forbidden } from "@/components/forbidden";
import { can, requireStaff } from "@/lib/staff";
import { getStoreSettings } from "@/lib/store-settings";
import { createClient } from "@/lib/supabase";
import { OrdersList } from "./orders-list";

export default async function OrdersPage() {
  const staff = await requireStaff();
  if (!can(staff, "orders.read")) return <Forbidden permission="orders.read" />;
  const [settings, methods] = await Promise.all([
    getStoreSettings(),
    createClient().then((s) => s.from("delivery_methods").select("id, name").order("sort_order")),
  ]);
  return (
    <OrdersList
      methods={methods.data ?? []}
      currency={settings.currency}
      timezone={settings.timezone}
      canEdit={can(staff, "orders.edit")}
      canFulfil={can(staff, "orders.fulfil")}
      canCreate={can(staff, "orders.create")}
    />
  );
}
