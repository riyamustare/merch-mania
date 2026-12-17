import { Forbidden } from "@/components/forbidden";
import { can, requireStaff } from "@/lib/staff";
import { getStoreSettings } from "@/lib/store-settings";
import { createClient } from "@/lib/supabase";
import { CustomersList } from "./customers-list";

export default async function CustomersPage() {
  const staff = await requireStaff();
  if (!can(staff, "customers.read")) return <Forbidden permission="customers.read" />;
  const [settings, groups] = await Promise.all([
    getStoreSettings(),
    createClient().then((s) => s.from("customer_groups").select("id, name").order("name")),
  ]);
  return <CustomersList groups={groups.data ?? []} currency={settings.currency} timezone={settings.timezone} canBulkDelivery={can(staff, "customers.edit_delivery")} />;
}
