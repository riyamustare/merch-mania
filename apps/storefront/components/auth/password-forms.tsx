"use client";

import { Field, Input } from "@ecom/ui";
import { useActionState } from "react";
import { requestPasswordReset, updatePassword } from "@/app/actions/auth";
import { idle } from "@/lib/form-state";
import { Captcha } from "./captcha";
import { FormMessage } from "./form-message";
import { SubmitButton } from "./submit-button";

export function ForgotPasswordForm({ captchaSiteKey }: { captchaSiteKey: string }) {
  const [state, action, pending] = useActionState(requestPasswordReset, idle);
  if (state.status === "success") return <FormMessage state={state} />;
  return (
    <form action={action} className="space-y-4" aria-label="Reset password" noValidate>
      <FormMessage state={state} />
      <Field id="reset-email" label="Email" errors={state.fieldErrors?.email}>
        <Input id="reset-email" name="email" type="email" autoComplete="email" required />
      </Field>
      <Captcha siteKey={captchaSiteKey} />
      <SubmitButton pending={pending}>Send reset link</SubmitButton>
    </form>
  );
}

export function SetPasswordForm({ next, label = "Save password" }: { next?: string; label?: string }) {
  const [state, action, pending] = useActionState(updatePassword, idle);
  return (
    <form action={action} className="space-y-4" aria-label="Set password" noValidate>
      {next && <input type="hidden" name="next" value={next} />}
      <FormMessage state={state} />
      <Field id="new-password" label="New password" errors={state.fieldErrors?.password} hint="At least 8 characters, with letters and numbers.">
        <Input id="new-password" name="password" type="password" autoComplete="new-password" required minLength={8} />
      </Field>
      <Field id="confirm-password" label="Confirm password" errors={state.fieldErrors?.confirm}>
        <Input id="confirm-password" name="confirm" type="password" autoComplete="new-password" required />
      </Field>
      <SubmitButton pending={pending}>{label}</SubmitButton>
    </form>
  );
}
