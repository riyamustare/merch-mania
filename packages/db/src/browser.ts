import { createBrowserClient as createSsrBrowserClient } from "@supabase/ssr";
import type { Database } from "./database.types";
import { readPublicEnv } from "./env";

let client: ReturnType<typeof createSsrBrowserClient<Database>> | undefined;

/** Singleton browser client (anon key + user session). */
export function createBrowserClient() {
  if (!client) {
    const env = readPublicEnv();
    client = createSsrBrowserClient<Database>(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
  }
  return client;
}
