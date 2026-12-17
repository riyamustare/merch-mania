import "server-only";
import Stripe from "stripe";

/**
 * Payment providers behind one interface, so checkout code never imports a
 * vendor SDK directly. Cash on delivery needs no provider call: `place_order`
 * confirms COD orders itself.
 *
 * The database stays the source of truth for amounts: callers pass the
 * order's `total_cents`/`currency` as returned by `place_order`, and the
 * webhook handler rejects a succeeded payment whose amount or currency differs.
 */
export interface CreatePaymentInput {
  orderId: string;
  orderNumber: string;
  amountCents: number;
  currency: string;
  email?: string | undefined;
}

export interface PaymentSession {
  providerRef: string;
  clientSecret: string;
  status: string;
  amountCents: number;
  currency: string;
}

export interface RefundInput {
  /** Our refund row id: the idempotency key, so a retried refund never pays out twice. */
  refundId: string;
  providerRef: string;
  amountCents: number;
}

export interface RefundResult {
  providerRef: string;
  /** "succeeded" | "pending" | "failed" | "canceled" | "requires_action" (Stripe's refund statuses). */
  status: string;
}

export interface PaymentProviderClient {
  readonly name: "stripe";
  /** Idempotent per order: calling twice returns the same payment. */
  createPayment(input: CreatePaymentInput): Promise<PaymentSession>;
  retrievePayment(providerRef: string): Promise<PaymentSession>;
  /** Idempotent per refund id. */
  refundPayment(input: RefundInput): Promise<RefundResult>;
  /** Releases an uncaptured / unpaid PaymentIntent (order cancelled before payment). */
  cancelPayment(providerRef: string): Promise<void>;
}

export interface StripeConfig {
  secretKey: string;
  /** Override for stripe-mock in dev/CI, e.g. http://127.0.0.1:12111. */
  apiBase?: string | undefined;
}

export function stripeConfigFromEnv(env: NodeJS.ProcessEnv = process.env): StripeConfig | null {
  const secretKey = env.STRIPE_SECRET_KEY;
  if (!secretKey) return null;
  return { secretKey, apiBase: env.STRIPE_API_BASE || undefined };
}

export function stripeClientOptions(cfg: StripeConfig): Stripe.StripeConfig {
  const opts: Stripe.StripeConfig = { maxNetworkRetries: 2, timeout: 10_000, telemetry: false };
  if (cfg.apiBase) {
    const url = new URL(cfg.apiBase);
    opts.host = url.hostname;
    opts.port = url.port || (url.protocol === "https:" ? 443 : 80);
    opts.protocol = url.protocol === "https:" ? "https" : "http";
  }
  return opts;
}

function toSession(pi: Stripe.PaymentIntent): PaymentSession {
  if (!pi.client_secret) throw new Error(`PaymentIntent ${pi.id} has no client secret`);
  return { providerRef: pi.id, clientSecret: pi.client_secret, status: pi.status, amountCents: pi.amount, currency: pi.currency.toUpperCase() };
}

export function createStripeProvider(cfg: StripeConfig): PaymentProviderClient {
  const stripe = new Stripe(cfg.secretKey, stripeClientOptions(cfg));
  return {
    name: "stripe",
    async createPayment(input) {
      const pi = await stripe.paymentIntents.create(
        {
          amount: input.amountCents,
          currency: input.currency.toLowerCase(),
          automatic_payment_methods: { enabled: true },
          description: `Order ${input.orderNumber}`,
          ...(input.email ? { receipt_email: input.email } : {}),
          // The webhook handler uses order_id to find the order even if the
          // attach step never ran (e.g. the browser closed mid-request).
          metadata: { order_id: input.orderId, order_number: input.orderNumber },
        },
        // Stripe replays the original response for 24h, so a retried checkout
        // never creates a second PaymentIntent for the same order.
        { idempotencyKey: `order-${input.orderId}` },
      );
      return toSession(pi);
    },
    async retrievePayment(providerRef) {
      return toSession(await stripe.paymentIntents.retrieve(providerRef));
    },
    async refundPayment(input) {
      const refund = await stripe.refunds.create(
        { payment_intent: input.providerRef, amount: input.amountCents, metadata: { refund_id: input.refundId } },
        { idempotencyKey: `refund-${input.refundId}` },
      );
      return { providerRef: refund.id, status: refund.status ?? "pending" };
    },
    async cancelPayment(providerRef) {
      try {
        await stripe.paymentIntents.cancel(providerRef);
      } catch (err) {
        // Already succeeded/cancelled: nothing to release.
        if (err instanceof Stripe.errors.StripeInvalidRequestError) return;
        throw err;
      }
    },
  };
}

let cached: PaymentProviderClient | null | undefined;

/** The configured Stripe provider, or null when Stripe isn't set up. */
export function getStripeProvider(): PaymentProviderClient | null {
  if (cached === undefined) {
    const cfg = stripeConfigFromEnv();
    cached = cfg ? createStripeProvider(cfg) : null;
  }
  return cached;
}
