import { expect, test } from "@playwright/test";
import { STOREFRONT_URL } from "../lib/env";
import { firstLink, waitForEmail } from "../lib/mailpit";
import { flushRedis } from "../lib/admin";

// Each test starts with empty rate-limit buckets and a cold settings cache.
test.beforeEach(flushRedis);

test.describe("storefront: email + password", () => {
  const email = `e2e-${Date.now()}@example.com`;
  const password = "Sup3rSecret!";

  test("sign up, confirm by email, sign out, sign in", async ({ page }) => {
    const since = new Date(Date.now() - 1000);
    await page.goto(`${STOREFRONT_URL}/signup`);
    const form = page.getByRole("form", { name: "Sign up with email" });
    await form.getByLabel("Full name").fill("Erin Example");
    await form.getByLabel("Email").fill(email);
    await form.getByLabel("Password").fill(password);
    await form.getByRole("button", { name: "Create account" }).click();
    await expect(page.getByText("Check your email for a link to confirm your account.")).toBeVisible();

    // Unconfirmed accounts can't sign in yet.
    await page.goto(`${STOREFRONT_URL}/login`);
    let signIn = page.getByRole("form", { name: "Sign in with email" });
    await signIn.getByLabel("Email").fill(email);
    await signIn.getByLabel("Password").fill(password);
    await signIn.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByText(/confirm your email address first/i)).toBeVisible();

    const mail = await waitForEmail(email, { subject: /Confirm your email/, since });
    const link = firstLink(mail.HTML, "/auth/confirm");
    await page.goto(link);
    await expect(page).toHaveURL(/\/account$/);
    await expect(page.getByTestId("account-email")).toContainText(`${email} · Verified`);
    await expect(page.getByRole("heading", { name: "Hi, Erin Example" })).toBeVisible();

    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/login$/);

    signIn = page.getByRole("form", { name: "Sign in with email" });
    await signIn.getByLabel("Email").fill(email);
    await signIn.getByLabel("Password").fill(password);
    await signIn.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(/\/account$/);
  });

  test("wrong password shows a generic error", async ({ page }) => {
    await page.goto(`${STOREFRONT_URL}/login`);
    const signIn = page.getByRole("form", { name: "Sign in with email" });
    await signIn.getByLabel("Email").fill("customer5@example.com");
    await signIn.getByLabel("Password").fill("not-the-password1");
    await signIn.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByText("Incorrect email or password.")).toBeVisible();
  });

  test("password policy is enforced on sign up", async ({ page }) => {
    await page.goto(`${STOREFRONT_URL}/signup`);
    const form = page.getByRole("form", { name: "Sign up with email" });
    await form.getByLabel("Email").fill(`weak-${Date.now()}@example.com`);
    await form.getByLabel("Password").fill("password");
    await form.getByRole("button", { name: "Create account" }).click();
    await expect(form.getByText("Include at least one digit")).toBeVisible();
  });

  test("account pages require sign-in", async ({ page }) => {
    await page.goto(`${STOREFRONT_URL}/account`);
    await expect(page).toHaveURL(/\/login\?next=%2Faccount$/);
  });

  test("password reset via emailed link", async ({ page }) => {
    const since = new Date(Date.now() - 1000);
    await page.goto(`${STOREFRONT_URL}/forgot-password`);
    await page.getByLabel("Email").fill("customer7@example.com");
    await page.getByRole("button", { name: "Send reset link" }).click();
    await expect(page.getByText(/we've sent a reset link/)).toBeVisible();
    const mail = await waitForEmail("customer7@example.com", { subject: /Reset your password/, since });
    await page.goto(firstLink(mail.HTML, "/auth/confirm"));
    await expect(page).toHaveURL(/\/reset-password$/);
    // Fresh each run: Supabase refuses to "reset" to the current password.
    const newPassword = `NewPassw0rd-${Date.now()}`;
    await page.getByLabel("New password").fill(newPassword);
    await page.getByLabel("Confirm password").fill(newPassword);
    await page.getByRole("button", { name: "Update password" }).click();
    await expect(page).toHaveURL(/\/account$/);
  });
});
