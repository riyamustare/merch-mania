import { orderListFilters } from "@ecom/validation";
import { listRoute } from "@/lib/list-route";

export const GET = listRoute("orders.read", orderListFilters, "admin_orders_list");
