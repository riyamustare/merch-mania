import { createBrowserClient as createSsrBrowserClient } from "@supabase/ssr";
import type { Database } from "./database.types";
import { readPublicEnv } from "./env";

type BrowserClient = ReturnType<typeof createSsrBrowserClient<Database>>;
const clients = new Map<string, BrowserClient>();

/**
 * Singleton browser client (anon key + user session), one per cookie name.
 * `autoRefreshToken: false` leaves refreshing to the server (proxy.ts), so a
 * browser tab and the server never race to rotate the same refresh token;
 * callers that live long (e.g. a Realtime feed) re-read the session instead.
 */
export function createBrowserClient(opts: { cookieName?: string; autoRefreshToken?: boolean } = {}): BrowserClient {
  const key = opts.cookieName ?? "";
  let client = clients.get(key);
  if (!client) {
    const env = readPublicEnv();
    client = createSsrBrowserClient<Database>(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, {
      ...(opts.cookieName ? { cookieOptions: { name: opts.cookieName, sameSite: "lax", path: "/" } } : {}),
      ...(opts.autoRefreshToken === false ? { auth: { autoRefreshToken: false } } : {}),
    });
    clients.set(key, client);
  }
  return client;
}
