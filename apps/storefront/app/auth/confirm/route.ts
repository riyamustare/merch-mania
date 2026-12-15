import type { EmailOtpType } from "@supabase/supabase-js";
import { NextResponse, type NextRequest } from "next/server";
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

  const fail = (code: string) => NextResponse.redirect(new URL(`/login?error=${code}`, request.url));
  if (!tokenHash || !type || !TYPES.has(type)) return fail("link_invalid");

  const supabase = await createClient();
  const { error } = await supabase.auth.verifyOtp({ type, token_hash: tokenHash });
  if (error) {
    const url = new URL("/login", request.url);
    url.searchParams.set("error", error.status === 403 ? "hook" : "link_invalid");
    if (error.status === 403) url.searchParams.set("error_description", error.message);
    return NextResponse.redirect(url);
  }
  return NextResponse.redirect(new URL(next, request.url));
}
