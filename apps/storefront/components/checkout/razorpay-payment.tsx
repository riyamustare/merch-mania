"use client";

import { Alert, Button } from "@ecom/ui";
import { useEffect, useState } from "react";
import type { PaymentStart } from "@/lib/checkout-types";

// Razorpay Checkout (https://razorpay.com/docs/payments/payment-gateway/web-integration/standard/):
// a script that opens Razorpay's own payment window (card, UPI, netbanking,
// wallets). The key id is public; the order id comes from our server.
const CHECKOUT_JS = "https://checkout.razorpay.com/v1/checkout.js";

interface RazorpayFailure { error?: { description?: string } }
interface RazorpayInstance {
  open(): void;
  on(event: "payment.failed", cb: (r: RazorpayFailure) => void): void;
}
type RazorpayCtor = new (options: Record<string, unknown>) => RazorpayInstance;
declare global {
  interface Window { Razorpay?: RazorpayCtor }
}

let loading: Promise<RazorpayCtor | null> | null = null;
function loadCheckout(): Promise<RazorpayCtor | null> {
  if (window.Razorpay) return Promise.resolve(window.Razorpay);
  loading ??= new Promise((resolve) => {
    const s = document.createElement("script");
    s.src = CHECKOUT_JS;
    s.async = true;
    s.onload = () => { resolve(window.Razorpay ?? null); };
    s.onerror = () => { s.remove(); resolve(null); };
    document.head.appendChild(s);
  });
  return loading.then((r) => {
    if (!r) loading = null; // let "Try again" reload the script
    return r;
  });
}

/**
 * Online payment with Razorpay Checkout. Success sends the shopper to their
 * order, which shows "paid" once Razorpay's webhook arrives (the server never
 * trusts the browser's word that it paid).
 */
export function RazorpayPayment({ start, returnUrl, onUnavailable }: { start: PaymentStart; returnUrl: string; onUnavailable: () => void }) {
  const [Razorpay, setRazorpay] = useState<RazorpayCtor | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    void (start.publicKey ? loadCheckout() : Promise.resolve(null)).then((r) => {
      if (!live) return;
      setRazorpay(r);
      if (!r) onUnavailable();
    });
    return () => { live = false; };
  }, [start.publicKey, onUnavailable]);

  if (!Razorpay) return <p className="text-muted-foreground" aria-busy="true">Preparing secure payment…</p>;

  const open = () => {
    setBusy(true);
    setError(null);
    const rzp = new Razorpay({
      key: start.publicKey,
      order_id: start.clientSecret,
      amount: start.amountCents,
      currency: start.currency,
      description: `Order ${start.orderNumber}`,
      prefill: { ...(start.email ? { email: start.email } : {}), ...(start.phone ? { contact: start.phone } : {}) },
      handler: () => { window.location.assign(returnUrl); },
      modal: { ondismiss: () => { setBusy(false); } },
    });
    // Razorpay keeps its window open so the shopper can try another method;
    // we just show the reason under the button too.
    rzp.on("payment.failed", (r) => { setError(r.error?.description ?? "Your payment could not be completed."); });
    rzp.open();
  };

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">Pay securely by card, UPI, netbanking or wallet in Razorpay's payment window.</p>
      {error && <Alert tone="error">{error}</Alert>}
      <Button type="button" className="w-full" disabled={busy} onClick={open} data-testid="pay-submit">
        {busy ? "Waiting for payment…" : "Pay now"}
      </Button>
    </div>
  );
}
