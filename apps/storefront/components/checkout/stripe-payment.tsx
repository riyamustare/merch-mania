"use client";

import { Alert, Button } from "@ecom/ui";
import { Elements, PaymentElement, useElements, useStripe } from "@stripe/react-stripe-js";
import { loadStripe, type Stripe } from "@stripe/stripe-js";
import { useEffect, useState } from "react";
import type { PaymentStart } from "@/lib/checkout-types";

const stripeCache = new Map<string, Promise<Stripe | null>>();
function getStripe(key: string) {
  let p = stripeCache.get(key);
  if (!p) {
    p = loadStripe(key).catch(() => null);
    stripeCache.set(key, p);
  }
  return p;
}
/** Forget a failed Stripe.js load so "Try again" really retries. */
export function resetStripe() {
  stripeCache.clear();
}

function PayForm({ returnUrl }: { returnUrl: string }) {
  const stripe = useStripe();
  const elements = useElements();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (!stripe || !elements) return;
        setBusy(true);
        setError(null);
        void stripe
          .confirmPayment({ elements, confirmParams: { return_url: new URL(returnUrl, window.location.origin).toString() } })
          .then(({ error: err }) => {
            // Only reached on failure; success redirects to return_url.
            setError(err.message ?? "Your payment could not be completed.");
            setBusy(false);
          });
      }}
    >
      <PaymentElement />
      {error && <Alert tone="error">{error}</Alert>}
      <Button type="submit" className="w-full" disabled={!stripe || busy} data-testid="pay-submit">
        {busy ? "Processing…" : "Pay now"}
      </Button>
    </form>
  );
}

/** Card payment with Stripe's Payment Element. The webhook marks the order paid. */
export function StripePayment({ start, returnUrl, onUnavailable }: { start: PaymentStart; returnUrl: string; onUnavailable: () => void }) {
  const [stripe, setStripe] = useState<Stripe | null | undefined>(undefined);

  useEffect(() => {
    let live = true;
    void (start.publicKey ? getStripe(start.publicKey) : Promise.resolve(null)).then((s) => {
      if (!live) return;
      setStripe(s);
      if (!s) onUnavailable();
    });
    return () => { live = false; };
  }, [start.publicKey, onUnavailable]);

  if (!stripe) return <p className="text-muted-foreground" aria-busy="true">Preparing secure payment…</p>;
  return (
    <Elements stripe={stripe} options={{ clientSecret: start.clientSecret }}>
      <PayForm returnUrl={returnUrl} />
    </Elements>
  );
}
