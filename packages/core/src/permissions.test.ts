import { describe, expect, it } from "vitest";
import { isPermission, parsePermissionsClaim, PERMISSIONS } from "./permissions";

describe("permissions", () => {
  it("are unique and well-formed", () => {
    expect(new Set(PERMISSIONS).size).toBe(PERMISSIONS.length);
    for (const p of PERMISSIONS) expect(p).toMatch(/^[a-z_]+\.[a-z_]+$/);
  });
  it("isPermission", () => {
    expect(isPermission("orders.refund")).toBe(true);
    expect(isPermission("orders.everything")).toBe(false);
  });
  it("parses the JWT claim defensively", () => {
    expect([...parsePermissionsClaim(["orders.read", "bogus.perm", 42])]).toEqual(["orders.read"]);
    expect(parsePermissionsClaim(undefined).size).toBe(0);
    expect(parsePermissionsClaim("orders.read").size).toBe(0);
  });
});
