import { createPublicClient } from "@ecom/db/server";
import { uuid } from "@ecom/validation";
import type { NextRequest } from "next/server";

/**
 * Live price + stock status for a product's variants (one indexed query).
 * A few seconds of CDN caching absorbs bursts on hot products without showing
 * meaningfully stale stock; checkout re-validates everything server-side.
 */
export async function GET(_request: NextRequest, { params }: RouteContext<"/api/products/[id]/availability">) {
  const { id } = await params;
  if (!uuid.safeParse(id).success) return Response.json({ error: "invalid id" }, { status: 400 });

  const { data, error } = await createPublicClient().rpc("product_availability", { p_product_id: id });
  if (error) {
    console.error("availability failed", id, error.message);
    return Response.json({ error: "unavailable" }, { status: 503, headers: { "cache-control": "no-store" } });
  }
  if (data === null) return Response.json({ error: "not found" }, { status: 404, headers: { "cache-control": "public, s-maxage=30" } });
  return Response.json(data, { headers: { "cache-control": "public, max-age=0, s-maxage=5, stale-while-revalidate=10" } });
}
