import { expect, test, type Locator, type Page } from "@playwright/test";
import { STOREFRONT_URL, TEST_OTP, TEST_PHONE_SIGNUP } from "../lib/env";
import { flushRedis } from "../lib/admin";

// Each test starts with empty rate-limit buckets and a cold settings cache.
test.beforeEach(flushRedis);

/**
 * Supabase enforces a short per-number resend interval (auth.sms.max_frequency),
 * so resend until it lets us. The form resets after each submit: refill the number.
 */
async function sendCode(page: Page, form: Locator, phone: string) {
  await expect(async () => {
    await form.getByLabel("Mobile number").fill(phone);
    await form.getByRole("button", { name: "Send code" }).click();
    await expect(page.getByRole("form", { name: "Enter your code" })).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 15_000 });
}

test.describe("storefront: phone (SMS OTP)", () => {
  test("sign up with phone, sign out, sign in with phone", async ({ page }) => {
    await page.goto(`${STOREFRONT_URL}/signup`);
    await page.getByRole("tab", { name: "Phone" }).click();
    const form = page.getByRole("form", { name: "Sign up with phone" });
    // National format: normalised to E.164 on the server.
    await form.getByLabel("Mobile number").fill("(415) 555-0100");
    await form.getByRole("button", { name: "Send code" }).click();
    const verify = page.getByRole("form", { name: "Enter your code" });
    await verify.getByLabel("6-digit code").fill(TEST_OTP);
    await verify.getByRole("button", { name: "Verify" }).click();
    await expect(page).toHaveURL(/\/account$/);
    await expect(page.getByTestId("account-phone")).toContainText(`${TEST_PHONE_SIGNUP} · Verified`);

    await page.getByRole("button", { name: "Sign out" }).click();
    await page.getByRole("tab", { name: "Phone" }).click();
    const signIn = page.getByRole("form", { name: "Sign in with phone" });
    await sendCode(page, signIn, TEST_PHONE_SIGNUP);
    await page.getByRole("form", { name: "Enter your code" }).getByLabel("6-digit code").fill(TEST_OTP);
    await page.getByRole("form", { name: "Enter your code" }).getByRole("button", { name: "Verify" }).click();
    await expect(page).toHaveURL(/\/account$/);
  });

  test("wrong code is rejected", async ({ page }) => {
    await page.goto(`${STOREFRONT_URL}/login`);
    await page.getByRole("tab", { name: "Phone" }).click();
    const signIn = page.getByRole("form", { name: "Sign in with phone" });
    await sendCode(page, signIn, TEST_PHONE_SIGNUP);
    const verify = page.getByRole("form", { name: "Enter your code" });
    await verify.getByLabel("6-digit code").fill("000000");
    await verify.getByRole("button", { name: "Verify" }).click();
    await expect(page.getByText("That code is incorrect or has expired.")).toBeVisible();
  });

  test("invalid numbers are rejected before any SMS is sent", async ({ page }) => {
    await page.goto(`${STOREFRONT_URL}/login`);
    await page.getByRole("tab", { name: "Phone" }).click();
    const signIn = page.getByRole("form", { name: "Sign in with phone" });
    await signIn.getByLabel("Mobile number").fill("12345");
    await signIn.getByRole("button", { name: "Send code" }).click();
    await expect(signIn.getByText("Enter a valid phone number")).toBeVisible();
  });
});
