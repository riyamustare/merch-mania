import { expect, test, type Page } from "@playwright/test";
import { resetAuthSettings, flushRedis } from "../lib/admin";
import { ADMIN_URL, STOREFRONT_URL, SUPABASE_ANON_KEY, SUPABASE_URL, TEST_OTP, TEST_PHONE_EXISTING } from "../lib/env";
import { loginStaffWithNewTotp } from "../lib/staff";

// Each test starts with empty rate-limit buckets and a cold settings cache.
test.beforeEach(flushRedis);

/**
 * Admin disables phone → phone login disappears from the storefront, a stale
 * form is rejected by the server action, and Supabase Auth itself (hooks)
 * refuses phone sign-in and sign-up.
 */
test.describe.serial("admin auth toggle", () => {
  let admin: Page;
  let staleLogin: Page;

  test.beforeAll(async ({ browser }) => {
    admin = await (await browser.newContext()).newPage();
    staleLogin = await (await browser.newContext()).newPage();
  });
  test.afterAll(async () => {
    await resetAuthSettings();
  });

  test("owner signs in with mandatory TOTP enrolment", async () => {
    await loginStaffWithNewTotp(admin, "owner@example.com");
    await expect(admin.getByRole("link", { name: "Authentication" })).toBeVisible();
  });

  test("a shopper has the phone login form open", async () => {
    await staleLogin.goto(`${STOREFRONT_URL}/login`);
    await staleLogin.getByRole("tab", { name: "Phone" }).click();
    await expect(staleLogin.getByRole("form", { name: "Sign in with phone" })).toBeVisible();
  });

  test("disabling phone shows lock-out impact and requires typed confirmation", async () => {
    await admin.goto(`${ADMIN_URL}/settings/auth`);
    await admin.getByLabel("Allow sign-in with phone").uncheck();
    await expect(admin.getByText(/can only sign in with phone and will be locked out/)).toBeVisible();

    await admin.getByLabel("Type DISABLE PHONE to confirm").fill("disable");
    await admin.getByRole("button", { name: "Save changes" }).click();
    await expect(admin.getByText(/Type the confirmation phrase exactly/)).toBeVisible();

    await admin.getByLabel("Allow sign-in with phone").uncheck();
    await admin.getByLabel("Type DISABLE PHONE to confirm").fill("DISABLE PHONE");
    await admin.getByRole("button", { name: "Save changes" }).click();
    await expect(admin.getByText(/Settings saved/)).toBeVisible();
    await expect(admin.getByLabel("Allow sign-in with phone")).not.toBeChecked();
  });

  test("storefront no longer offers phone (cache invalidated immediately)", async ({ page }) => {
    await page.goto(`${STOREFRONT_URL}/login`);
    await expect(page.getByRole("form", { name: "Sign in with email" })).toBeVisible();
    await expect(page.getByRole("tab", { name: "Phone" })).toHaveCount(0);
    await expect(page.getByLabel("Mobile number")).toHaveCount(0);
    await page.goto(`${STOREFRONT_URL}/signup`);
    await expect(page.getByLabel("Mobile number")).toHaveCount(0);
  });

  test("a stale phone form is rejected by the server", async () => {
    const form = staleLogin.getByRole("form", { name: "Sign in with phone" });
    await form.getByLabel("Mobile number").fill(TEST_PHONE_EXISTING);
    await form.getByRole("button", { name: "Send code" }).click();
    await expect(staleLogin.getByText("Sign in with phone is currently disabled.")).toBeVisible();
  });

  test("Supabase Auth refuses phone sign-in and sign-up directly (hooks)", async ({ request }) => {
    const headers = { apikey: SUPABASE_ANON_KEY, "content-type": "application/json" };
    // Existing phone user: the code is accepted by GoTrue but no token is issued.
    await request.post(`${SUPABASE_URL}/auth/v1/otp`, { headers, data: { phone: TEST_PHONE_EXISTING, create_user: false } });
    const verify = await request.post(`${SUPABASE_URL}/auth/v1/verify`, {
      headers, data: { phone: TEST_PHONE_EXISTING, token: TEST_OTP, type: "sms" },
    });
    expect(verify.status()).toBe(403);
    expect(await verify.text()).toContain("Sign in with phone is currently disabled.");

    // New phone signup is refused before the user is created.
    const signup = await request.post(`${SUPABASE_URL}/auth/v1/otp`, { headers, data: { phone: "+14155550199" } });
    expect(signup.status()).toBe(403);
    expect(await signup.text()).toContain("Sign up with phone is currently disabled.");
  });

  test("re-enabling phone restores it on the storefront", async () => {
    await admin.goto(`${ADMIN_URL}/settings/auth`);
    await admin.getByLabel("Allow sign-in with phone").check();
    await admin.getByLabel("Allow new sign-ups with phone").check();
    await admin.getByRole("button", { name: "Save changes" }).click();
    await expect(admin.getByText(/Settings saved/)).toBeVisible();
    await staleLogin.goto(`${STOREFRONT_URL}/login`);
    await expect(staleLogin.getByRole("tab", { name: "Phone" })).toBeVisible();
  });

  test("grace mode: existing phone users sign in, new phone sign-ups are refused", async ({ request }) => {
    await admin.goto(`${ADMIN_URL}/settings/auth`);
    await admin.getByLabel("Allow new sign-ups with phone").uncheck();
    await admin.getByRole("button", { name: "Save changes" }).click();
    await expect(admin.getByText(/Settings saved/)).toBeVisible();

    const headers = { apikey: SUPABASE_ANON_KEY, "content-type": "application/json" };
    await request.post(`${SUPABASE_URL}/auth/v1/otp`, { headers, data: { phone: TEST_PHONE_EXISTING, create_user: false } });
    const verify = await request.post(`${SUPABASE_URL}/auth/v1/verify`, {
      headers, data: { phone: TEST_PHONE_EXISTING, token: TEST_OTP, type: "sms" },
    });
    expect(verify.status()).toBe(200);
    const signup = await request.post(`${SUPABASE_URL}/auth/v1/otp`, { headers, data: { phone: "+14155550199" } });
    expect(signup.status()).toBe(403);
  });
});
