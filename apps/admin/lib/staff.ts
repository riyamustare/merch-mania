import "server-only";
import { parsePermissionsClaim, type Permission } from "@ecom/core";
import { redirect } from "next/navigation";
import { cache } from "react";
import { createClient } from "./supabase";

export interface StaffContext {
  userId: string;
  email: string;
  role: string;
  permissions: Set<Permission>;
}

export class ForbiddenError extends Error {
  constructor(public readonly permission: Permission) {
    super(`Missing permission: ${permission}`);
    this.name = "ForbiddenError";
  }
}

/**
 * Verified staff identity from the JWT (signature checked by getClaims). Null
 * unless the session is aal2 (TOTP passed) AND carries a staff_role claim.
 * Cached per request.
 */
export const getStaff = cache(async (): Promise<StaffContext | null> => {
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  const claims = data?.claims;
  if (!claims || claims.aal !== "aal2" || typeof claims.staff_role !== "string") return null;
  return {
    userId: claims.sub,
    email: typeof claims.email === "string" ? claims.email : "",
    role: claims.staff_role,
    permissions: parsePermissionsClaim(claims.permissions),
  };
});

/** For pages/layouts: redirect to login when there is no full staff session. */
export async function requireStaff(): Promise<StaffContext> {
  const staff = await getStaff();
  if (!staff) redirect("/login");
  return staff;
}

export function can(staff: StaffContext, permission: Permission): boolean {
  return staff.permissions.has(permission);
}

/**
 * Every admin server action starts with this. The UI hiding a button is
 * cosmetic; this (plus RLS using the same claims) is the authority.
 *
 * `fresh: true` re-reads staff_members so a deactivation takes effect
 * immediately even before the JWT expires. Use it for sensitive actions,
 * especially ones that don't go through RLS (e.g. external API calls).
 */
export async function requirePermission(permission: Permission, opts: { fresh?: boolean } = {}): Promise<StaffContext> {
  const staff = await requireStaff();
  if (!staff.permissions.has(permission)) throw new ForbiddenError(permission);
  if (opts.fresh) {
    const supabase = await createClient();
    const { data, error } = await supabase.from("staff_members").select("is_active").eq("user_id", staff.userId).maybeSingle();
    if (error || !data?.is_active) throw new ForbiddenError(permission);
  }
  return staff;
}
