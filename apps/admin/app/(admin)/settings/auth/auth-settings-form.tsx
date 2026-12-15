"use client";

import { lockoutWarnings, type AuthMethodImpact, type AuthSettings } from "@ecom/core";
import { Alert, Button, Field, Input } from "@ecom/ui";
import { startTransition, useActionState, useState } from "react";
import { saveAuthSettings, type AuthSettingsFormState } from "@/app/actions/auth-settings";

function Toggle({ name, label, description, checked, onChange, disabled }: {
  name: string; label: string; description?: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean;
}) {
  return (
    <label className="flex items-start gap-3 py-2">
      {/* Disabled inputs aren't submitted, so the value travels in a hidden field. */}
      {checked && <input type="hidden" name={name} value="on" />}
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => { onChange(e.target.checked); }} className="mt-1 size-4" />
      <span>
        <span className="block text-sm font-medium">{label}</span>
        {description && <span className="block text-xs text-muted-foreground">{description}</span>}
      </span>
    </label>
  );
}

const n = (x: number) => x.toLocaleString("en-US");

export function AuthSettingsForm({ current, impact }: { current: AuthSettings; impact: AuthMethodImpact }) {
  const [s, setS] = useState<AuthSettings>(current);
  // After a save, the page re-renders with the stored values: adopt them, but
  // keep the action state (the "Settings saved" message). Remounting via a key
  // would drop it.
  const [synced, setSynced] = useState(current);
  if (JSON.stringify(synced) !== JSON.stringify(current)) {
    setSynced(current);
    setS(current);
  }
  const [state, action, pending] = useActionState<AuthSettingsFormState, FormData>(saveAuthSettings, { status: "idle" });
  const set = (patch: Partial<AuthSettings>) => { setS((prev) => ({ ...prev, ...patch })); };

  const warnings = lockoutWarnings(current, s, impact);
  const phrase = warnings[0]?.confirmationPhrase;

  return (
    // Submit via onSubmit rather than <form action>: React resets a form after
    // its action, which desyncs controlled checkboxes from state.
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        startTransition(() => { action(fd); });
      }}
      className="max-w-2xl space-y-6"
    >
      {state.message && <Alert tone={state.status === "error" ? "error" : state.sync === "failed" ? "warning" : "success"}>{state.message}</Alert>}

      <fieldset className="rounded-md border border-border p-4">
        <legend className="px-1 text-sm font-semibold">Email + password</legend>
        <Toggle name="emailEnabled" label="Allow sign-in with email" checked={s.emailEnabled}
          disabled={s.emailEnabled && !s.phoneEnabled}
          description={s.emailEnabled && !s.phoneEnabled ? "At least one method must stay on." : `${n(impact.emailCapable)} customers can sign in with email (${n(impact.emailOnly)} only with email).`}
          onChange={(v) => { set({ emailEnabled: v, emailSignupEnabled: v && s.emailSignupEnabled }); }} />
        <Toggle name="emailSignupEnabled" label="Allow new sign-ups with email" checked={s.emailEnabled && s.emailSignupEnabled} disabled={!s.emailEnabled}
          description="Turn off for grace mode: existing customers keep signing in, nobody new can register."
          onChange={(v) => { set({ emailSignupEnabled: v }); }} />
        <Toggle name="requireEmailVerification" label="Require email verification" checked={s.requireEmailVerification}
          onChange={(v) => { set({ requireEmailVerification: v }); }} />
      </fieldset>

      <fieldset className="rounded-md border border-border p-4">
        <legend className="px-1 text-sm font-semibold">Phone (SMS code)</legend>
        <Toggle name="phoneEnabled" label="Allow sign-in with phone" checked={s.phoneEnabled}
          disabled={s.phoneEnabled && !s.emailEnabled}
          description={s.phoneEnabled && !s.emailEnabled ? "At least one method must stay on." : `${n(impact.phoneCapable)} customers can sign in with phone (${n(impact.phoneOnly)} only with phone).`}
          onChange={(v) => { set({ phoneEnabled: v, phoneSignupEnabled: v && s.phoneSignupEnabled }); }} />
        <Toggle name="phoneSignupEnabled" label="Allow new sign-ups with phone" checked={s.phoneEnabled && s.phoneSignupEnabled} disabled={!s.phoneEnabled}
          description="Turn off for grace mode: existing customers keep signing in, nobody new can register."
          onChange={(v) => { set({ phoneSignupEnabled: v }); }} />
        <Toggle name="requirePhoneVerification" label="Require phone verification" checked={s.requirePhoneVerification}
          onChange={(v) => { set({ requirePhoneVerification: v }); }} />
      </fieldset>

      <fieldset className="rounded-md border border-border p-4">
        <legend className="px-1 text-sm font-semibold">Registration</legend>
        <Toggle name="signupEnabled" label="Allow new customer accounts" checked={s.signupEnabled}
          description="Master switch. Off = no new accounts by any method (guest checkout still works)."
          onChange={(v) => { set({ signupEnabled: v }); }} />
      </fieldset>

      {warnings.map((w) => (
        <Alert key={w.method} tone="warning">
          <strong>{n(w.affectedCustomers)} customers</strong> can only sign in with {w.method} and <strong>will be locked out</strong>.
          Consider grace mode instead, or ask customers to link {w.method === "email" ? "a phone number" : "an email"} first.
        </Alert>
      ))}
      {phrase && (
        <Field id="confirmation" label={`Type ${phrase} to confirm`} errors={state.fieldErrors?.confirmation}>
          <Input id="confirmation" name="confirmation" autoComplete="off" required />
        </Field>
      )}

      <Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save changes"}</Button>
    </form>
  );
}
