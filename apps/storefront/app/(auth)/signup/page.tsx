import { allowedMethods } from "@ecom/core";
import { Alert } from "@ecom/ui";
import type { Metadata } from "next";
import Link from "next/link";
import { EmailSignUpForm } from "@/components/auth/email-sign-up-form";
import { MethodTabs } from "@/components/auth/method-tabs";
import { PhoneOtpForm } from "@/components/auth/phone-otp-form";
import { getAuthSettings } from "@/lib/auth-settings";
import { TURNSTILE_SITE_KEY } from "@/lib/env";

export const metadata: Metadata = { title: "Create account", robots: { index: false } };

export default async function SignUpPage() {
  const methods = allowedMethods(await getAuthSettings(), "signup");
  const email = <EmailSignUpForm captchaSiteKey={TURNSTILE_SITE_KEY} />;
  const phone = <PhoneOtpForm mode="signup" next="/account" captchaSiteKey={TURNSTILE_SITE_KEY} />;

  return (
    <>
      <h1 className="text-2xl font-semibold">Create account</h1>
      {methods.length === 0 ? (
        <Alert>New accounts can't be created right now.</Alert>
      ) : methods.length === 2 ? (
        <MethodTabs email={email} phone={phone} />
      ) : methods[0] === "email" ? (
        email
      ) : (
        phone
      )}
      <p className="text-center text-sm">
        Already have an account? <Link href="/login" className="underline">Sign in</Link>
      </p>
    </>
  );
}
