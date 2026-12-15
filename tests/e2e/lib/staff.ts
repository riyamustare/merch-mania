import { expect, type Page } from "@playwright/test";
import { resetMfa } from "./admin";
import { ADMIN_URL, STAFF_PASSWORD } from "./env";
import { totp } from "./totp";

export async function passwordStep(page: Page, email: string, password = STAFF_PASSWORD) {
  await page.goto(`${ADMIN_URL}/login`);
  await page.getByLabel("Work email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Continue" }).click();
}

/** Full staff login on a fresh account: password → enrol TOTP → aal2. Returns the TOTP secret. */
export async function loginStaffWithNewTotp(page: Page, email: string): Promise<string> {
  await resetMfa(email);
  await passwordStep(page, email);
  await expect(page).toHaveURL(/\/login\/mfa$/);
  await page.getByRole("button", { name: "Set up authenticator" }).click();
  await page.getByText("Can't scan? Enter this key manually").click();
  const secret = (await page.getByTestId("totp-secret").textContent())?.trim() ?? "";
  expect(secret).toMatch(/^[A-Z2-7]{16,}$/);
  await page.getByLabel("6-digit code").fill(totp(secret));
  await page.getByRole("button", { name: "Verify" }).click();
  await expect(page.getByTestId("staff-identity")).toContainText(email);
  return secret;
}
