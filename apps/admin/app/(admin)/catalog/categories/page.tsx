import { Forbidden } from "@/components/forbidden";
import { can, requireStaff } from "@/lib/staff";
import { createClient } from "@/lib/supabase";
import { CategoriesManager } from "./categories-manager";

export default async function CategoriesPage() {
  const staff = await requireStaff();
  if (!can(staff, "catalog.read")) return <Forbidden permission="catalog.read" />;
  const supabase = await createClient();
  const { data } = await supabase
    .from("categories")
    .select("id, name, slug, parent_id, description, sort_order, is_active, product_categories(count)")
    .order("sort_order")
    .order("name");
  const categories = (data ?? []).map(({ product_categories, ...c }) => ({ ...c, products: product_categories[0]?.count ?? 0 }));
  return <CategoriesManager categories={categories} canWrite={can(staff, "catalog.write")} />;
}
