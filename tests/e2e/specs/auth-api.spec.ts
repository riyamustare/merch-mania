import { expect, test } from "@playwright/test";
import { service, flushRedis } from "../lib/admin";
import { MAILPIT_URL, STAFF_PASSWORD, SUPABASE_ANON_KEY, SUPABASE_URL } from "../lib/env";
import { waitForEmail } from "../lib/mailpit";

// Each test starts with empty rate-limit buckets and a cold settings cache.
test.beforeEach(flushRedis);

/** Auth-server behaviour that doesn't need a browser: our hooks + email templates. */
const headers = { apikey: SUPABASE_ANON_KEY, "content-type": "application/json" };
const claimsOf = (jwt: string) => JSON.parse(Buffer.from(jwt.split(".")[1] ?? "", "base64url").toString()) as Record<string, unknown>;

test.describe("Supabase Auth hooks", () => {
  test("staff tokens carry role + permissions; customer tokens don't", async ({ request }) => {
    const staff = await request.post(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
      headers, data: { email: "orders@example.com", password: STAFF_PASSWORD },
    });
    const staffClaims = claimsOf(((await staff.json()) as { access_token: string }).access_token);
    expect(staffClaims.staff_role).toBe("Order manager");
    expect(staffClaims.permissions).toContain("orders.refund");
    expect(staffClaims.permissions).not.toContain("settings.auth");

    const cust = await request.post(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
      headers, data: { email: "customer12@example.com", password: STAFF_PASSWORD },
    });
    const custClaims = claimsOf(((await cust.json()) as { access_token: string }).access_token);
    expect(custClaims.staff_role).toBeUndefined();
    expect(custClaims.permissions).toBeUndefined();
  });

  test("blocked customers get no token", async ({ request }) => {
    // customer997 is seeded as blocked.
    const res = await request.post(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
      headers, data: { email: "customer997@example.com", password: STAFF_PASSWORD },
    });
    expect(res.status()).toBe(403);
    expect(await res.text()).toContain("This account has been blocked");
  });

  test("magic links / email OTP can't be used to sign in", async ({ request }) => {
    const since = new Date(Date.now() - 1000);
    await request.post(`${SUPABASE_URL}/auth/v1/otp`, { headers, data: { email: "customer13@example.com", create_user: false } });
    const mail = await waitForEmail("customer13@example.com", { subject: /Sign-in request/, since });
    expect(mail.HTML).not.toMatch(/token|verify|href=/i);
    expect(mail.Text).not.toMatch(/\b\d{6}\b/);
    expect(MAILPIT_URL).toBeTruthy();
  });

  test("permission catalogue in code matches the database", async () => {
    const { PERMISSIONS } = await import("../../../packages/core/src/permissions");
    const { data, error } = await service.from("permissions").select("key");
    expect(error).toBeNull();
    expect((data ?? []).map((r) => r.key).sort()).toEqual([...PERMISSIONS].sort());
  });
});
