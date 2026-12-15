import "server-only";
import { z } from "zod";

/**
 * Layer 3 of the shopper auth toggle: mirrors auth_settings into Supabase Auth's
 * own config through the Management API, so a disabled provider is refused by
 * Supabase itself (not just by our app and hooks).
 *
 * Grace mode (method on, signups off) leaves the provider ENABLED in Supabase so
 * existing users can still sign in; new signups are refused by the
 * before-user-created hook.
 *
 * Requires SUPABASE_MANAGEMENT_TOKEN (a personal access token or OAuth token,
 * admin server secret) and SUPABASE_PROJECT_REF. When they're absent (local
 * dev, preview) the sync is skipped and reported as such; the hooks still
 * enforce the settings.
 */
export interface ProviderSyncInput {
  emailEnabled: boolean;
  phoneEnabled: boolean;
  requireEmailVerification: boolean;
  requirePhoneVerification: boolean;
}

export type ProviderSyncResult =
  | { status: "synced"; body: Record<string, boolean> }
  | { status: "skipped"; reason: string }
  | { status: "failed"; httpStatus?: number; error: string };

const env = z.object({
  SUPABASE_MANAGEMENT_TOKEN: z.string().min(10),
  SUPABASE_PROJECT_REF: z.string().regex(/^[a-z0-9]{20}$/),
  SUPABASE_MANAGEMENT_API_URL: z.url().default("https://api.supabase.com"),
});

export function providerConfigBody(input: ProviderSyncInput): Record<string, boolean> {
  return {
    external_email_enabled: input.emailEnabled,
    external_phone_enabled: input.phoneEnabled,
    mailer_autoconfirm: !input.requireEmailVerification,
    sms_autoconfirm: !input.requirePhoneVerification,
  };
}

export async function syncSupabaseAuthProviders(
  input: ProviderSyncInput,
  opts: { fetch?: typeof fetch; env?: Record<string, string | undefined> } = {},
): Promise<ProviderSyncResult> {
  const parsed = env.safeParse(opts.env ?? process.env);
  if (!parsed.success) return { status: "skipped", reason: "Management API not configured" };
  const { SUPABASE_MANAGEMENT_TOKEN, SUPABASE_PROJECT_REF, SUPABASE_MANAGEMENT_API_URL } = parsed.data;
  const body = providerConfigBody(input);
  const doFetch = opts.fetch ?? fetch;
  try {
    const res = await doFetch(`${SUPABASE_MANAGEMENT_API_URL}/v1/projects/${SUPABASE_PROJECT_REF}/config/auth`, {
      method: "PATCH",
      headers: { authorization: `Bearer ${SUPABASE_MANAGEMENT_TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      return { status: "failed", httpStatus: res.status, error: text.slice(0, 500) || res.statusText };
    }
    return { status: "synced", body };
  } catch (err) {
    return { status: "failed", error: err instanceof Error ? err.message : String(err) };
  }
}
