import "server-only";
import { createClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { Database } from "./database.types";

/**
 * Service-role client: bypasses RLS. Only for the ADMIN app's server code and
 * edge functions, and only where a user JWT can't do the job (Auth admin API,
 * background jobs). The storefront must never import this module; an ESLint
 * rule in apps/storefront enforces that.
 *
 * Pass `actorId` so database audit triggers record the human behind the action.
 */
export function createServiceClient(opts: { actorId?: string; requestId?: string } = {}) {
  const env = z
    .object({ NEXT_PUBLIC_SUPABASE_URL: z.url(), SUPABASE_SERVICE_ROLE_KEY: z.string().min(20) })
    .parse({
      NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
      SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
    });
  const headers: Record<string, string> = {};
  if (opts.actorId) headers["x-actor-id"] = opts.actorId;
  if (opts.requestId) headers["x-request-id"] = opts.requestId;
  return createClient<Database>(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers },
  });
}
