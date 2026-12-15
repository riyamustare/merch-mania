import { expect, test } from "@playwright/test";
import { ADMIN_URL } from "../lib/env";
import { loginStaffWithNewTotp, passwordStep } from "../lib/staff";
import { flushRedis } from "../lib/admin";

// Each test starts with empty rate-limit buckets and a cold settings cache.
test.beforeEach(flushRedis);

test.describe("admin access control", () => {
  test("unauthenticated visitors are sent to login", async ({ page }) => {
    await page.goto(`${ADMIN_URL}/settings/auth`);
    await expect(page).toHaveURL(/\/login$/);
  });

  test("customers cannot sign in to the admin", async ({ page }) => {
    await passwordStep(page, "customer11@example.com");
    await expect(page.getByText("Incorrect email or password, or this account has no admin access.")).toBeVisible();
    await page.goto(`${ADMIN_URL}/`);
    await expect(page).toHaveURL(/\/login$/);
  });

  test("password alone (aal1) never reaches admin pages", async ({ page }) => {
    await passwordStep(page, "support@example.com");
    await expect(page).toHaveURL(/\/login\/mfa$/);
    await page.goto(`${ADMIN_URL}/`);
    await expect(page).toHaveURL(/\/login\/mfa$/);
    await page.goto(`${ADMIN_URL}/settings/auth`);
    await expect(page).toHaveURL(/\/login\/mfa$/);
  });

  test("read-only analyst: no Authentication nav, settings page forbidden", async ({ page }) => {
    await loginStaffWithNewTotp(page, "analyst@example.com");
    await expect(page.getByTestId("staff-identity")).toContainText("Read-only analyst");
    await expect(page.getByTestId("permissions")).toContainText("orders.read");
    await expect(page.getByTestId("permissions")).not.toContainText("settings.auth");
    await expect(page.getByRole("link", { name: "Authentication" })).toHaveCount(0);
    await page.goto(`${ADMIN_URL}/settings/auth`);
    await expect(page.getByRole("heading", { name: "Access denied" })).toBeVisible();
  });

  test("idle sessions are signed out", async ({ page, context }) => {
    await loginStaffWithNewTotp(page, "support@example.com");
    const url = new URL(ADMIN_URL);
    await context.addCookies([{
      name: "admin_last_seen", value: String(Date.now() - 31 * 60_000), domain: url.hostname, path: "/", httpOnly: true, sameSite: "Strict",
    }]);
    await page.goto(`${ADMIN_URL}/`);
    await expect(page).toHaveURL(/\/login\?reason=idle$/);
    await expect(page.getByText("You were signed out after a period of inactivity.")).toBeVisible();
    await page.goto(`${ADMIN_URL}/`);
    await expect(page).toHaveURL(/\/login$/);
  });
});
