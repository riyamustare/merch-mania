"use server";

import { checkRateLimit, clientIp, rateLimitMessage } from "@ecom/server";
import { emailSignIn, otpCode } from "@ecom/validation";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { LAST_SEEN_COOKIE } from "@/lib/constants";
import { fail, type FormState } from "@/lib/form-state";
import { createClient } from "@/lib/supabase";

const GENERIC_LOGIN_ERROR = "Incorrect email or password, or this account has no admin access.";

async function markActive() {
  (await cookies()).set(LAST_SEEN_COOKIE, String(Date.now()), {
    httpOnly: true,
    sameSite: "strict",
    secure: process.env.NODE_ENV === "production",
    path: "/",
  });
}

/** Step 1: email + password. Non-staff accounts are signed straight back out. */
export async function staffSignIn(_prev: FormState, fd: FormData): Promise<FormState> {
  const parsed = emailSignIn.safeParse({ email: fd.get("email"), password: fd.get("password") });
  if (!parsed.success) return fail("Enter your email and password.", { fieldErrors: z.flattenError(parsed.error).fieldErrors });

  const rl = await checkRateLimit("admin.login", { ip: clientIp(await headers()), identifier: parsed.data.email });
  if (!rl.ok) return fail(rateLimitMessage(rl));

  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithPassword(parsed.data);
  if (error) return fail(GENERIC_LOGIN_ERROR);

  const { data } = await supabase.auth.getClaims();
  if (typeof data?.claims.staff_role !== "string") {
    await supabase.auth.signOut({ scope: "local" });
    return fail(GENERIC_LOGIN_ERROR);
  }
  await markActive();
  redirect("/login/mfa");
}

export interface EnrollState extends FormState {
  factorId?: string;
  qrCode?: string;
  secret?: string;
}

async function requireAal1Staff() {
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  if (!data?.claims || typeof data.claims.staff_role !== "string") return null;
  return { supabase, userId: data.claims.sub };
}

/** Step 2a (first login): enrol a TOTP authenticator. */
export async function startTotpEnrollment(_prev: EnrollState): Promise<EnrollState> {
  const ctx = await requireAal1Staff();
  if (!ctx) redirect("/login");

  // Clean up abandoned (unverified) enrolments so they don't pile up.
  const { data: factors } = await ctx.supabase.auth.mfa.listFactors();
  for (const f of factors?.all ?? []) {
    if (f.factor_type === "totp" && f.status === "unverified") await ctx.supabase.auth.mfa.unenroll({ factorId: f.id });
  }

  const { data, error } = await ctx.supabase.auth.mfa.enroll({
    factorType: "totp",
    friendlyName: `Authenticator ${new Date().toISOString().slice(0, 16)}`,
  });
  if (error) return fail("Couldn't start authenticator setup. Please try again.");
  return { status: "success", factorId: data.id, qrCode: data.totp.qr_code, secret: data.totp.secret };
}

/** Step 2b: verify a TOTP code → session becomes aal2. */
export async function verifyTotp(prev: EnrollState, fd: FormData): Promise<EnrollState> {
  const ctx = await requireAal1Staff();
  if (!ctx) redirect("/login");

  const factorId = z.uuid().safeParse(fd.get("factorId"));
  const code = otpCode.safeParse(fd.get("code"));
  if (!factorId.success) return fail("Start again.");
  if (!code.success) return { ...prev, ...fail("Enter the 6-digit code from your authenticator app.", { fieldErrors: { code: ["Enter 6 digits."] } }) };

  const rl = await checkRateLimit("admin.mfa_verify", { ip: clientIp(await headers()), identifier: ctx.userId });
  if (!rl.ok) return { ...prev, ...fail(rateLimitMessage(rl)) };

  const { error } = await ctx.supabase.auth.mfa.challengeAndVerify({ factorId: factorId.data, code: code.data });
  if (error) return { ...prev, ...fail("That code didn't match. Check your device's clock and try again.") };

  await ctx.supabase.rpc("staff_record_login");
  await markActive();
  redirect("/");
}

/** Optional staff SSO (Google Workspace / Azure). TOTP is still required afterwards. */
export async function startSso(): Promise<void> {
  const provider = process.env.NEXT_PUBLIC_STAFF_SSO_PROVIDER;
  if (provider !== "google" && provider !== "azure") redirect("/login?error=sso_disabled");
  const supabase = await createClient();
  const h = await headers();
  const origin = process.env.ADMIN_URL ?? `${h.get("x-forwarded-proto") ?? "http"}://${h.get("host") ?? "localhost:3001"}`;
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider,
    options: { redirectTo: `${origin}/auth/callback`, ...(provider === "azure" ? { scopes: "email" } : {}) },
  });
  if (error) redirect("/login?error=sso_failed");
  redirect(data.url);
}

export async function staffSignOut(reason?: string): Promise<void> {
  const supabase = await createClient();
  await supabase.auth.signOut({ scope: "local" });
  (await cookies()).delete(LAST_SEEN_COOKIE);
  redirect(reason ? `/login?reason=${encodeURIComponent(reason)}` : "/login");
}
