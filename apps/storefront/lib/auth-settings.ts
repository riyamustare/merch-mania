import "server-only";
import type { AuthSettings } from "@ecom/core";
import { createPublicClient } from "@ecom/db/server";
import { cached, CACHE_KEYS } from "@ecom/server";
import { connection } from "next/server";
import { cache } from "react";

/**
 * Shopper auth settings: Redis (60s TTL, invalidated by the admin on save) →
 * Postgres. Wrapped in React `cache` so one request reads it at most once.
 * Pages that call this render dynamically (never prerendered at build time).
 */
export const getAuthSettings = cache(async (): Promise<AuthSettings> => {
  // Never bake auth settings into a prerendered page: a toggle must show up within the cache TTL.
  await connection();
  return cached(CACHE_KEYS.authSettings, 60, async () => {
    const { data, error } = await createPublicClient()
      .from("auth_settings")
      .select("email_enabled, phone_enabled, email_signup_enabled, phone_signup_enabled, signup_enabled, require_email_verification, require_phone_verification")
      .single();
    if (error) throw new Error(`auth_settings read failed: ${error.message}`);
    return {
      emailEnabled: data.email_enabled,
      phoneEnabled: data.phone_enabled,
      emailSignupEnabled: data.email_signup_enabled,
      phoneSignupEnabled: data.phone_signup_enabled,
      signupEnabled: data.signup_enabled,
      requireEmailVerification: data.require_email_verification,
      requirePhoneVerification: data.require_phone_verification,
    };
  });
});
