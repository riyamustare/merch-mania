import "server-only";
import { createServerClient } from "@ecom/db/server";
import { requestId } from "@ecom/server";
import { cookies, headers } from "next/headers";
import { connection } from "next/server";

export const STOREFRONT_AUTH_COOKIE = "sb-store-auth-token";

/**
 * Per-request Supabase client acting as the signed-in shopper (anon key + JWT
 * from cookies). RLS always applies. Never use the service role here.
 *
 * Request-time only: supabase-js reads the clock while loading the session,
 * which Cache Components forbids during (runtime) prefetch renders, and
 * per-shopper data must never end up in a prefetch anyway.
 */
export async function createClient() {
  await connection();
  const cookieStore = await cookies();
  const h = await headers();
  return createServerClient(
    {
      getAll: () => cookieStore.getAll(),
      setAll: (toSet) => {
        try {
          for (const { name, value, options } of toSet) cookieStore.set(name, value, options);
        } catch {
          // Called from a Server Component (read-only cookies): proxy.ts refreshes the session instead.
        }
      },
    },
    { cookieName: STOREFRONT_AUTH_COOKIE, requestId: requestId(h) },
  );
}

/** Verified claims of the current shopper (JWT signature checked), or null. */
export async function getShopperClaims() {
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  return data?.claims ?? null;
}
