// Well-known local Supabase CLI keys (not secrets); override in CI if needed.
export const SUPABASE_URL = process.env.SUPABASE_URL ?? "http://127.0.0.1:54321";
export const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY ?? "sb_publishable_ACJWlzQHlZjBrEguHvfOxg_3BJgxAaH";
export const SUPABASE_SERVICE_ROLE_KEY =
  process.env.SUPABASE_SERVICE_ROLE_KEY ??
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU";
export const MAILPIT_URL = process.env.MAILPIT_URL ?? "http://127.0.0.1:54324";
export const UPSTASH_URL = process.env.UPSTASH_REDIS_REST_URL ?? "http://127.0.0.1:8079";
export const UPSTASH_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN ?? "local-upstash-token";
export const STOREFRONT_URL = process.env.STOREFRONT_URL ?? "http://127.0.0.1:3000";
export const ADMIN_URL = process.env.ADMIN_URL ?? "http://127.0.0.1:3001";

export const STAFF_PASSWORD = "Password123!";
/** Supabase `test_otp` numbers (supabase/config.jsonc): code is always 123456. */
export const TEST_PHONE_SIGNUP = "+14155550100";
export const TEST_PHONE_EXISTING = "+14155550101";
export const TEST_OTP = "123456";
