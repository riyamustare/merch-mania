import type { CountryCode } from "@ecom/validation";

/** Country assumed for national-format phone numbers, and countries we accept SMS for. */
export const PHONE_DEFAULT_COUNTRY = (process.env.NEXT_PUBLIC_PHONE_DEFAULT_COUNTRY ?? "US") as CountryCode;
export const PHONE_ALLOWED_COUNTRIES = (process.env.PHONE_ALLOWED_COUNTRIES ?? "US,CA")
  .split(",")
  .map((c) => c.trim().toUpperCase())
  .filter(Boolean) as CountryCode[];

export const TURNSTILE_SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? "";
