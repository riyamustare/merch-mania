import { expect, test, type Page } from "@playwright/test";
import { flushRedis, service } from "../lib/admin";
import {
  availableStock,
  buyableProduct,
  clearAccountCart,
  orderPayment,
  payRazorpayOrder,
  profileIdByEmail,
  sendRazorpayEvent,
  sendStripeEvent,
  setAccountDelivery,
  setCardProvider,
  setStoreCurrency,
} from "../lib/checkout";
import { ADMIN_URL, STOREFRONT_URL } from "../lib/env";
import { loginStaffWithNewTotp } from "../lib/staff";

test.beforeEach(flushRedis);

const SF_ADDRESS = { fullName: "Grace Guest", line1: "1 Market St", city: "San Francisco", region: "CA", postalCode: "94105", country: "US" };

async function addToCartFromProductPage(page: Page, slug: string) {
  await page.goto(`${STOREFRONT_URL}/p/${slug}`);
  await expect(page.getByTestId("stock-status")).toHaveText(/in stock|left/i);
  await page.getByTestId("add-to-cart").click();
  await expect(page.getByTestId("add-to-cart-status")).toContainText("Added");
  await expect(page.getByTestId("cart-count")).toHaveText("1");
}

/** Seeded customers may have saved addresses anywhere; type a Bay Area one instead. */
async function useNewAddress(page: Page) {
  await expect(page.getByRole("heading", { name: "Delivery address" })).toBeVisible();
  const other = page.getByRole("radio", { name: "A different address" });
  if (await other.count()) await other.check();
}

async function fillGuestCheckout(page: Page, email: string) {
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Full name").fill(SF_ADDRESS.fullName);
  await page.getByLabel("Address", { exact: true }).fill(SF_ADDRESS.line1);
  await page.getByLabel("City").fill(SF_ADDRESS.city);
  await page.getByLabel("State / region").fill(SF_ADDRESS.region);
  await page.getByLabel("Postal code").fill(SF_ADDRESS.postalCode);
  await page.getByLabel("Country code").fill(SF_ADDRESS.country);
  // Bay Area address: local methods appear.
  await expect(page.getByTestId("method-same_day").or(page.getByTestId("method-pickup")).first()).toBeVisible();
}

test.describe("storefront: cart and checkout", () => {
  test("guest: add to cart, edit cart, COD checkout reserves stock", async ({ page }) => {
    const product = await buyableProduct();
    await addToCartFromProductPage(page, product.slug);

    await page.getByTestId("cart-link").click();
    await expect(page.getByTestId("cart-line")).toHaveCount(1);
    await page.getByTestId("line-qty").selectOption("2");
    await expect(page.getByTestId("cart-count")).toHaveText("2");
    await page.getByTestId("go-checkout").click();

    await expect(page).toHaveURL(/\/checkout$/);
    const email = `guest-${String(Date.now())}@example.com`;
    await fillGuestCheckout(page, email);
    await page.getByTestId("method-standard").check();
    await page.getByTestId("provider-cod").check();
    const total = await page.getByTestId("total").textContent();
    const lines = await page.getByTestId("order-summary").locator("li").allTextContents();
    expect(lines.join(" ")).toContain("2 ×");

    const variantId = await (async () => {
      const { data } = await service.from("product_variants").select("id").eq("product_id", product.id);
      return (data ?? []).map((v) => v.id);
    })();
    const before = await Promise.all(variantId.map(availableStock));

    await page.getByTestId("place-order").click();
    await expect(page).toHaveURL(/\/orders\/[0-9a-f-]+\?t=/);
    await expect(page.getByTestId("order-status")).toHaveText("Confirmed");
    await expect(page.getByTestId("payment-status")).toContainText("Cash on delivery");
    await expect(page.getByTestId("order-total")).toHaveText(total ?? "");
    await expect(page.getByTestId("order-delivery")).toContainText("Standard delivery");
    await expect(page.getByTestId("cart-count")).toHaveText("0");

    // Two units left the sellable stock (reserved until fulfilment).
    const after = await Promise.all(variantId.map(availableStock));
    expect(before.reduce((a, b) => a + b, 0) - after.reduce((a, b) => a + b, 0)).toBe(2);

    // The order link works in a fresh browser (capability URL), a wrong token does not.
    const url = page.url();
    const other = await page.context().browser()?.newPage();
    if (other) {
      await other.goto(url);
      await expect(other.getByTestId("order-status")).toHaveText("Confirmed");
      const bad = await other.goto(url.replace(/t=[0-9a-f-]+/, "t=00000000-0000-4000-8000-000000000000"));
      expect([200, 404]).toContain(bad?.status());
      await expect(other.getByTestId("order-status")).toHaveCount(0);
      await other.close();
    }
  });

  test("guest: card payment completes through a signed Stripe webhook", async ({ page }) => {
    const product = await buyableProduct();
    await addToCartFromProductPage(page, product.slug);
    await page.goto(`${STOREFRONT_URL}/checkout`);
    await fillGuestCheckout(page, `card-${String(Date.now())}@example.com`);
    await page.getByTestId("method-standard").check();
    await page.getByTestId("provider-stripe").check();
    await page.getByTestId("place-order").click();

    await expect(page).toHaveURL(/\/checkout\/pay\/[0-9a-f-]+\?t=/);
    const orderId = /\/checkout\/pay\/([0-9a-f-]+)/.exec(page.url())?.[1] ?? "";
    // The pay page created a PaymentIntent (stripe-mock locally) and attached it.
    await expect.poll(async () => (await orderPayment(orderId)).provider_ref, { timeout: 15_000 }).toMatch(/^pi_/);
    const payment = await orderPayment(orderId);

    // A forged event is rejected; the real one is accepted once, even if resent.
    const object = { id: payment.provider_ref, object: "payment_intent", status: "succeeded", amount: payment.amount_cents, currency: payment.currency.toLowerCase(), metadata: { order_id: orderId } };
    expect((await sendStripeEvent("payment_intent.succeeded", object, "whsec_wrong")).status).toBe(400);
    const ok = await sendStripeEvent("payment_intent.succeeded", object);
    expect(ok).toEqual({ status: 200, body: { received: true, duplicate: false } });

    const { data: order } = await service.from("orders").select("access_token").eq("id", orderId).single();
    await page.goto(`${STOREFRONT_URL}/orders/${orderId}?t=${order?.access_token ?? ""}`);
    // The queue worker runs every few seconds; the page refreshes itself while pending.
    await expect(page.getByTestId("payment-status")).toContainText("Paid", { timeout: 30_000 });
    await expect(page.getByTestId("order-status")).toHaveText("Confirmed");
  });

  test("a customer restricted to Pickup only sees Pickup at checkout", async ({ page }) => {
    // Not used by other specs (storefront-email resets customer7's password).
    const email = "customer8@example.com";
    const profileId = await profileIdByEmail(email);
    await clearAccountCart(profileId);
    await setAccountDelivery(profileId, ["pickup"]);
    try {
      await page.goto(`${STOREFRONT_URL}/login`);
      const signIn = page.getByRole("form", { name: "Sign in with email" });
      await signIn.getByLabel("Email").fill(email);
      await signIn.getByLabel("Password").fill("Password123!");
      await signIn.getByRole("button", { name: "Sign in" }).click();
      await expect(page).toHaveURL(/\/account/);

      const product = await buyableProduct();
      await addToCartFromProductPage(page, product.slug);
      await page.goto(`${STOREFRONT_URL}/checkout`);
      await useNewAddress(page);
      await page.getByLabel("Full name").fill("Customer Eight");
      await page.getByLabel("Address", { exact: true }).fill("1 Market St");
      await page.getByLabel("City").fill("San Francisco");
      await page.getByLabel("State / region").fill("CA");
      await page.getByLabel("Postal code").fill("94105");
      await page.getByLabel("Country code").fill("US");

      const methods = page.getByTestId("delivery-methods").locator('input[name="method"]');
      await expect(methods).toHaveCount(1);
      await expect(page.getByTestId("method-pickup")).toBeChecked();
      await expect(page.getByTestId("shipping")).toHaveText("Free");

      await page.getByTestId("provider-cod").check();
      await page.getByTestId("place-order").click();
      await expect(page.getByTestId("order-delivery")).toContainText("Store pickup");

      // Lifting the restriction brings the other methods back.
      await setAccountDelivery(profileId, null);
      await addToCartFromProductPage(page, product.slug);
      await page.goto(`${STOREFRONT_URL}/checkout`);
      await useNewAddress(page);
      await page.getByLabel("Full name").fill("Customer Eight");
      await page.getByLabel("Address", { exact: true }).fill("1 Market St");
      await page.getByLabel("City").fill("San Francisco");
      await page.getByLabel("Postal code").fill("94105");
      await page.getByLabel("Country code").fill("US");
      await expect(page.getByTestId("method-standard")).toBeVisible();
      expect(await page.getByTestId("delivery-methods").locator('input[name="method"]').count()).toBeGreaterThan(1);
    } finally {
      await setAccountDelivery(profileId, null);
      await clearAccountCart(profileId);
    }
  });

  test("cart API rejects cross-site writes", async ({ request }) => {
    const res = await request.post(`${STOREFRONT_URL}/api/cart/items`, {
      headers: { origin: "https://evil.example.com", "content-type": "application/json" },
      data: { variantId: "00000000-0000-4000-8000-000000000001", qty: 1 },
    });
    expect(res.status()).toBe(403);
  });
});

test.describe("payments: switching the gateway to Razorpay and back", () => {
  // A Razorpay store sells in INR, so this runs in INR; the seed data is USD.
  test.beforeEach(async () => { await setStoreCurrency("INR"); await flushRedis(); });
  test.afterEach(async () => { await setCardProvider("stripe"); await setStoreCurrency("USD"); await flushRedis(); });

  test("owner switches to Razorpay; a guest pays through Razorpay; staff refund it there; switching back restores Stripe", async ({ page, browser }) => {
    // The owner switches the gateway (Settings → Payments, Owner-only).
    await loginStaffWithNewTotp(page, "owner@example.com");
    await page.goto(`${ADMIN_URL}/settings/payments`);
    await expect(page.getByRole("region", { name: "Online payment" })).toContainText("Keys set");
    await page.getByTestId("gateway-razorpay").check();
    await expect(page.getByText(/Razorpay accounts take INR by default/)).toHaveCount(0); // INR store: no currency warning
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Saved." })).toContainText("New checkouts now pay online with Razorpay");

    // A guest checks out: checkout now offers Razorpay instead of Stripe.
    const shopper = await browser.newPage();
    const product = await buyableProduct();
    await addToCartFromProductPage(shopper, product.slug);
    await shopper.goto(`${STOREFRONT_URL}/checkout`);
    await fillGuestCheckout(shopper, `rzp-${String(Date.now())}@example.com`);
    await shopper.getByTestId("method-standard").check();
    await expect(shopper.getByTestId("provider-stripe")).toHaveCount(0);
    await shopper.getByTestId("provider-razorpay").check();
    await expect(shopper.getByTestId("place-order")).toHaveText("Continue to payment");
    await expect(shopper.getByTestId("total")).toContainText("₹");
    await shopper.getByTestId("place-order").click();

    await expect(shopper).toHaveURL(/\/checkout\/pay\/[0-9a-f-]+\?t=/);
    const orderId = /\/checkout\/pay\/([0-9a-f-]+)/.exec(shopper.url())?.[1] ?? "";
    // The pay page created a Razorpay order (the local mock) and attached it.
    await expect.poll(async () => (await orderPayment(orderId)).provider_ref, { timeout: 15_000 }).toMatch(/^order_/);
    const payment = await orderPayment(orderId);
    expect(payment.provider).toBe("razorpay");
    expect(payment.currency).toBe("INR");
    await expect(shopper.getByTestId("pay-amount")).toContainText("₹");

    // The shopper pays in Razorpay's window; Razorpay calls our webhook.
    const paid = await payRazorpayOrder(payment.provider_ref ?? "");
    const eventPayload = { payment: { entity: paid } };
    expect((await sendRazorpayEvent("payment.captured", eventPayload, "wrong_secret")).status).toBe(400);
    const eventId = `evt_${String(Date.now())}`;
    expect(await sendRazorpayEvent("payment.captured", eventPayload, undefined, eventId)).toEqual({ status: 200, body: { received: true, duplicate: false } });
    expect((await sendRazorpayEvent("payment.captured", eventPayload, undefined, eventId)).body.duplicate).toBe(true);

    const { data: order } = await service.from("orders").select("access_token, total_cents").eq("id", orderId).single();
    await shopper.goto(`${STOREFRONT_URL}/orders/${orderId}?t=${order?.access_token ?? ""}`);
    await expect(shopper.getByTestId("payment-status")).toContainText("Card, UPI or netbanking · Paid", { timeout: 30_000 });
    await expect(shopper.getByTestId("order-status")).toHaveText("Confirmed");
    await shopper.close();

    // Switch back to Stripe before refunding: the refund must still go to Razorpay.
    await page.goto(`${ADMIN_URL}/settings/payments`);
    await page.getByTestId("gateway-stripe").check();
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Saved." })).toContainText("New checkouts now pay online with Stripe");

    await page.goto(`${ADMIN_URL}/orders/${orderId}`);
    await expect(page.getByTestId("payment-status")).toHaveText("Paid");
    await expect(page.getByText("Razorpay", { exact: true }).first()).toBeVisible();
    await page.getByRole("button", { name: "Refund", exact: true }).click();
    await page.getByLabel(/^Amount/).fill(((order?.total_cents ?? 0) / 100).toFixed(2));
    await page.getByLabel("Reason").fill("Changed mind");
    await page.getByRole("button", { name: /^Refund ₹/ }).click();
    await expect(page.getByTestId("refund-list")).toContainText("Succeeded");
    await expect(page.getByTestId("payment-status")).toHaveText("Refunded");
    const { data: refunds } = await service.from("refunds").select("status, provider_ref").eq("order_id", orderId);
    expect(refunds?.map((r) => r.status)).toEqual(["succeeded"]);
    expect(refunds?.[0]?.provider_ref).toMatch(/^rfnd_/);

    // New checkouts offer Stripe again.
    const next = await browser.newPage();
    await addToCartFromProductPage(next, product.slug);
    await next.goto(`${STOREFRONT_URL}/checkout`);
    await fillGuestCheckout(next, `stripe-again-${String(Date.now())}@example.com`);
    await next.getByTestId("method-standard").check();
    await expect(next.getByTestId("provider-stripe")).toBeVisible();
    await expect(next.getByTestId("provider-razorpay")).toHaveCount(0);
    await next.close();
  });
});
