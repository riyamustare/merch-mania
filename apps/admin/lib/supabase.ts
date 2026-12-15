import "server-only";
import { createServerClient } from "@ecom/db/server";
import { requestId } from "@ecom/server";
import { cookies, headers } from "next/headers";
import { ADMIN_AUTH_COOKIE } from "./constants";

/**
 * Per-request client acting as the signed-in STAFF member (anon key + staff
 * JWT). RLS + private.has_permission() apply, and audit triggers record the
 * real actor. Use @ecom/db/service only where a user JWT can't do the job.
 */
export async function createClient() {
  const cookieStore = await cookies();
  const h = await headers();
  return createServerClient(
    {
      getAll: () => cookieStore.getAll(),
      setAll: (toSet) => {
        try {
          for (const { name, value, options } of toSet) cookieStore.set(name, value, options);
        } catch {
          // Server Components can't set cookies; proxy.ts keeps the session fresh.
        }
      },
    },
    { cookieName: ADMIN_AUTH_COOKIE, requestId: requestId(h) },
  );
}
