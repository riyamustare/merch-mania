"use client";

import { Field, Input } from "@ecom/ui";
import Link from "next/link";
import { useActionState } from "react";
import { signInWithEmail } from "@/app/actions/auth";
import { idle } from "@/lib/form-state";
import { Captcha } from "./captcha";
import { FormMessage } from "./form-message";
import { SubmitButton } from "./submit-button";

export function EmailSignInForm({ next, captchaSiteKey }: { next: string; captchaSiteKey: string }) {
  const [state, action, pending] = useActionState(signInWithEmail, idle);
  return (
    <form action={action} className="space-y-4" aria-label="Sign in with email" noValidate>
      <input type="hidden" name="next" value={next} />
      <FormMessage state={state} />
      <Field id="signin-email" label="Email" errors={state.fieldErrors?.email}>
        <Input id="signin-email" name="email" type="email" autoComplete="email" required />
      </Field>
      <Field id="signin-password" label="Password" errors={state.fieldErrors?.password}>
        <Input id="signin-password" name="password" type="password" autoComplete="current-password" required />
      </Field>
      <Captcha siteKey={captchaSiteKey} />
      <SubmitButton pending={pending}>Sign in</SubmitButton>
      <p className="text-center text-sm">
        <Link href="/forgot-password" className="underline">Forgot your password?</Link>
      </p>
    </form>
  );
}
