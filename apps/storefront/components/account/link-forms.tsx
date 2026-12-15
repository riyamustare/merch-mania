"use client";

import { Field, Input } from "@ecom/ui";
import { useActionState } from "react";
import { startEmailLink, startPhoneLink, verifyPhoneLink } from "@/app/actions/account";
import { FormMessage } from "@/components/auth/form-message";
import { SubmitButton } from "@/components/auth/submit-button";
import { idle, type FormState } from "@/lib/form-state";

export function LinkPhoneForm({ current }: { current: string | null }) {
  const [state, action, pending] = useActionState(
    (prev: FormState, fd: FormData) => (fd.get("op") === "verify" ? verifyPhoneLink(prev, fd) : startPhoneLink(prev, fd)),
    idle,
  );
  if (state.step === "verify") {
    return (
      <form action={action} className="space-y-3" aria-label="Verify phone">
        <input type="hidden" name="op" value="verify" />
        <input type="hidden" name="phone" value={state.phone ?? ""} />
        <FormMessage state={state} />
        <Field id="link-phone-code" label="6-digit code" errors={state.fieldErrors?.code}>
          <Input id="link-phone-code" name="code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} required />
        </Field>
        <SubmitButton pending={pending}>Verify phone</SubmitButton>
      </form>
    );
  }
  return (
    <form action={action} className="space-y-3" aria-label={current ? "Change phone" : "Add phone"}>
      <input type="hidden" name="op" value="request" />
      <FormMessage state={state} />
      <Field id="link-phone" label={current ? "New mobile number" : "Mobile number"} errors={state.fieldErrors?.phone}>
        <Input id="link-phone" name="phone" type="tel" autoComplete="tel" required />
      </Field>
      <SubmitButton pending={pending}>Send code</SubmitButton>
    </form>
  );
}

export function LinkEmailForm({ current }: { current: string | null }) {
  const [state, action, pending] = useActionState(startEmailLink, idle);
  return (
    <form action={action} className="space-y-3" aria-label={current ? "Change email" : "Add email"}>
      <FormMessage state={state} />
      <Field id="link-email" label={current ? "New email" : "Email"} errors={state.fieldErrors?.email}>
        <Input id="link-email" name="email" type="email" autoComplete="email" required />
      </Field>
      <SubmitButton pending={pending}>Send confirmation</SubmitButton>
    </form>
  );
}
