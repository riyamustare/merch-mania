import { checkRateLimit, clientIp } from "@ecom/server";
import { searchQuery } from "@ecom/validation";
import type { NextRequest } from "next/server";
import { getSuggestions } from "@/lib/catalog";

/** Type-ahead suggestions for the search box. Cached per query; rate-limited per IP. */
export async function GET(request: NextRequest) {
  const parsed = searchQuery.safeParse(request.nextUrl.searchParams.get("q") ?? "");
  const q = parsed.success ? parsed.data.toLowerCase() : "";
  if (q.length < 2) return Response.json([], { headers: { "cache-control": "public, s-maxage=3600" } });

  const rl = await checkRateLimit("catalog.search", { ip: clientIp(request.headers) });
  if (!rl.ok) return Response.json([], { status: 429, headers: { "retry-after": String(rl.retryAfterSeconds) } });

  return Response.json(await getSuggestions(q), { headers: { "cache-control": "public, max-age=60, s-maxage=300" } });
}
