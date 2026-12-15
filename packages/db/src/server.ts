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
export function createServerClient(cookies: CookieAdapter, opts: { requestId?: string } = {}) {
  const env = readPublicEnv();
  return createSsrClient<Database>(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, {
    cookies,
    global: { headers: opts.requestId ? { "x-request-id": opts.requestId } : {} },
  });
}

/** Cookie-less anon client for cacheable public reads (ISR / route handlers). */
export function createPublicClient() {
  const env = readPublicEnv();
  return createSsrClient<Database>(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, {
    cookies: { getAll: () => [], setAll: () => undefined },
  });
}
