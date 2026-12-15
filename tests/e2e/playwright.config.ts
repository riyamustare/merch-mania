import { defineConfig, devices } from "@playwright/test";

/**
 * E2E against the local Supabase stack (`supabase start`) + local Upstash
 * shim (infra/docker-compose.dev.yml). Apps must be built first (`pnpm build`).
 * Runs serially: specs share global auth settings.
 */
export const STOREFRONT_URL = process.env.STOREFRONT_URL ?? "http://127.0.0.1:3000";
export const ADMIN_URL = process.env.ADMIN_URL ?? "http://127.0.0.1:3001";

export default defineConfig({
  testDir: "./specs",
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  globalSetup: "./global-setup.ts",
  use: { trace: "off", screenshot: "only-on-failure", ...devices["Desktop Chrome"] },
  webServer: [
    { command: "pnpm --filter @ecom/storefront start", url: `${STOREFRONT_URL}/api/health`, reuseExistingServer: !process.env.CI, timeout: 120_000 },
    { command: "pnpm --filter @ecom/admin start", url: `${ADMIN_URL}/api/health`, reuseExistingServer: !process.env.CI, timeout: 120_000 },
  ],
});
