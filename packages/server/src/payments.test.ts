import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  RazorpayError,
  configuredPaymentProviders,
  createRazorpayProvider,
  createStripeProvider,
  isOnlineProvider,
  paymentPublicKey,
  razorpayConfigFromEnv,
  stripeClientOptions,
  stripeConfigFromEnv,
} from "./payments";
import { startRazorpayMock } from "./test/razorpay-mock";

// stripe-mock (infra/docker-compose.dev.yml, CI service) speaks the real API.
const apiBase = process.env.STRIPE_API_BASE ?? "http://127.0.0.1:12111";

describe("stripe config", () => {
  it("reads env and points the SDK at a mock host", () => {
    expect(stripeConfigFromEnv({})).toBeNull();
    expect(stripeConfigFromEnv({ STRIPE_SECRET_KEY: "sk_test_x", STRIPE_API_BASE: "" })).toEqual({ secretKey: "sk_test_x", apiBase: undefined });
    expect(stripeClientOptions({ secretKey: "k", apiBase: "http://127.0.0.1:12111" })).toMatchObject({ host: "127.0.0.1", port: "12111", protocol: "http" });
    expect(stripeClientOptions({ secretKey: "k", apiBase: "https://stripe.internal" })).toMatchObject({ port: 443, protocol: "https" });
    expect(stripeClientOptions({ secretKey: "k" }).host).toBeUndefined();
  });
});

describe("stripe provider (stripe-mock)", () => {
  const stripe = createStripeProvider({ secretKey: "sk_test_123", apiBase });

  it("creates and retrieves a PaymentIntent", async () => {
    const s = await stripe.createPayment({ orderId: "00000000-0000-4000-8000-000000000001", orderNumber: "ORD-1", amountCents: 2859, currency: "USD", email: "a@example.com" });
    expect(s.providerRef).toMatch(/^pi_/);
    expect(s.clientSecret).toBeTruthy();
    expect(s.amountCents).toBe(2859);
    expect(s.currency).toBe("USD");
    const again = await stripe.retrievePayment(s.providerRef);
    expect(again.providerRef).toBe(s.providerRef);
  });

  it("refunds a payment and cancels an unpaid one", async () => {
    const s = await stripe.createPayment({ orderId: "00000000-0000-4000-8000-000000000002", orderNumber: "ORD-2", amountCents: 1000, currency: "USD" });
    const r = await stripe.refundPayment({ refundId: "00000000-0000-4000-8000-0000000000aa", providerRef: s.providerRef, amountCents: 400 });
    expect(r.providerRef).toMatch(/^re_/);
    expect(typeof r.status).toBe("string");
    await expect(stripe.cancelPayment(s.providerRef)).resolves.toBeUndefined();
  });

  it("treats cancelling an unknown payment as already released, but surfaces other errors", async () => {
    await expect(stripe.cancelPayment("pi_does_not_exist")).resolves.toBeUndefined();
    const broken = createStripeProvider({ secretKey: "sk_test_123", apiBase: "http://127.0.0.1:1" });
    await expect(broken.cancelPayment("pi_x")).rejects.toThrow();
  });
});

describe("razorpay config", () => {
  it("needs both keys", () => {
    expect(razorpayConfigFromEnv({})).toBeNull();
    expect(razorpayConfigFromEnv({ RAZORPAY_KEY_ID: "rzp_test_x" })).toBeNull();
    expect(razorpayConfigFromEnv({ RAZORPAY_KEY_ID: "rzp_test_x", RAZORPAY_KEY_SECRET: "s", RAZORPAY_API_BASE: "" }))
      .toEqual({ keyId: "rzp_test_x", keySecret: "s", apiBase: undefined });
  });

  it("reports configured gateways and their browser keys", () => {
    expect(configuredPaymentProviders({ STRIPE_SECRET_KEY: "sk", RAZORPAY_KEY_ID: "rzp_test_x" })).toEqual({ stripe: true, razorpay: false });
    expect(paymentPublicKey("stripe", { NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: "pk_test" })).toBe("pk_test");
    expect(paymentPublicKey("razorpay", { RAZORPAY_KEY_ID: "rzp_test_x", RAZORPAY_KEY_SECRET: "never" })).toBe("rzp_test_x");
    expect(paymentPublicKey("razorpay", {})).toBe("");
    expect([isOnlineProvider("stripe"), isOnlineProvider("razorpay"), isOnlineProvider("cod"), isOnlineProvider(null)]).toEqual([true, true, false, false]);
  });
});

describe("razorpay provider (local mock)", () => {
  let mock: { url: string; server: Server };
  beforeAll(async () => { mock = await startRazorpayMock(); });
  afterAll(() => { mock.server.close(); });
  const rzp = () => createRazorpayProvider({ keyId: "rzp_test_123", keySecret: "secret", apiBase: mock.url });
  const pay = async (orderRef: string, status = "captured") => {
    const res = await fetch(`${mock.url}/_mock/orders/${orderRef}/pay`, { method: "POST", body: JSON.stringify({ status }) });
    return ((await res.json()) as { payment: { id: string } }).payment.id;
  };

  it("creates and retrieves an order, with our order id in the notes", async () => {
    const s = await rzp().createPayment({ orderId: "00000000-0000-4000-8000-000000000011", orderNumber: "ORD-11", amountCents: 2859, currency: "inr" });
    expect(s.providerRef).toMatch(/^order_[A-Za-z0-9]{14}$/);
    expect(s).toMatchObject({ clientSecret: s.providerRef, amountCents: 2859, currency: "INR", status: "created" });
    const again = await rzp().retrievePayment(s.providerRef);
    expect(again).toEqual(s);
    await pay(s.providerRef);
    expect((await rzp().retrievePayment(s.providerRef)).status).toBe("paid");
  });

  it("refunds the captured payment once per refund id, even when retried", async () => {
    const p = rzp();
    const s = await p.createPayment({ orderId: "00000000-0000-4000-8000-000000000012", orderNumber: "ORD-12", amountCents: 5000, currency: "INR" });
    await pay(s.providerRef, "failed");
    const payId = await pay(s.providerRef); // a retry on the same order succeeds
    const refundId = "00000000-0000-4000-8000-0000000000bb";
    const r1 = await p.refundPayment({ refundId, providerRef: s.providerRef, amountCents: 2000 });
    expect(r1).toEqual({ providerRef: expect.stringMatching(/^rfnd_/) as string, status: "succeeded" });
    const r2 = await p.refundPayment({ refundId, providerRef: s.providerRef, amountCents: 2000 });
    expect(r2.providerRef).toBe(r1.providerRef);
    // A second, different refund: by payment id directly.
    const r3 = await p.refundPayment({ refundId: "00000000-0000-4000-8000-0000000000cc", providerRef: payId, amountCents: 3000 });
    expect(r3.providerRef).not.toBe(r1.providerRef);
    await expect(p.refundPayment({ refundId: "00000000-0000-4000-8000-0000000000dd", providerRef: payId, amountCents: 100 }))
      .rejects.toThrow(/greater than amount captured/);
  });

  it("finds an earlier refund past the first page of the payment's refunds", async () => {
    const p = rzp();
    const s = await p.createPayment({ orderId: "00000000-0000-4000-8000-000000000015", orderNumber: "ORD-15", amountCents: 15000, currency: "INR" });
    await pay(s.providerRef);
    const id = (n: number) => `00000000-0000-4000-9000-${String(n).padStart(12, "0")}`;
    const first = await p.refundPayment({ refundId: id(0), providerRef: s.providerRef, amountCents: 100 });
    for (let n = 1; n <= 120; n++) await p.refundPayment({ refundId: id(n), providerRef: s.providerRef, amountCents: 100 });
    // The first refund is now on the second page (newest first, 100 a page): a retry must not pay it again.
    const retry = await p.refundPayment({ refundId: id(0), providerRef: s.providerRef, amountCents: 100 });
    expect(retry.providerRef).toBe(first.providerRef);
  });

  it("refuses to refund an order that was never paid, and cancelling is a no-op", async () => {
    const p = rzp();
    const s = await p.createPayment({ orderId: "00000000-0000-4000-8000-000000000013", orderNumber: "ORD-13", amountCents: 1000, currency: "INR" });
    await expect(p.refundPayment({ refundId: "00000000-0000-4000-8000-0000000000ee", providerRef: s.providerRef, amountCents: 100 }))
      .rejects.toThrow(/no captured payment/);
    await expect(p.cancelPayment(s.providerRef)).resolves.toBeUndefined();
  });

  it("surfaces Razorpay errors with their code", async () => {
    const bad = createRazorpayProvider({ keyId: "nope", keySecret: "x", apiBase: mock.url });
    const err = await bad.retrievePayment("order_x").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RazorpayError);
    expect(err).toMatchObject({ status: 401, code: "BAD_REQUEST_ERROR", message: "Authentication failed" });
    await expect(rzp().createPayment({ orderId: "x", orderNumber: "ORD-14", amountCents: 50, currency: "INR" })).rejects.toThrow(/atleast/);
  });

  it("retries a GET once on network errors and 5xx, never a POST", async () => {
    const calls: string[] = [];
    let n = 0;
    const flaky: typeof fetch = (input, init) => {
      calls.push(`${init?.method ?? "GET"} ${input instanceof Request ? input.url : input.toString()}`);
      n++;
      if (n === 2) return Promise.resolve(new Response("oops", { status: 502 }));
      if (n === 3) return Promise.resolve(Response.json({ id: "order_A", amount: 100, currency: "INR", status: "created" }));
      return Promise.reject(new TypeError("fetch failed"));
    };
    const p = createRazorpayProvider({ keyId: "rzp_test_1", keySecret: "s", apiBase: "http://rzp.test/", fetch: flaky });
    await expect(p.retrievePayment("order_A")).rejects.toMatchObject({ status: 502 }); // network error, then 502 on the retry
    expect((await p.retrievePayment("order_A")).providerRef).toBe("order_A");
    await expect(p.createPayment({ orderId: "x", orderNumber: "ORD-1", amountCents: 100, currency: "INR" })).rejects.toThrow("fetch failed");
    expect(calls.at(-1)).toBe("POST http://rzp.test/v1/orders");
    expect(calls).toHaveLength(4);
  });
});

describe("getPaymentProvider", () => {
  it("returns the client for an order's gateway, null when unconfigured, cached once built", async () => {
    vi.resetModules();
    vi.stubEnv("STRIPE_SECRET_KEY", "");
    vi.stubEnv("RAZORPAY_KEY_ID", "");
    const a = await import("./payments");
    expect(a.getPaymentProvider("stripe")).toBeNull();
    expect(a.getPaymentProvider("razorpay")).toBeNull();
    expect(a.getPaymentProvider("cod")).toBeNull();

    vi.resetModules();
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_123");
    vi.stubEnv("STRIPE_API_BASE", apiBase);
    vi.stubEnv("RAZORPAY_KEY_ID", "rzp_test_123");
    vi.stubEnv("RAZORPAY_KEY_SECRET", "secret");
    const b = await import("./payments");
    const s = b.getPaymentProvider("stripe");
    const r = b.getPaymentProvider("razorpay");
    expect([s?.name, r?.name]).toEqual(["stripe", "razorpay"]);
    expect(b.getPaymentProvider("stripe")).toBe(s);
    expect(b.getPaymentProvider("razorpay")).toBe(r);
    vi.unstubAllEnvs();
  });
});
