import { randomUUID } from "node:crypto";

interface HeaderBag {
  get(name: string): string | null;
}

/**
 * Client IP as seen by our edge (Vercel / load balancer sets x-forwarded-for;
 * the left-most entry is the client). Only trust this behind a proxy that
 * overwrites the header, which is true for Vercel and our LB config.
 */
export function clientIp(headers: HeaderBag): string {
  const xff = headers.get("x-forwarded-for");
  const first = xff?.split(",")[0]?.trim();
  if (first) return first;
  return headers.get("x-real-ip")?.trim() || "unknown";
}

/** Request id that flows app → Postgres (x-request-id header) → jobs. */
export function requestId(headers: HeaderBag): string {
  const incoming = headers.get("x-request-id");
  return incoming && /^[A-Za-z0-9._-]{8,100}$/.test(incoming) ? incoming : randomUUID();
}
