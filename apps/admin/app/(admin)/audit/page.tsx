import { Forbidden } from "@/components/forbidden";
import { can, requireStaff } from "@/lib/staff";
import { getStoreSettings } from "@/lib/store-settings";
import { createClient } from "@/lib/supabase";
import { AuditList } from "./audit-list";

export default async function AuditPage() {
  const staff = await requireStaff();
  if (!can(staff, "audit.read")) return <Forbidden permission="audit.read" />;
  const supabase = await createClient();
  const [{ data: staffOptions }, settings] = await Promise.all([supabase.rpc("admin_staff_options"), getStoreSettings()]);
  const actors = (staffOptions as unknown as { id: string; email: string; role: string }[] | null) ?? [];
  return <AuditList actors={actors} timezone={settings.timezone} />;
}
