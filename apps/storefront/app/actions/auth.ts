"use server";

import { isMethodAllowed, methodDisabledMessage, type AuthIntent } from "@ecom/core";
import { checkRateLimit, clientIp, rateLimitMessage } from "@ecom/server";
import { emailSignIn, emailSignUp, otpCode, password, passwordResetRequest, phoneOtpRequest } from "@ecom/validation";
import { z } from "zod";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getAuthSettings } from "@/lib/auth-settings";
import { PHONE_ALLOWED_COUNTRIES, PHONE_DEFAULT_COUNTRY } from "@/lib/env";
import { fail, type FormState } from "@/lib/form-state";
import { siteOrigin } from "@/lib/origin";
import { safeNext } from "@/lib/safe-redirect";
import { createClient } from "@/lib/supabase";

/*
 * Every action re-checks the admin's auth settings on the server (layer 2 of the
 * toggle), so a stale page or a hand-crafted POST can't use a disabled method.
 * Supabase Auth hooks (layer 3) back this up inside the auth server itself.
 */

const phoneSchema = phoneOtpRequest({ defaultCountry: PHONE_DEFAULT_COUNTRY, allowedCountries: PHONE_ALLOWED_COUNTRIES });

function str(fd: FormData, key: string): string | undefined {
  const v = fd.get(key);
  return typeof v === "string" && v !== "" ? v : undefined;
}

async function ip(): Promise<string> {
  return clientIp(await headers());
}

/** Messages from our auth hooks (403) are safe and useful to show; everything else is generic. */
function hookMessage(err: { status?: number | undefined; message: string }): string | null {
  return err.status === 403 && /disabled|blocked/i.test(err.message) ? err.message : null;
}

// ---------------------------------------------------------------------------- email + password

export async function signInWithEmail(_prev: FormState, fd: FormData): Promise<FormState> {
  const parsed = emailSignIn.safeParse({ email: str(fd, "email"), password: str(fd, "password"), captchaToken: str(fd, "captchaToken") });
  if (!parsed.success) return fail("Check the highlighted fields.", { fieldErrors: z.flattenError(parsed.error).fieldErrors });

  if (!isMethodAllowed(await getAuthSettings(), "email", "signin")) return fail(methodDisabledMessage("email", "signin"));

  const rl = await checkRateLimit("auth.password", { ip: await ip(), identifier: parsed.data.email });
  if (!rl.ok) return fail(rateLimitMessage(rl));

  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithPassword({
    email: parsed.data.email,
    password: parsed.data.password,
    ...(parsed.data.captchaToken ? { options: { captchaToken: parsed.data.captchaToken } } : {}),
  });
  if (error) {
    if (error.code === "email_not_confirmed") return fail("Please confirm your email address first. Check your inbox for the link.");
    return fail(hookMessage(error) ?? "Incorrect email or password.");
  }
  redirect(safeNext(str(fd, "next")));
}

export async function signUpWithEmail(_prev: FormState, fd: FormData): Promise<FormState> {
  const parsed = emailSignUp.safeParse({
    email: str(fd, "email"),
    password: str(fd, "password"),
    fullName: str(fd, "fullName"),
    captchaToken: str(fd, "captchaToken"),
  });
  if (!parsed.success) return fail("Check the highlighted fields.", { fieldErrors: z.flattenError(parsed.error).fieldErrors });

  if (!isMethodAllowed(await getAuthSettings(), "email", "signup")) return fail(methodDisabledMessage("email", "signup"));

  const rl = await checkRateLimit("auth.signup", { ip: await ip(), identifier: parsed.data.email });
  if (!rl.ok) return fail(rateLimitMessage(rl));

  const supabase = await createClient();
  const { data, error } = await supabase.auth.signUp({
    email: parsed.data.email,
    password: parsed.data.password,
    options: {
      emailRedirectTo: `${await siteOrigin()}/auth/confirm?next=/account`,
      data: { full_name: parsed.data.fullName ?? "" },
      ...(parsed.data.captchaToken ? { captchaToken: parsed.data.captchaToken } : {}),
    },
  });
  if (error) {
    if (error.code === "weak_password") return fail(error.message, { fieldErrors: { password: [error.message] } });
    return fail(hookMessage(error) ?? "We couldn't create your account. Please try again.");
  }
  // Auto-confirm (verification off) returns a session straight away.
  if (data.session) redirect("/account");
  // Same message whether or not the email already exists (no account enumeration).
  return { status: "success", message: "Check your email for a link to confirm your account." };
}

export async function requestPasswordReset(_prev: FormState, fd: FormData): Promise<FormState> {
  const parsed = passwordResetRequest.safeParse({ email: str(fd, "email"), captchaToken: str(fd, "captchaToken") });
  if (!parsed.success) return fail("Enter a valid email address.", { fieldErrors: z.flattenError(parsed.error).fieldErrors });
  if (!isMethodAllowed(await getAuthSettings(), "email", "signin")) return fail(methodDisabledMessage("email", "signin"));

  const rl = await checkRateLimit("auth.password_reset", { ip: await ip(), identifier: parsed.data.email });
  if (!rl.ok) return fail(rateLimitMessage(rl));

  const supabase = await createClient();
  await supabase.auth.resetPasswordForEmail(parsed.data.email, {
    redirectTo: `${await siteOrigin()}/auth/confirm?next=/reset-password`,
    ...(parsed.data.captchaToken ? { captchaToken: parsed.data.captchaToken } : {}),
  });
  return { status: "success", message: "If an account exists for that email, we've sent a reset link." };
}

/** Sets a new password for the signed-in user (after a recovery link, or when linking email). */
export async function updatePassword(_prev: FormState, fd: FormData): Promise<FormState> {
  const parsed = password.safeParse(str(fd, "password"));
  if (!parsed.success) return fail("Choose a stronger password.", { fieldErrors: { password: parsed.error.issues.map((i) => i.message) } });
  if (str(fd, "confirm") !== parsed.data) return fail("Passwords don't match.", { fieldErrors: { confirm: ["Passwords don't match."] } });

  const supabase = await createClient();
  const { error } = await supabase.auth.updateUser({ password: parsed.data });
  if (error) {
    if (error.code === "reauthentication_needed") return fail("For your security, sign in again before changing your password.");
    if (error.code === "same_password") return fail("Choose a password you haven't used before.");
    return fail(error.code === "weak_password" ? error.message : "We couldn't update your password.");
  }
  const next = str(fd, "next");
  if (next) redirect(safeNext(next));
  return { status: "success", message: "Password updated." };
}

// ---------------------------------------------------------------------------- phone OTP

async function sendOtp(fd: FormData, intent: AuthIntent): Promise<FormState> {
  const parsed = phoneSchema.safeParse({ phone: str(fd, "phone"), captchaToken: str(fd, "captchaToken") });
  if (!parsed.success) return fail("Check your phone number.", { step: "request", fieldErrors: z.flattenError(parsed.error).fieldErrors });

  if (!isMethodAllowed(await getAuthSettings(), "phone", intent)) return fail(methodDisabledMessage("phone", intent), { step: "request" });

  const rl = await checkRateLimit("auth.otp_send", { ip: await ip(), identifier: parsed.data.phone });
  if (!rl.ok) return fail(rateLimitMessage(rl), { step: "request" });

  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithOtp({
    phone: parsed.data.phone,
    options: {
      shouldCreateUser: intent === "signup",
      channel: "sms",
      ...(parsed.data.captchaToken ? { captchaToken: parsed.data.captchaToken } : {}),
    },
  });
  if (error) {
    const hooked = hookMessage(error);
    if (hooked) return fail(hooked, { step: "request" });
    // Unknown number on sign-in: continue to the code step anyway, so the form
    // doesn't reveal which numbers have accounts. Real send failures are logged.
    // Supabase's per-number resend interval (auth.sms.max_frequency).
    if (error.code === "over_sms_send_rate_limit") {
      return fail("A code was just sent to this number. Wait a few seconds, then try again.", { step: "request" });
    }
    if (!(intent === "signin" && /signups not allowed|user not found/i.test(error.message))) {
      console.error("otp send failed", error.code, error.message);
      return fail("We couldn't send a code right now. Please try again.", { step: "request" });
    }
  }
  return { status: "success", step: "verify", phone: parsed.data.phone, message: "We've sent a 6-digit code to your phone." };
}

export async function requestPhoneSignInOtp(_prev: FormState, fd: FormData): Promise<FormState> {
  return sendOtp(fd, "signin");
}

export async function requestPhoneSignUpOtp(_prev: FormState, fd: FormData): Promise<FormState> {
  return sendOtp(fd, "signup");
}

export async function verifyPhoneOtp(_prev: FormState, fd: FormData): Promise<FormState> {
  const phone = phoneSchema.shape.phone.safeParse(str(fd, "phone"));
  const code = otpCode.safeParse(str(fd, "code"));
  if (!phone.success) return fail("Start again with your phone number.", { step: "request" });
  if (!code.success) return fail("Enter the 6-digit code.", { step: "verify", phone: phone.data, fieldErrors: { code: ["Enter the 6-digit code."] } });

  if (!isMethodAllowed(await getAuthSettings(), "phone", "signin")) return fail(methodDisabledMessage("phone", "signin"), { step: "request" });

  const rl = await checkRateLimit("auth.otp_verify", { ip: await ip(), identifier: phone.data });
  if (!rl.ok) return fail(rateLimitMessage(rl), { step: "verify", phone: phone.data });

  const supabase = await createClient();
  const { error } = await supabase.auth.verifyOtp({ phone: phone.data, token: code.data, type: "sms" });
  if (error) return fail(hookMessage(error) ?? "That code is incorrect or has expired.", { step: "verify", phone: phone.data });
  redirect(safeNext(str(fd, "next")));
}

// ---------------------------------------------------------------------------- session

export async function signOut(): Promise<void> {
  const supabase = await createClient();
  await supabase.auth.signOut({ scope: "local" });
  redirect("/login");
}
