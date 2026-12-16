import "server-only";
import { checkRateLimit, clientIp, type LimitName } from "@ecom/server";
import { cartToken } from "@ecom/validation";
import type { PostgrestError } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import type { NextRequest } from "next/server";
import { errorMessage, type ApiError } from "./checkout-types";

/** Guest cart capability (httpOnly). Signed-in shoppers use their account cart instead. */
export const CART_COOKIE = "cart_token";
/** Item count for the header badge. Readable by JS; carries nothing sensitive. */
export const CART_COUNT_COOKIE = "cart_count";
const CART_MAX_AGE = 60 * 60 * 24 * 30; // matches private.purge_guest_carts

export async function readCartToken(): Promise<string | null> {
  const raw = (await cookies()).get(CART_COOKIE)?.value;
  return raw && cartToken.safeParse(raw).success ? raw : null;
}

/**
 * Keeps the cookies in step with the cart the database resolved. `token` is
 * null for signed-in shoppers (account cart, guest cart merged into it).
 */
export async function syncCartCookies(view: { token: string | null; item_count: number }) {
  const jar = await cookies();
  const secure = process.env.NODE_ENV === "production";
  if (view.token) {
    jar.set(CART_COOKIE, view.token, { httpOnly: true, sameSite: "lax", secure, path: "/", maxAge: CART_MAX_AGE });
  } else if (jar.has(CART_COOKIE)) {
    jar.delete(CART_COOKIE);
  }
  jar.set(CART_COUNT_COOKIE, String(view.item_count), { httpOnly: false, sameSite: "lax", secure, path: "/", maxAge: CART_MAX_AGE });
}

const STATUS: Record<string, number> = {
  invalid_request: 400, invalid_quantity: 400, invalid_address: 400, contact_required: 400,
  customer_blocked: 403, order_not_found: 404,
};

export function apiError(code: string, status: number, detail?: Record<string, unknown> | null): Response {
  const body: ApiError = { error: code, message: errorMessage(code), detail: detail ?? null };
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

function parseDetail(raw: string | null | undefined): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/**
 * RPCs raise SQLSTATE P0001 with the error code as the message and JSON detail
 * (see private.checkout_error). Anything else is unexpected: logged, generic 500.
 */
export function rpcErrorResponse(error: PostgrestError, context: string): Response {
  if (error.code === "P0001" && /^[a-z_]+$/.test(error.message)) {
    return apiError(error.message, STATUS[error.message] ?? 409, parseDetail(error.details));
  }
  console.error(JSON.stringify({ level: "error", msg: `${context} failed`, code: error.code, error: error.message }));
  return apiError("unavailable", 500);
}

/**
 * CSRF defence for the JSON endpoints: browsers always send Origin on POST.
 * Cookies are SameSite=Lax too, but Lax still allows same-site subdomains.
 */
export function sameOrigin(request: NextRequest): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  const allowed = new Set<string>([request.nextUrl.origin]);
  if (process.env.SITE_URL) allowed.add(new URL(process.env.SITE_URL).origin);
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  if (host) {
    const proto = request.headers.get("x-forwarded-proto") ?? request.nextUrl.protocol.replace(":", "");
    allowed.add(`${proto}://${host}`);
  }
  return allowed.has(origin);
}

/** Origin check + JSON body + rate limit, shared by every mutating route. */
export async function guardPost(request: NextRequest, limit: LimitName, identifier: string | null): Promise<Response | { body: unknown }> {
  if (!sameOrigin(request)) return apiError("forbidden", 403);
  const rl = await checkRateLimit(limit, { ip: clientIp(request.headers), identifier: identifier ?? undefined });
  if (!rl.ok) {
    const res = apiError("rate_limited", 429);
    res.headers.set("retry-after", String(rl.retryAfterSeconds));
    return res;
  }
  try {
    return { body: await request.json() };
  } catch {
    return apiError("invalid_request", 400);
  }
}
