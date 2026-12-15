"use client";

import { Alert, Button, Field, Input } from "@ecom/ui";
import { useActionState } from "react";
import { startTotpEnrollment, verifyTotp, type EnrollState } from "@/app/actions/auth";

function CodeForm({ factorId, state, action, pending }: {
  factorId: string; state: EnrollState; action: (fd: FormData) => void; pending: boolean;
}) {
  return (
    <form action={action} className="space-y-4" aria-label="Verify authenticator code" noValidate>
      <input type="hidden" name="factorId" value={factorId} />
      {state.message && state.status === "error" && <Alert tone="error">{state.message}</Alert>}
      <Field id="totp-code" label="6-digit code" errors={state.fieldErrors?.code}>
        <Input id="totp-code" name="code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} required autoFocus />
      </Field>
      <Button type="submit" className="w-full" disabled={pending}>{pending ? "Verifying…" : "Verify"}</Button>
    </form>
  );
}

export function TotpChallenge({ factorId }: { factorId: string }) {
  const [state, action, pending] = useActionState(verifyTotp, { status: "idle" });
  return <CodeForm factorId={factorId} state={state} action={action} pending={pending} />;
}

/** First login: set up an authenticator app (mandatory for all staff). */
export function TotpEnrollment() {
  const [enroll, startEnroll, starting] = useActionState(startTotpEnrollment, { status: "idle" });
  const [verify, verifyAction, verifying] = useActionState(verifyTotp, { status: "idle" });

  if (!enroll.factorId || !enroll.qrCode) {
    return (
      <form action={startEnroll} className="space-y-4">
        {enroll.message && <Alert tone="error">{enroll.message}</Alert>}
        <p className="text-sm">Two-factor authentication is required for all staff. Set up an authenticator app (1Password, Google Authenticator, Authy…) to continue.</p>
        <Button type="submit" className="w-full" disabled={starting}>{starting ? "Preparing…" : "Set up authenticator"}</Button>
      </form>
    );
  }
  return (
    <div className="space-y-4">
      <p className="text-sm">Scan this QR code with your authenticator app, then enter the 6-digit code it shows.</p>
      {/* eslint-disable-next-line @next/next/no-img-element -- data: URI SVG from Supabase */}
      <img src={enroll.qrCode} alt="QR code for your authenticator app" width={180} height={180} className="mx-auto rounded bg-white p-2" />
      <details className="text-sm">
        <summary className="cursor-pointer">Can't scan? Enter this key manually</summary>
        <code data-testid="totp-secret" className="mt-2 block break-all rounded bg-muted p-2">{enroll.secret}</code>
      </details>
      <CodeForm factorId={enroll.factorId} state={verify} action={verifyAction} pending={verifying} />
    </div>
  );
}
