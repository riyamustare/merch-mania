import { productListFilters } from "@ecom/validation";
import { listRoute } from "@/lib/list-route";

export const GET = listRoute("catalog.read", productListFilters, "admin_products_list");
