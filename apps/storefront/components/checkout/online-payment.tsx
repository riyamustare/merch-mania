"use client";

import { Alert, Button } from "@ecom/ui";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { postJson, type PaymentStart } from "@/lib/checkout-types";
import { RazorpayPayment } from "./razorpay-payment";
import { resetStripe, StripePayment } from "./stripe-payment";

/**
 * The pay step for an order placed with an online gateway. The server picks the
 * gateway from the order (Stripe or Razorpay) and starts the payment; this
 * renders that gateway's form. If the gateway can't load (blocked network, ad
 * blockers), the shopper keeps their order link and can retry until the
 * reservation expires.
 */
export function OnlinePayment({ orderId, accessToken, returnUrl }: { orderId: string; accessToken: string; returnUrl: string }) {
  const [start, setStart] = useState<PaymentStart | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    postJson<PaymentStart>(`/api/orders/${orderId}/payment`, { accessToken })
      .then((s) => { if (live) setStart(s); })
      .catch((e: unknown) => { if (live) setError(e instanceof Error ? e.message : "We couldn't start the payment."); });
    return () => { live = false; };
  }, [orderId, accessToken, attempt]);

  const onUnavailable = useCallback(() => {
    setError("The payment form couldn't load. Check your connection or disable content blockers, then try again.");
  }, []);

  if (error) {
    return (
      <div className="space-y-3" data-testid="payment-unavailable">
        <Alert tone="error">{error}</Alert>
        <div className="flex gap-3">
          <Button type="button" variant="outline" onClick={() => { resetStripe(); setError(null); setStart(null); setAttempt((n) => n + 1); }}>Try again</Button>
          <Link href={returnUrl} className="self-center text-sm underline">View your order</Link>
        </div>
      </div>
    );
  }
  if (!start) return <p className="text-muted-foreground" aria-busy="true">Preparing secure payment…</p>;
  return start.provider === "razorpay"
    ? <RazorpayPayment start={start} returnUrl={returnUrl} onUnavailable={onUnavailable} />
    : <StripePayment start={start} returnUrl={returnUrl} onUnavailable={onUnavailable} />;
}
