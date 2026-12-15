import type { EmailOtpType } from "@supabase/supabase-js";
import { NextResponse, type NextRequest } from "next/server";
import { siteOrigin } from "@/lib/origin";
import { safeNext } from "@/lib/safe-redirect";
import { createClient } from "@/lib/supabase";

const TYPES = new Set<EmailOtpType>(["signup", "email", "recovery", "email_change", "invite"]);

/**
 * Landing point for email links (confirm signup, password recovery, email
 * change). Exchanges the one-time token hash for a session cookie.
 * (No magic-link type: email sign-in is password-only.)
 */
export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;
  const tokenHash = searchParams.get("token_hash");
  const type = searchParams.get("type");
  const next = safeNext(searchParams.get("next"));

  // Redirect on the configured public origin: request.url can report a
  // different host (e.g. localhost vs 127.0.0.1), which would drop the cookie.
  const origin = await siteOrigin();
  const fail = (code: string) => NextResponse.redirect(new URL(`/login?error=${code}`, origin));
  if (!tokenHash || !type || !TYPES.has(type)) return fail("link_invalid");

  const supabase = await createClient();
  const { error } = await supabase.auth.verifyOtp({ type, token_hash: tokenHash });
  if (error) {
    const url = new URL("/login", origin);
    url.searchParams.set("error", error.status === 403 ? "hook" : "link_invalid");
    if (error.status === 403) url.searchParams.set("error_description", error.message);
    return NextResponse.redirect(url);
  }
  return NextResponse.redirect(new URL(next, origin));
}
