"use client";

import { Button, Field, Input } from "@ecom/ui";
import { useActionState, useState } from "react";
import { requestPhoneSignInOtp, requestPhoneSignUpOtp, verifyPhoneOtp } from "@/app/actions/auth";
import { idle, type FormState } from "@/lib/form-state";
import { Captcha } from "./captcha";
import { FormMessage } from "./form-message";
import { SubmitButton } from "./submit-button";

/**
 * Two steps sharing one action state: send a code, then verify it. The server
 * returns `step` so the UI always follows what the server decided.
 */
export function PhoneOtpForm({ mode, next, captchaSiteKey }: { mode: "signin" | "signup"; next: string; captchaSiteKey: string }) {
  const request = mode === "signin" ? requestPhoneSignInOtp : requestPhoneSignUpOtp;
  const [state, action, pending] = useActionState(
    (prev: FormState, fd: FormData) => (fd.get("op") === "verify" ? verifyPhoneOtp(prev, fd) : request(prev, fd)),
    idle,
  );
  // "Use a different number" hides the verify step until the server answers again.
  const [dismissed, setDismissed] = useState<FormState | null>(null);
  const step = state.step === "verify" && dismissed !== state ? "verify" : "request";

  if (step === "verify") {
    return (
      <form action={action} className="space-y-4" aria-label="Enter your code" noValidate>
        <input type="hidden" name="op" value="verify" />
        <input type="hidden" name="phone" value={state.phone ?? ""} />
        <input type="hidden" name="next" value={next} />
        <FormMessage state={state} />
        <Field id={`otp-code-${mode}`} label="6-digit code" errors={state.fieldErrors?.code}>
          <Input id={`otp-code-${mode}`} name="code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} required />
        </Field>
        <SubmitButton pending={pending}>Verify</SubmitButton>
        <Button variant="ghost" className="w-full" onClick={() => { setDismissed(state); }}>
          Use a different number
        </Button>
      </form>
    );
  }

  return (
    <form action={action} className="space-y-4" aria-label={mode === "signin" ? "Sign in with phone" : "Sign up with phone"} noValidate>
      <input type="hidden" name="op" value="request" />
      {dismissed !== state && <FormMessage state={state} />}
      <Field id={`phone-${mode}`} label="Mobile number" errors={state.fieldErrors?.phone} hint="We'll text you a 6-digit code.">
        <Input id={`phone-${mode}`} name="phone" type="tel" autoComplete="tel" required />
      </Field>
      <Captcha siteKey={captchaSiteKey} />
      <SubmitButton pending={pending}>Send code</SubmitButton>
    </form>
  );
}
