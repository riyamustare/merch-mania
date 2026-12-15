"use server";

import { checkRateLimit, clientIp, rateLimitMessage } from "@ecom/server";
import { email, otpCode, phoneE164 } from "@ecom/validation";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { PHONE_ALLOWED_COUNTRIES, PHONE_DEFAULT_COUNTRY } from "@/lib/env";
import { fail, type FormState } from "@/lib/form-state";
import { siteOrigin } from "@/lib/origin";
import { createClient } from "@/lib/supabase";

/*
 * Linking a second login method is what makes it safe for the admin to switch
 * a method off later. Changes go through Supabase Auth so they're verified
 * (OTP for phones, confirmation link for emails) before they count.
 */

const phone = phoneE164({ defaultCountry: PHONE_DEFAULT_COUNTRY, allowedCountries: PHONE_ALLOWED_COUNTRIES });

async function requireUser() {
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  return data?.claims ? { supabase, userId: data.claims.sub } : null;
}

export async function startPhoneLink(_prev: FormState, fd: FormData): Promise<FormState> {
  const ctx = await requireUser();
  if (!ctx) return fail("Please sign in again.");
  const parsed = phone.safeParse(fd.get("phone"));
  if (!parsed.success) return fail("Enter a valid phone number.", { step: "request", fieldErrors: { phone: parsed.error.issues.map((i) => i.message) } });

  const rl = await checkRateLimit("auth.otp_send", { ip: clientIp(await headers()), identifier: parsed.data });
  if (!rl.ok) return fail(rateLimitMessage(rl), { step: "request" });

  const { error } = await ctx.supabase.auth.updateUser({ phone: parsed.data });
  if (error) {
    if (error.code === "phone_exists") return fail("That number is already used by another account.", { step: "request" });
    return fail("We couldn't send a code to that number.", { step: "request" });
  }
  return { status: "success", step: "verify", phone: parsed.data, message: "Enter the code we texted you." };
}

export async function verifyPhoneLink(_prev: FormState, fd: FormData): Promise<FormState> {
  const ctx = await requireUser();
  if (!ctx) return fail("Please sign in again.");
  const p = phone.safeParse(fd.get("phone"));
  const code = otpCode.safeParse(fd.get("code"));
  if (!p.success) return fail("Start again with your phone number.", { step: "request" });
  if (!code.success) return fail("Enter the 6-digit code.", { step: "verify", phone: p.data });

  const rl = await checkRateLimit("auth.otp_verify", { ip: clientIp(await headers()), identifier: p.data });
  if (!rl.ok) return fail(rateLimitMessage(rl), { step: "verify", phone: p.data });

  const { error } = await ctx.supabase.auth.verifyOtp({ phone: p.data, token: code.data, type: "phone_change" });
  if (error) return fail("That code is incorrect or has expired.", { step: "verify", phone: p.data });
  revalidatePath("/account");
  return { status: "success", step: "request", message: "Phone number verified and linked." };
}

export async function startEmailLink(_prev: FormState, fd: FormData): Promise<FormState> {
  const ctx = await requireUser();
  if (!ctx) return fail("Please sign in again.");
  const parsed = email.safeParse(fd.get("email"));
  if (!parsed.success) return fail("Enter a valid email address.", { fieldErrors: { email: parsed.error.issues.map((i) => i.message) } });

  const rl = await checkRateLimit("auth.signup", { ip: clientIp(await headers()), identifier: parsed.data });
  if (!rl.ok) return fail(rateLimitMessage(rl));

  const { error } = await ctx.supabase.auth.updateUser(
    { email: parsed.data },
    { emailRedirectTo: `${await siteOrigin()}/auth/confirm?next=/account` },
  );
  if (error) {
    if (error.code === "email_exists") return fail("That email is already used by another account.");
    return fail("We couldn't start the email change.");
  }
  return { status: "success", message: "Check your inbox to confirm the address. Then set a password below to sign in with email." };
}
