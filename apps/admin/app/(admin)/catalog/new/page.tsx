import Link from "next/link";
import { Forbidden } from "@/components/forbidden";
import { can, requireStaff } from "@/lib/staff";
import { createClient } from "@/lib/supabase";
import { ProductForm } from "../product-form";

export default async function NewProductPage() {
  const staff = await requireStaff();
  if (!can(staff, "catalog.write")) return <Forbidden permission="catalog.write" />;
  const supabase = await createClient();
  const { data: categories } = await supabase.from("categories").select("id, name, parent_id").order("sort_order").order("name");
  return (
    <div className="max-w-2xl space-y-4">
      <p className="text-sm"><Link href="/catalog" className="text-muted-foreground hover:underline">← Products</Link></p>
      <h1 className="text-2xl font-semibold">New product</h1>
      <p className="text-sm text-muted-foreground">It starts as a draft. Add variants and images next, then publish.</p>
      <ProductForm categories={categories ?? []} />
    </div>
  );
}
