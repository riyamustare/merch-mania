import { allowedMethods } from "@ecom/core";
import { Alert } from "@ecom/ui";
import type { Metadata } from "next";
import Link from "next/link";
import { EmailSignInForm } from "@/components/auth/email-sign-in-form";
import { MethodTabs } from "@/components/auth/method-tabs";
import { PhoneOtpForm } from "@/components/auth/phone-otp-form";
import { getAuthSettings } from "@/lib/auth-settings";
import { TURNSTILE_SITE_KEY } from "@/lib/env";
import { safeNext } from "@/lib/safe-redirect";

export const metadata: Metadata = { title: "Sign in", robots: { index: false } };

const ERRORS: Record<string, string> = {
  link_invalid: "That link is invalid or has expired. Please try again.",
};

export default async function LoginPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const next = safeNext(sp.next);
  const settings = await getAuthSettings();
  const methods = allowedMethods(settings, "signin");
  const canSignUp = allowedMethods(settings, "signup").length > 0;

  const email = <EmailSignInForm next={next} captchaSiteKey={TURNSTILE_SITE_KEY} />;
  const phone = <PhoneOtpForm mode="signin" next={next} captchaSiteKey={TURNSTILE_SITE_KEY} />;

  return (
    <>
      <h1 className="text-2xl font-semibold">Sign in</h1>
      {sp.error && <Alert tone="error">{ERRORS[sp.error] ?? sp.error_description ?? "Something went wrong."}</Alert>}
      {methods.length === 2 ? <MethodTabs email={email} phone={phone} /> : methods[0] === "email" ? email : phone}
      {canSignUp && (
        <p className="text-center text-sm">
          New here? <Link href="/signup" className="underline">Create an account</Link>
        </p>
      )}
    </>
  );
}
