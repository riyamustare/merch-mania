import { Forbidden } from "@/components/forbidden";
import { can, requireStaff } from "@/lib/staff";
import { createClient } from "@/lib/supabase";
import { BulkDeliveryForm } from "./bulk-delivery-form";

export default async function BulkDeliveryPage() {
  const staff = await requireStaff();
  if (!can(staff, "customers.edit_delivery")) return <Forbidden permission="customers.edit_delivery" />;
  const supabase = await createClient();
  const [groups, methods] = await Promise.all([
    supabase.from("customer_groups").select("id, name").order("name"),
    supabase.from("delivery_methods").select("id, name, type, is_active").order("sort_order"),
  ]);
  return (
    <div className="max-w-3xl space-y-4">
      <h1 className="text-2xl font-semibold">Bulk account delivery settings</h1>
      <p className="text-sm text-muted-foreground">
        Apply the same delivery settings to many customers at once: everyone with a tag, everyone in a group, or a CSV of emails or
        customer ids. Existing settings for those customers are replaced. Up to 5,000 customers per run.
      </p>
      <BulkDeliveryForm groups={groups.data ?? []} methods={methods.data ?? []} />
    </div>
  );
}
