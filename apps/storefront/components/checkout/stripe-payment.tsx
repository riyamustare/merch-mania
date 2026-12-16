"use client";

import { Alert, Button } from "@ecom/ui";
import { Elements, PaymentElement, useElements, useStripe } from "@stripe/react-stripe-js";
import { loadStripe, type Stripe } from "@stripe/stripe-js";
import Link from "next/link";
import { useEffect, useState } from "react";
import { postJson } from "@/lib/checkout-types";

interface PaymentStart {
  clientSecret: string;
  publishableKey: string;
}

const stripeCache = new Map<string, Promise<Stripe | null>>();
function getStripe(key: string) {
  let p = stripeCache.get(key);
  if (!p) {
    p = loadStripe(key).catch(() => null);
    stripeCache.set(key, p);
  }
  return p;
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

/**
 * Card payment with Stripe's Payment Element. The order is final already; the
 * webhook marks it paid. If Stripe.js can't load (blocked network, ad
 * blockers), the shopper keeps their order link and can retry until the
 * reservation expires.
 */
export function StripePayment({ orderId, accessToken, returnUrl }: { orderId: string; accessToken: string; returnUrl: string }) {
  const [start, setStart] = useState<PaymentStart | null>(null);
  const [stripe, setStripe] = useState<Stripe | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const run = { live: true };
    const isLive = () => run.live;
    postJson<PaymentStart>(`/api/orders/${orderId}/payment`, { accessToken })
      .then(async (s) => {
        if (!run.live) return;
        setStart(s);
        const loaded = s.publishableKey ? await getStripe(s.publishableKey) : null;
        if (isLive()) setStripe(loaded);
      })
      .catch((e: unknown) => { if (run.live) setError(e instanceof Error ? e.message : "We couldn't start the payment."); });
    return () => { run.live = false; };
  }, [orderId, accessToken, attempt]);

  const fallback = (msg: string) => (
    <div className="space-y-3" data-testid="payment-unavailable">
      <Alert tone="error">{msg}</Alert>
      <div className="flex gap-3">
        <Button type="button" variant="outline" onClick={() => { stripeCache.clear(); setError(null); setStart(null); setStripe(undefined); setAttempt((n) => n + 1); }}>Try again</Button>
        <Link href={returnUrl} className="self-center text-sm underline">View your order</Link>
      </div>
    </div>
  );

  if (error) return fallback(error);
  if (!start || stripe === undefined) return <p className="text-muted-foreground" aria-busy="true">Preparing secure payment…</p>;
  if (stripe === null) return fallback("The payment form couldn't load. Check your connection or disable content blockers, then try again.");
  return (
    <Elements stripe={stripe} options={{ clientSecret: start.clientSecret }}>
      <PayForm returnUrl={returnUrl} />
    </Elements>
  );
}
