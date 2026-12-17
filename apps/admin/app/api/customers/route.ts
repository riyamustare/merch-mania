import { customerListFilters } from "@ecom/validation";
import { listRoute } from "@/lib/list-route";

export const GET = listRoute("customers.read", customerListFilters, "admin_customers_list");
