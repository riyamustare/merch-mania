import { createClient } from "@supabase/supabase-js";
import { SUPABASE_SERVICE_ROLE_KEY, SUPABASE_URL, UPSTASH_TOKEN, UPSTASH_URL } from "./env";

/** Service-role client for TEST SETUP ONLY (never used by the apps under test). */
export const service = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

export async function findUser(match: { email?: string; phone?: string }) {
  for (let page = 1; page < 200; page++) {
    const { data, error } = await service.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw error;
    const hit = data.users.find(
      (u) => (match.email && u.email === match.email) || (match.phone && u.phone === match.phone.replace(/^\+/, "")),
    );
    if (hit) return hit;
    if (data.users.length < 1000) return null;
  }
  return null;
}

export async function deleteUser(match: { email?: string; phone?: string }) {
  const u = await findUser(match);
  if (u) await service.auth.admin.deleteUser(u.id);
}

/** Remove all MFA factors so the staff member goes through enrolment again. */
export async function resetMfa(email: string) {
  const u = await findUser({ email });
  if (!u) throw new Error(`staff ${email} not seeded`);
  const { data } = await service.auth.admin.mfa.listFactors({ userId: u.id });
  for (const f of data?.factors ?? []) await service.auth.admin.mfa.deleteFactor({ userId: u.id, id: f.id });
}

export async function resetAuthSettings() {
  const { error } = await service.from("auth_settings").update({
    email_enabled: true, phone_enabled: true, email_signup_enabled: true, phone_signup_enabled: true,
    signup_enabled: true, require_email_verification: true, require_phone_verification: true,
  }).eq("id", true);
  if (error) throw error;
}

/** Clears rate-limit buckets and settings cache in the local Upstash shim. */
export async function flushRedis() {
  await fetch(UPSTASH_URL, {
    method: "POST",
    headers: { authorization: `Bearer ${UPSTASH_TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify(["FLUSHDB"]),
  });
}
