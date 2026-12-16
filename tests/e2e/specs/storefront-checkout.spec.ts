import { expect, test, type Page } from "@playwright/test";
import { flushRedis, service } from "../lib/admin";
import {
  availableStock,
  buyableProduct,
  clearAccountCart,
  orderPayment,
  profileIdByEmail,
  sendStripeEvent,
  setAccountDelivery,
} from "../lib/checkout";
import { STOREFRONT_URL } from "../lib/env";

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
