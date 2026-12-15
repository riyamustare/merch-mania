import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase";

/** OAuth (staff SSO) callback: exchange the code, then continue to the TOTP step. */
export async function GET(request: NextRequest) {
  const code = request.nextUrl.searchParams.get("code");
  if (!code) return NextResponse.redirect(new URL("/login?error=sso_failed", request.url));
  const supabase = await createClient();
  const { error } = await supabase.auth.exchangeCodeForSession(code);
  if (error) return NextResponse.redirect(new URL("/login?error=sso_failed", request.url));
  return NextResponse.redirect(new URL("/login/mfa", request.url));
}
