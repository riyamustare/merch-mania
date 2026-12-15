import { z } from "zod";

const publicEnv = z.object({
  NEXT_PUBLIC_SUPABASE_URL: z.url(),
  /** Publishable (anon) key: safe for browsers; RLS always applies. */
  NEXT_PUBLIC_SUPABASE_ANON_KEY: z.string().min(20),
});

export type PublicSupabaseEnv = z.infer<typeof publicEnv>;

/** Next.js inlines NEXT_PUBLIC_* only when referenced literally, so read them explicitly. */
export function readPublicEnv(): PublicSupabaseEnv {
  return publicEnv.parse({
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  });
}
