"use server";

import { CACHE_KEYS, invalidate, syncSupabaseAuthProviders, type ProviderSyncResult } from "@ecom/server";
import { authSettingsUpdate } from "@ecom/validation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { fail, type FormState } from "@/lib/form-state";
import { ForbiddenError, requirePermission } from "@/lib/staff";
import { createClient } from "@/lib/supabase";

export interface AuthSettingsFormState extends FormState {
  sync?: ProviderSyncResult["status"];
}

const flag = (fd: FormData, key: string) => fd.get(key) === "on";

/**
 * Saves shopper auth settings. Three enforcement layers stay in step:
 *   1. storefront UI reads the (Redis-cached) settings: invalidated here,
 *   2. storefront server actions re-check them,
 *   3. Supabase Auth: Management API sync (hosted) + auth hooks (always).
 * The DB function enforces "at least one method" and the typed confirmation
 * when customers would be locked out, and writes the audit entry.
 */
export async function saveAuthSettings(_prev: AuthSettingsFormState, fd: FormData): Promise<AuthSettingsFormState> {
  try {
    await requirePermission("settings.auth", { fresh: true });
  } catch (err) {
    if (err instanceof ForbiddenError) return fail("You don't have permission to change authentication settings.");
    throw err;
  }

  const parsed = authSettingsUpdate.safeParse({
    emailEnabled: flag(fd, "emailEnabled"),
    phoneEnabled: flag(fd, "phoneEnabled"),
    emailSignupEnabled: flag(fd, "emailEnabled") && flag(fd, "emailSignupEnabled"),
    phoneSignupEnabled: flag(fd, "phoneEnabled") && flag(fd, "phoneSignupEnabled"),
    requireEmailVerification: flag(fd, "requireEmailVerification"),
    requirePhoneVerification: flag(fd, "requirePhoneVerification"),
    signupEnabled: flag(fd, "signupEnabled"),
    confirmation: (fd.get("confirmation") as string | null) ?? undefined,
  });
  if (!parsed.success) {
    return fail(parsed.error.issues[0]?.message ?? "Invalid settings.", { fieldErrors: z.flattenError(parsed.error).fieldErrors });
  }
  const s = parsed.data;

  const supabase = await createClient();
  const { error } = await supabase.rpc("admin_update_auth_settings", {
    p_email_enabled: s.emailEnabled,
    p_phone_enabled: s.phoneEnabled,
    p_email_signup_enabled: s.emailSignupEnabled,
    p_phone_signup_enabled: s.phoneSignupEnabled,
    p_require_email_verification: s.requireEmailVerification,
    p_require_phone_verification: s.requirePhoneVerification,
    p_signup_enabled: s.signupEnabled,
    ...(s.confirmation ? { p_confirmation: s.confirmation.trim() } : {}),
  });
  if (error) {
    if (error.code === "P0001" && error.message.startsWith("confirmation required")) {
      return fail(`Type the confirmation phrase exactly to continue (${error.message.replace("confirmation required: ", "")}).`, {
        fieldErrors: { confirmation: ["Confirmation phrase doesn't match."] },
      });
    }
    if (error.code === "23514") return fail("At least one login method must stay enabled.");
    if (error.code === "42501") return fail("You don't have permission to change authentication settings.");
    console.error("admin_update_auth_settings failed", error);
    return fail("Couldn't save settings. Please try again.");
  }

  // Layer 1: storefronts see the change immediately, not after the 60s TTL.
  await invalidate(CACHE_KEYS.authSettings).catch((err: unknown) => {
    console.error("auth settings cache invalidation failed (TTL will expire it)", err);
  });

  // Layer 3: mirror into Supabase Auth itself (hosted projects).
  const sync = await syncSupabaseAuthProviders(s);
  await supabase.rpc("admin_log_auth_provider_sync", { p_result: sync });

  revalidatePath("/settings/auth");
  const syncNote =
    sync.status === "synced" ? "Supabase Auth providers updated."
    : sync.status === "skipped" ? "Supabase Auth sync skipped (Management API not configured); auth hooks still enforce the settings."
    : "Warning: couldn't update Supabase Auth providers. Auth hooks still enforce the settings; retry or check logs.";
  return { status: "success", message: `Settings saved. ${syncNote}`, sync: sync.status };
}
