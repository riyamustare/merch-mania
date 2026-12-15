import { deleteUser, flushRedis, resetAuthSettings, resetMfa, service } from "./lib/admin";
import { TEST_PHONE_EXISTING, TEST_PHONE_SIGNUP } from "./lib/env";

export default async function globalSetup() {
  await resetAuthSettings();
  await flushRedis();
  await deleteUser({ phone: TEST_PHONE_SIGNUP });
  await deleteUser({ phone: TEST_PHONE_EXISTING });
  for (const staff of ["owner@example.com", "analyst@example.com", "support@example.com"]) await resetMfa(staff);
  // A phone-only customer that already exists (used by the toggle spec).
  const { error } = await service.auth.admin.createUser({ phone: TEST_PHONE_EXISTING, phone_confirm: true });
  if (error) throw error;
}
