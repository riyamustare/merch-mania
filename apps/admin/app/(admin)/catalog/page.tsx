import { Forbidden } from "@/components/forbidden";
import { getStoreSettings } from "@/lib/store-settings";
import { can, requireStaff } from "@/lib/staff";
import { createClient } from "@/lib/supabase";
import { ProductsList } from "./products-list";

export default async function CatalogPage() {
  const staff = await requireStaff();
  if (!can(staff, "catalog.read")) return <Forbidden permission="catalog.read" />;
  const supabase = await createClient();
  const [{ data: categories }, settings] = await Promise.all([
    supabase.from("categories").select("id, name").order("name"),
    getStoreSettings(),
  ]);
  return <ProductsList categories={categories ?? []} currency={settings.currency} timezone={settings.timezone} canWrite={can(staff, "catalog.write")} />;
}
