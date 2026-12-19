import "server-only";
import Stripe from "stripe";

/**
 * Online payment gateways (Stripe, Razorpay) behind one interface, so checkout
 * and admin code never import a vendor SDK directly. Cash on delivery needs no
 * provider call: `place_order` confirms COD orders itself.
 *
 * Which gateway new checkouts use is a store setting (`card_provider`). Every
 * order records its own gateway, so always look the client up by the order's
 * `payment_provider` with `getPaymentProvider`, never by the current setting.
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

export type OnlineProvider = "stripe" | "razorpay";
export const ONLINE_PROVIDERS: readonly OnlineProvider[] = ["stripe", "razorpay"];
export const isOnlineProvider = (p: string | null | undefined): p is OnlineProvider => p === "stripe" || p === "razorpay";

export interface PaymentSession {
  /** Stripe PaymentIntent `pi_…` or Razorpay order `order_…`: stored as payments.provider_ref. */
  providerRef: string;
  /** What the browser needs to pay: Stripe's client secret, or the Razorpay order id. */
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
  /** "succeeded" (money returned) | "pending" (accepted, settling) | "failed" | "canceled". */
  status: "succeeded" | "pending" | "failed" | "canceled";
}

export interface PaymentProviderClient {
  readonly name: OnlineProvider;
  /** Idempotent per order: calling twice returns the same payment. */
  createPayment(input: CreatePaymentInput): Promise<PaymentSession>;
  retrievePayment(providerRef: string): Promise<PaymentSession>;
  /** Idempotent per refund id. */
  refundPayment(input: RefundInput): Promise<RefundResult>;
  /** Releases an uncaptured / unpaid payment (order cancelled before payment). */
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
      const st = refund.status;
      return { providerRef: refund.id, status: st === "succeeded" || st === "failed" || st === "canceled" ? st : "pending" };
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

// -----------------------------------------------------------------------------
// Razorpay (https://razorpay.com/docs/api/): plain REST with Basic auth.
// -----------------------------------------------------------------------------

export interface RazorpayConfig {
  keyId: string;
  keySecret: string;
  /** Override for a local mock, e.g. http://127.0.0.1:12112. Defaults to https://api.razorpay.com. */
  apiBase?: string | undefined;
  /** Injected in tests. */
  fetch?: typeof fetch;
}

export function razorpayConfigFromEnv(env: NodeJS.ProcessEnv = process.env): RazorpayConfig | null {
  const keyId = env.RAZORPAY_KEY_ID;
  const keySecret = env.RAZORPAY_KEY_SECRET;
  if (!keyId || !keySecret) return null;
  return { keyId, keySecret, apiBase: env.RAZORPAY_API_BASE || undefined };
}

export class RazorpayError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
    this.name = "RazorpayError";
  }
}

interface RzpOrder { id: string; amount: number; currency: string; status: string }
interface RzpPayment { id: string; status: string; order_id: string | null }
interface RzpRefund { id: string; status: string; notes?: Record<string, string> | unknown[] }

export function createRazorpayProvider(cfg: RazorpayConfig): PaymentProviderClient {
  const base = (cfg.apiBase ?? "https://api.razorpay.com").replace(/\/$/, "");
  const doFetch = cfg.fetch ?? fetch;
  const auth = `Basic ${Buffer.from(`${cfg.keyId}:${cfg.keySecret}`).toString("base64")}`;

  async function call<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
    // GETs are safe to retry once; POSTs are made idempotent by the callers.
    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        res = await doFetch(`${base}/v1${path}`, {
          method,
          headers: { authorization: auth, ...(body === undefined ? {} : { "content-type": "application/json" }) },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          signal: AbortSignal.timeout(10_000),
        });
      } catch (err) {
        if (method === "GET" && attempt === 0) continue;
        throw err;
      }
      if (res.status >= 500 && method === "GET" && attempt === 0) continue;
      const data = (await res.json().catch(() => ({}))) as { error?: { code?: string; description?: string } };
      if (!res.ok) {
        throw new RazorpayError(res.status, data.error?.code ?? "UNKNOWN", data.error?.description ?? `Razorpay HTTP ${String(res.status)}`);
      }
      return data as T;
    }
  }

  const toSession = (o: RzpOrder): PaymentSession => ({
    providerRef: o.id, clientSecret: o.id, status: o.status, amountCents: o.amount, currency: o.currency.toUpperCase(),
  });

  /** Refunds go against the captured payment (pay_…), found from the Razorpay order. */
  async function capturedPaymentId(ref: string): Promise<string> {
    if (ref.startsWith("pay_")) return ref;
    const list = await call<{ items: RzpPayment[] }>("GET", `/orders/${encodeURIComponent(ref)}/payments`);
    const paid = list.items.find((p) => p.status === "captured" || p.status === "refunded");
    if (!paid) throw new RazorpayError(400, "BAD_REQUEST_ERROR", `Razorpay order ${ref} has no captured payment`);
    return paid.id;
  }

  /** An earlier refund of this payment carrying our refund id in its notes (every page is read). */
  async function findRefund(paymentId: string, refundId: string): Promise<RzpRefund | undefined> {
    const pageSize = 100; // Razorpay's maximum; the default is only 10.
    for (let skip = 0; ; skip += pageSize) {
      const page = await call<{ items: RzpRefund[] }>(
        "GET", `/payments/${encodeURIComponent(paymentId)}/refunds?count=${String(pageSize)}&skip=${String(skip)}`,
      );
      const hit = page.items.find((r) => !Array.isArray(r.notes) && r.notes?.refund_id === refundId);
      if (hit || page.items.length < pageSize) return hit;
    }
  }

  return {
    name: "razorpay",
    async createPayment(input) {
      // Razorpay has no idempotency keys: the storefront reuses the order already
      // attached to our order (payments.provider_ref) before creating another.
      const o = await call<RzpOrder>("POST", "/orders", {
        amount: input.amountCents,
        currency: input.currency.toUpperCase(),
        receipt: input.orderNumber.slice(0, 40),
        // The webhook finds our order by notes.order_id even if attaching failed.
        notes: { order_id: input.orderId, order_number: input.orderNumber },
      });
      return toSession(o);
    },
    async retrievePayment(providerRef) {
      return toSession(await call<RzpOrder>("GET", `/orders/${encodeURIComponent(providerRef)}`));
    },
    async refundPayment(input) {
      const paymentId = await capturedPaymentId(input.providerRef);
      // Our refund id travels in notes; a retry finds the earlier refund instead of paying twice.
      const prior = await findRefund(paymentId, input.refundId);
      const refund = prior ?? await call<RzpRefund>("POST", `/payments/${encodeURIComponent(paymentId)}/refund`, {
        amount: input.amountCents,
        receipt: input.refundId,
        notes: { refund_id: input.refundId },
      });
      // Razorpay: "processed" = done, "pending" = in progress, "failed".
      const status = refund.status === "processed" ? "succeeded" : refund.status === "failed" ? "failed" : "pending";
      return { providerRef: refund.id, status };
    },
    async cancelPayment() {
      // Razorpay orders can't be cancelled, and payments authorised but never
      // captured are refunded by Razorpay automatically. Nothing to release.
    },
  };
}

// -----------------------------------------------------------------------------
// Lookup
// -----------------------------------------------------------------------------

const clients = new Map<OnlineProvider, PaymentProviderClient | null>();

/**
 * The client for an order's gateway, or null when that gateway has no keys
 * configured. Pass the order's `payment_provider`; "cod" and unknown values give null.
 */
export function getPaymentProvider(name: string | null | undefined): PaymentProviderClient | null {
  if (!isOnlineProvider(name)) return null;
  if (!clients.has(name)) {
    if (name === "stripe") {
      const cfg = stripeConfigFromEnv();
      clients.set(name, cfg ? createStripeProvider(cfg) : null);
    } else {
      const cfg = razorpayConfigFromEnv();
      clients.set(name, cfg ? createRazorpayProvider(cfg) : null);
    }
  }
  return clients.get(name) ?? null;
}

/** Which gateways have their server keys set (for the admin payments page). */
export function configuredPaymentProviders(env: NodeJS.ProcessEnv = process.env): Record<OnlineProvider, boolean> {
  return { stripe: stripeConfigFromEnv(env) !== null, razorpay: razorpayConfigFromEnv(env) !== null };
}

/**
 * The browser-side key for a gateway: Stripe's publishable key, or the Razorpay
 * key id (public by design: Razorpay Checkout needs it; the key secret never leaves the server).
 */
export function paymentPublicKey(name: OnlineProvider, env: NodeJS.ProcessEnv = process.env): string {
  return (name === "stripe" ? env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY : env.RAZORPAY_KEY_ID) ?? "";
}
