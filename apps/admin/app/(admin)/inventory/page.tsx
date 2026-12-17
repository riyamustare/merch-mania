import { Forbidden } from "@/components/forbidden";
import { can, requireStaff } from "@/lib/staff";
import { createClient } from "@/lib/supabase";
import { InventoryList } from "./inventory-list";

export default async function InventoryPage() {
  const staff = await requireStaff();
  if (!can(staff, "inventory.read")) return <Forbidden permission="inventory.read" />;
  const supabase = await createClient();
  const { data: locations } = await supabase.from("inventory_locations").select("id, name, code, is_active").order("code");
  return <InventoryList locations={locations ?? []} canAdjust={can(staff, "inventory.adjust")} />;
}
