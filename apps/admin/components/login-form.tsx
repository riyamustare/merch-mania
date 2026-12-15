"use client";

import { Alert, Button, Field, Input } from "@ecom/ui";
import { useActionState } from "react";
import { staffSignIn } from "@/app/actions/auth";
import { idle } from "@/lib/form-state";

export function LoginForm() {
  const [state, action, pending] = useActionState(staffSignIn, idle);
  return (
    <form action={action} className="space-y-4" aria-label="Staff sign in" noValidate>
      {state.message && <Alert tone="error">{state.message}</Alert>}
      <Field id="email" label="Work email" errors={state.fieldErrors?.email}>
        <Input id="email" name="email" type="email" autoComplete="username" required />
      </Field>
      <Field id="password" label="Password" errors={state.fieldErrors?.password}>
        <Input id="password" name="password" type="password" autoComplete="current-password" required />
      </Field>
      <Button type="submit" className="w-full" disabled={pending}>{pending ? "Signing in…" : "Continue"}</Button>
    </form>
  );
}
