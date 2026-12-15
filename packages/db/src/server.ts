import "server-only";
import { createServerClient as createSsrClient, type CookieOptions } from "@supabase/ssr";
import type { Database } from "./database.types";
import { readPublicEnv } from "./env";

export interface CookieAdapter {
  getAll(): { name: string; value: string }[];
  setAll(cookies: { name: string; value: string; options: CookieOptions }[]): void;
}

/**
 * Per-request server client acting as the signed-in user (anon key + user JWT
 * from cookies), so RLS always applies. Never cache this across requests.
 * The app passes a cookie adapter (Next's `cookies()`), keeping this package
 * framework-agnostic.
 */
export function createServerClient(
  cookies: CookieAdapter,
  opts: { requestId?: string; cookieName?: string; secureCookies?: boolean } = {},
) {
  const env = readPublicEnv();
  return createSsrClient<Database>(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, {
    cookies,
    // Distinct cookie names per app: storefront and admin sessions never mix,
    // even where they share a cookie scope (e.g. localhost:3000 / :3001).
    cookieOptions: {
      ...(opts.cookieName ? { name: opts.cookieName } : {}),
      sameSite: "lax",
      secure: opts.secureCookies ?? process.env.NODE_ENV === "production",
      path: "/",
    },
    global: { headers: opts.requestId ? { "x-request-id": opts.requestId } : {} },
  });
}

export type ServerSupabaseClient = ReturnType<typeof createServerClient>;

/** Cookie-less anon client for cacheable public reads (ISR / route handlers). */
export function createPublicClient() {
  const env = readPublicEnv();
  return createSsrClient<Database>(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, {
    cookies: { getAll: () => [], setAll: () => undefined },
  });
}
