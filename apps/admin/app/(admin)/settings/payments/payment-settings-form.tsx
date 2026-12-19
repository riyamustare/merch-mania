"use client";

import type { PaymentSettingsInput } from "@ecom/validation";
import { Alert, Button, Card } from "@ecom/ui";
import { useState, useTransition } from "react";
import { savePaymentSettings } from "@/app/actions/payments";

const GATEWAYS = [
  {
    value: "stripe",
    name: "Stripe",
    detail: "Cards, Apple Pay and Google Pay. Keys: STRIPE_SECRET_KEY, NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY; webhook: stripe-webhook.",
  },
  {
    value: "razorpay",
    name: "Razorpay",
    detail: "Cards, UPI, netbanking and wallets (India). Keys: RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET; webhook: razorpay-webhook.",
  },
] as const;

export function PaymentSettingsForm({ current, configured, currency }: {
  current: PaymentSettingsInput;
  configured: Record<"stripe" | "razorpay", boolean>;
  currency: string;
}) {
  const [s, setS] = useState(current);
  const [msg, setMsg] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [pending, start] = useTransition();

  return (
    <form
      className="max-w-2xl space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        setMsg(null);
        start(async () => {
          const r = await savePaymentSettings(s);
          setMsg(r.ok ? { tone: "success", text: r.message ?? "Saved." } : { tone: "error", text: r.error });
        });
      }}
    >
      {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}

      <Card title="Online payment" aria-label="Online payment">
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" className="size-4" checked={s.cardEnabled} onChange={(e) => { setS({ ...s, cardEnabled: e.target.checked }); }} />
          Offer online payment at checkout
        </label>
        <fieldset className="space-y-2" disabled={!s.cardEnabled}>
          <legend className="sr-only">Payment gateway</legend>
          {GATEWAYS.map((g) => (
            <label key={g.value} className="flex items-start gap-3 rounded-md border border-border p-3 text-sm has-checked:border-primary">
              <input type="radio" name="cardProvider" value={g.value} checked={s.cardProvider === g.value} className="mt-1"
                onChange={() => { setS({ ...s, cardProvider: g.value }); }} data-testid={`gateway-${g.value}`} />
              <span className="space-y-0.5">
                <span className="flex items-center gap-2 font-medium">
                  {g.name}
                  <span className={configured[g.value] ? "rounded bg-green-50 px-1.5 text-xs text-green-800" : "rounded bg-amber-50 px-1.5 text-xs text-amber-900"}>
                    {configured[g.value] ? "Keys set" : "No keys"}
                  </span>
                </span>
                <span className="block text-xs text-muted-foreground">{g.detail}</span>
              </span>
            </label>
          ))}
        </fieldset>
        {s.cardEnabled && s.cardProvider === "razorpay" && currency !== "INR" && (
          <Alert tone="warning">The store currency is {currency}. Razorpay accounts take INR by default; other currencies need international payments enabled on your Razorpay account.</Alert>
        )}
      </Card>

      <Card title="Cash on delivery" aria-label="Cash on delivery">
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" className="size-4" checked={s.codEnabled} onChange={(e) => { setS({ ...s, codEnabled: e.target.checked }); }} />
          Offer cash on delivery (customer and group delivery rules still apply)
        </label>
      </Card>

      <Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save"}</Button>
    </form>
  );
}
