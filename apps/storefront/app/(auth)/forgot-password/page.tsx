import { Alert } from "@ecom/ui";
import type { Metadata } from "next";
import { ForgotPasswordForm } from "@/components/auth/password-forms";
import { getAuthSettings } from "@/lib/auth-settings";
import { TURNSTILE_SITE_KEY } from "@/lib/env";

export const metadata: Metadata = { title: "Reset password", robots: { index: false } };

export default async function ForgotPasswordPage() {
  const { emailEnabled } = await getAuthSettings();
  return (
    <>
      <h1 className="text-2xl font-semibold">Reset your password</h1>
      {emailEnabled ? <ForgotPasswordForm captchaSiteKey={TURNSTILE_SITE_KEY} /> : <Alert>Email sign-in is currently disabled.</Alert>}
    </>
  );
}
