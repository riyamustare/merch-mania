import { parsePhoneNumberFromString, type CountryCode } from "libphonenumber-js";
import { z } from "zod";

export const uuid = z.uuid();

/** Money is always integer minor units (cents). Never floats. */
export const cents = z.number().int().nonnegative().max(1_000_000_000);

export const currencyCode = z.string().regex(/^[A-Z]{3}$/, "Must be an ISO 4217 code");
export const countryCode = z.string().regex(/^[A-Z]{2}$/, "Must be an ISO 3166-1 alpha-2 code");

export const email = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email({ error: "Enter a valid email address" }).max(254));

/**
 * Password policy: min 8 chars, letters + digits (mirrors the Supabase Auth
 * `password_requirements = letters_digits` setting). Leaked-password checking
 * is done by Supabase Auth (HaveIBeenPwned) on the hosted project.
 */
export const password = z
  .string()
  .min(8, "Use at least 8 characters")
  .max(72, "Use at most 72 characters")
  .regex(/[a-zA-Z]/, "Include at least one letter")
  .regex(/[0-9]/, "Include at least one digit");

/**
 * Phone numbers are normalised to E.164 (+14155550100). A default country lets
 * shoppers type national numbers. `allowedCountries` restricts where we accept
 * numbers from (SMS cost/fraud control).
 */
export function phoneE164(opts: { defaultCountry?: CountryCode; allowedCountries?: readonly CountryCode[] } = {}) {
  return z
    .string()
    .trim()
    .min(1, "Enter a phone number")
    .transform((value, ctx) => {
      const parsed = parsePhoneNumberFromString(value, opts.defaultCountry);
      if (!parsed?.isValid()) {
        ctx.addIssue({ code: "custom", message: "Enter a valid phone number" });
        return z.NEVER;
      }
      if (opts.allowedCountries && (!parsed.country || !opts.allowedCountries.includes(parsed.country))) {
        ctx.addIssue({ code: "custom", message: "Phone numbers from this country are not supported" });
        return z.NEVER;
      }
      return parsed.number; // E.164
    });
}

export const slug = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "Lowercase letters, digits and dashes only");
export type { CountryCode } from "libphonenumber-js";
