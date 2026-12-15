"use client";

import { Field, Input } from "@ecom/ui";
import { useActionState } from "react";
import { signUpWithEmail } from "@/app/actions/auth";
import { idle } from "@/lib/form-state";
import { Captcha } from "./captcha";
import { FormMessage } from "./form-message";
import { SubmitButton } from "./submit-button";

export function EmailSignUpForm({ captchaSiteKey }: { captchaSiteKey: string }) {
  const [state, action, pending] = useActionState(signUpWithEmail, idle);
  if (state.status === "success") return <FormMessage state={state} />;
  return (
    <form action={action} className="space-y-4" aria-label="Sign up with email" noValidate>
      <FormMessage state={state} />
      <Field id="signup-name" label="Full name" errors={state.fieldErrors?.fullName}>
        <Input id="signup-name" name="fullName" autoComplete="name" />
      </Field>
      <Field id="signup-email" label="Email" errors={state.fieldErrors?.email}>
        <Input id="signup-email" name="email" type="email" autoComplete="email" required />
      </Field>
      <Field id="signup-password" label="Password" errors={state.fieldErrors?.password} hint="At least 8 characters, with letters and numbers.">
        <Input id="signup-password" name="password" type="password" autoComplete="new-password" required minLength={8} />
      </Field>
      <Captcha siteKey={captchaSiteKey} />
      <SubmitButton pending={pending}>Create account</SubmitButton>
    </form>
  );
}
