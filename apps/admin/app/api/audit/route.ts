import { auditListFilters } from "@ecom/validation";
import { listRoute } from "@/lib/list-route";

export const GET = listRoute("audit.read", auditListFilters, "admin_audit_list");
