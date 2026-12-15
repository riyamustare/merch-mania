import type { CountryCode } from "libphonenumber-js";
import { z } from "zod";
import { email, password, phoneE164 } from "./primitives";

export const emailSignUp = z.object({
  email,
  password,
  fullName: z.string().trim().max(200).optional(),
  captchaToken: z.string().min(1).optional(),
});

export const emailSignIn = z.object({
  email,
  password: z.string().min(1, "Enter your password").max(72),
  captchaToken: z.string().min(1).optional(),
});

export function phoneOtpRequest(opts: { defaultCountry?: CountryCode; allowedCountries?: readonly CountryCode[] } = {}) {
  return z.object({ phone: phoneE164(opts), captchaToken: z.string().min(1).optional() });
}

export const otpCode = z.string().regex(/^[0-9]{6}$/, "Enter the 6-digit code");

export const passwordResetRequest = z.object({ email, captchaToken: z.string().min(1).optional() });

/** Admin → Settings → Authentication. Mirrors the DB CHECK constraints. */
export const authSettingsUpdate = z
  .object({
    emailEnabled: z.boolean(),
    phoneEnabled: z.boolean(),
    emailSignupEnabled: z.boolean(),
    phoneSignupEnabled: z.boolean(),
    requireEmailVerification: z.boolean(),
    requirePhoneVerification: z.boolean(),
    signupEnabled: z.boolean(),
    /** Typed confirmation required when the change would lock customers out. */
    confirmation: z.string().optional(),
  })
  .refine((s) => s.emailEnabled || s.phoneEnabled, {
    error: "At least one login method must stay enabled",
    path: ["emailEnabled"],
  })
  .refine((s) => !s.emailSignupEnabled || s.emailEnabled, {
    error: "Email sign-ups require email login to be enabled",
    path: ["emailSignupEnabled"],
  })
  .refine((s) => !s.phoneSignupEnabled || s.phoneEnabled, {
    error: "Phone sign-ups require phone login to be enabled",
    path: ["phoneSignupEnabled"],
  });
export type AuthSettingsUpdate = z.infer<typeof authSettingsUpdate>;
