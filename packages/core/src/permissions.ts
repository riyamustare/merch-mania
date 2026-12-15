/**
 * Staff permission strings. Mirrors `public.permissions` (seeded by migration);
 * an integration test asserts the two lists are identical.
 */
export const PERMISSIONS = [
  "catalog.read", "catalog.write", "catalog.publish",
  "inventory.read", "inventory.adjust",
  "orders.read", "orders.edit", "orders.create", "orders.fulfil", "orders.cancel", "orders.refund",
  "customers.read", "customers.edit", "customers.edit_delivery", "customers.block", "customers.impersonate", "customers.gdpr",
  "discounts.read", "discounts.write",
  "returns.read", "returns.manage",
  "delivery.read", "delivery.manage",
  "reports.read",
  "settings.read", "settings.store", "settings.auth", "settings.payments", "settings.notifications",
  "staff.read", "staff.manage",
  "audit.read",
  "jobs.read", "jobs.manage",
  "content.write",
  "flags.manage",
] as const;
export type Permission = (typeof PERMISSIONS)[number];

export function isPermission(value: string): value is Permission {
  return (PERMISSIONS as readonly string[]).includes(value);
}

/** Parses the JWT `permissions` claim, dropping anything unknown. */
export function parsePermissionsClaim(claim: unknown): Set<Permission> {
  if (!Array.isArray(claim)) return new Set();
  return new Set(claim.filter((p): p is Permission => typeof p === "string" && isPermission(p)));
}
