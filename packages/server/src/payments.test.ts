import { describe, expect, it, vi } from "vitest";
import { createStripeProvider, stripeClientOptions, stripeConfigFromEnv } from "./payments";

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

describe("getStripeProvider", () => {
  it("is null without a secret key and cached once configured", async () => {
    vi.resetModules();
    vi.stubEnv("STRIPE_SECRET_KEY", "");
    const a = await import("./payments");
    expect(a.getStripeProvider()).toBeNull();

    vi.resetModules();
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_123");
    vi.stubEnv("STRIPE_API_BASE", apiBase);
    const b = await import("./payments");
    const p = b.getStripeProvider();
    expect(p?.name).toBe("stripe");
    expect(b.getStripeProvider()).toBe(p);
    vi.unstubAllEnvs();
  });
});
