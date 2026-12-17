import { inventoryListFilters } from "@ecom/validation";
import { listRoute } from "@/lib/list-route";

export const GET = listRoute("inventory.read", inventoryListFilters, "admin_inventory_list");
