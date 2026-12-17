import { expect, test, type Page } from "@playwright/test";
import { flushRedis, service } from "../lib/admin";
import { buyableProduct, clearAccountCart, profileIdByEmail, setAccountDelivery } from "../lib/checkout";
import { ADMIN_URL, STOREFRONT_URL } from "../lib/env";
import { loginStaffWithNewTotp } from "../lib/staff";

test.beforeEach(flushRedis);

const dollars = (cents: number) => (cents / 100).toFixed(2);

/** A paid card order that hasn't shipped and has no refunds yet (seed data). */
async function refundableCardOrder() {
  const { data, error } = await service
    .from("orders")
    .select("id, total_cents, order_number")
    .eq("payment_provider", "stripe")
    .eq("payment_status", "paid")
    .eq("fulfillment_status", "packed")
    .eq("refunded_cents", 0)
    .gt("total_cents", 500)
    .order("placed_at", { ascending: false })
    .limit(1)
    .single();
  if (error) throw error;
  return data;
}

async function refund(page: Page, amount: string, reason: string) {
  await page.getByRole("button", { name: "Refund", exact: true }).click();
  await page.getByLabel(/^Amount/).fill(amount);
  await page.getByLabel("Reason").fill(reason);
  await page.getByRole("button", { name: /^Refund \$/ }).click();
}

test.describe("admin: orders, roles and customer delivery", () => {
  test("partial then full card refund (Stripe test API), audit-logged", async ({ page }) => {
    const order = await refundableCardOrder();
    await loginStaffWithNewTotp(page, "orders@example.com");
    await page.goto(`${ADMIN_URL}/orders/${order.id}`);
    await expect(page.getByTestId("payment-status")).toHaveText("Paid");

    await refund(page, "1.00", "Damaged packaging");
    await expect(page.getByTestId("refund-list")).toContainText("Succeeded");
    await expect(page.getByTestId("payment-status")).toHaveText("Partially refunded");
    await expect(page.getByTestId("refunded-total")).toContainText("1.00");

    // Refunding more than what's left is refused before it reaches Stripe.
    await page.getByRole("button", { name: "Refund", exact: true }).click();
    await page.getByLabel(/^Amount/).fill(dollars(order.total_cents));
    await page.getByLabel("Reason").fill("Too much");
    await expect(page.getByRole("button", { name: /^Refund \$/ })).toBeDisabled();
    await page.getByRole("button", { name: "Cancel", exact: true }).click();

    await refund(page, dollars(order.total_cents - 100), "Customer returned the rest");
    await expect(page.getByTestId("payment-status")).toHaveText("Refunded");
    await expect(page.getByTestId("refund-list").locator("li")).toHaveCount(2);
    await expect(page.getByRole("button", { name: "Refund", exact: true })).toHaveCount(0);

    const { data: refunds } = await service.from("refunds").select("status, amount_cents, provider_ref").eq("order_id", order.id);
    expect(refunds?.map((r) => r.status)).toEqual(["succeeded", "succeeded"]);
    expect(refunds?.reduce((s, r) => s + r.amount_cents, 0)).toBe(order.total_cents);
    expect(refunds?.every((r) => r.provider_ref)).toBe(true);
    const { count } = await service.from("audit_log").select("id", { count: "exact", head: true }).eq("entity_type", "refunds").in("entity_id", await refundIds(order.id));
    expect(count).toBeGreaterThanOrEqual(2);
  });

  test("warehouse staff: fulfilment and stock only, no customers, refunds or catalog edits", async ({ page }) => {
    const order = await refundableCardOrder();
    await loginStaffWithNewTotp(page, "warehouse@example.com");
    const nav = page.getByRole("navigation");
    await expect(nav.getByRole("link", { name: "Orders" })).toBeVisible();
    await expect(nav.getByRole("link", { name: "Inventory" })).toBeVisible();
    await expect(nav.getByRole("link", { name: "Customers" })).toHaveCount(0);
    await expect(nav.getByRole("link", { name: "Audit log" })).toHaveCount(0);

    await page.goto(`${ADMIN_URL}/orders/${order.id}`);
    await expect(page.getByTestId("order-number")).toBeVisible();
    await expect(page.getByRole("button", { name: "Refund", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /cancel order/i })).toHaveCount(0);
    // Fulfilment is theirs: the order can be marked shipped.
    await expect(page.getByRole("button", { name: /Mark shipped|Ready for pickup/ })).toBeVisible();

    for (const path of ["/customers", "/audit", "/catalog/new", "/orders/new"]) {
      await page.goto(`${ADMIN_URL}${path}`);
      await expect(page.getByRole("heading", { name: "Access denied" })).toBeVisible();
    }
    // The API behind the lists enforces the same rule.
    const status = (url: string) => page.evaluate(async (u) => (await fetch(u, { redirect: "manual" })).status, url);
    expect(await status("/api/customers")).toBe(403);
    expect(await status("/api/orders?limit=1")).toBe(200);

    await page.goto(`${ADMIN_URL}/inventory`);
    await expect(page.getByTestId("inventory-table")).toBeVisible();
    await expect(page.getByRole("button", { name: "Adjust" }).first()).toBeVisible();
  });

  test("order manager sees products read-only and cannot publish", async ({ page }) => {
    const product = await buyableProduct(1);
    await loginStaffWithNewTotp(page, "orders@example.com");
    await page.goto(`${ADMIN_URL}/catalog/${product.id}`);
    await expect(page.getByTestId("product-status")).toHaveText("Active");
    await expect(page.getByRole("button", { name: "Save product" })).toHaveCount(0);
    await expect(page.getByText("Publishing needs the catalog.publish permission.")).toBeVisible();
    await expect(page.getByTestId("image-input")).toHaveCount(0);
  });

  test("catalog manager: create a draft, add a variant, upload and reorder images, publish", async ({ page }) => {
    const stamp = String(Date.now());
    // 1x1 PNGs (red, blue): real images for the signed-URL upload.
    const png = (b64: string) => Buffer.from(b64, "base64");
    const red = png("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==");
    const blue = png("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPj/HwADBwIAMCbHYQAAAABJRU5ErkJggg==");

    await loginStaffWithNewTotp(page, "catalog@example.com");
    await page.goto(`${ADMIN_URL}/catalog/new`);
    await page.getByLabel("Title", { exact: true }).fill(`E2E Lamp ${stamp}`);
    await expect(page.getByLabel("URL handle")).toHaveValue(`e2e-lamp-${stamp}`);
    await page.getByRole("button", { name: "Create draft" }).click();
    await expect(page).toHaveURL(/\/catalog\/[0-9a-f-]{36}$/);
    const productId = page.url().split("/").pop() ?? "";
    await expect(page.getByTestId("product-status")).toHaveText("Draft");
    // No active variant yet: publishing is not offered.
    await expect(page.getByRole("button", { name: "Publish now" })).toBeDisabled();

    const newVariant = page.getByRole("form", { name: "New variant" });
    await newVariant.getByLabel("SKU").fill(`e2e-${stamp}`);
    await newVariant.getByLabel("Price").fill("19.99");
    await newVariant.getByRole("button", { name: "Add" }).click();
    await expect(page.getByRole("form", { name: `Variant E2E-${stamp}` })).toBeVisible();

    await page.getByTestId("image-input").setInputFiles([
      { name: "red.png", mimeType: "image/png", buffer: red },
      { name: "blue.png", mimeType: "image/png", buffer: blue },
    ]);
    await expect(page.getByTestId("image-item")).toHaveCount(2);
    const paths = async () => {
      const { data } = await service.from("product_images").select("storage_path").eq("product_id", productId).order("sort_order");
      return (data ?? []).map((r) => r.storage_path);
    };
    const [first, second] = await paths();
    // The file really is in Storage, publicly readable.
    const { data: file } = await service.storage.from("product-images").download(first ?? "");
    expect(file?.size).toBeGreaterThan(0);

    await page.getByTestId("image-item").nth(1).getByRole("button", { name: "Move earlier" }).click();
    await expect.poll(paths).toEqual([second, first]);

    await page.getByRole("button", { name: "Publish now" }).click();
    await expect(page.getByTestId("product-status")).toHaveText("Active");

    const { data: audit } = await service.from("audit_log").select("action").eq("entity_type", "products").eq("entity_id", productId);
    expect(audit?.map((a) => a.action)).toEqual(expect.arrayContaining(["insert", "update"]));

    // Leave the storefront catalogue as it was (other specs pick "the newest active product").
    await service.from("products").update({ status: "archived" }).eq("id", productId);
  });

  test("an admin restricts a customer to Pickup; checkout then only offers Pickup", async ({ page, browser }) => {
    const email = "customer9@example.com";
    const profileId = await profileIdByEmail(email);
    await clearAccountCart(profileId);
    await setAccountDelivery(profileId, null);
    try {
      await loginStaffWithNewTotp(page, "orders@example.com");
      await page.goto(`${ADMIN_URL}/customers/${profileId}`);
      const form = page.getByTestId("account-delivery-form");
      await form.getByLabel("Restrict to specific delivery methods").check();
      await form.getByRole("group", { name: "Allowed delivery methods" }).getByLabel("Store pickup").check();
      await form.getByLabel("Default method").selectOption({ label: "Store pickup" });
      await form.getByRole("button", { name: "Save delivery settings" }).click();
      await expect(form.getByRole("status")).toContainText("Delivery settings saved");

      // The shopper, in their own browser.
      const shopper = await browser.newContext();
      const sp = await shopper.newPage();
      await sp.goto(`${STOREFRONT_URL}/login`);
      const signIn = sp.getByRole("form", { name: "Sign in with email" });
      await signIn.getByLabel("Email").fill(email);
      await signIn.getByLabel("Password").fill("Password123!");
      await signIn.getByRole("button", { name: "Sign in" }).click();
      await expect(sp).toHaveURL(/\/account/);

      const product = await buyableProduct();
      await sp.goto(`${STOREFRONT_URL}/p/${product.slug}`);
      await sp.getByTestId("add-to-cart").click();
      await expect(sp.getByTestId("add-to-cart-status")).toContainText("Added");
      await sp.goto(`${STOREFRONT_URL}/checkout`);
      await expect(sp.getByRole("heading", { name: "Delivery address" })).toBeVisible();
      const other = sp.getByRole("radio", { name: "A different address" });
      if (await other.count()) await other.check();
      await sp.getByLabel("Full name").fill("Customer Nine");
      await sp.getByLabel("Address", { exact: true }).fill("1 Market St");
      await sp.getByLabel("City").fill("San Francisco");
      await sp.getByLabel("State / region").fill("CA");
      await sp.getByLabel("Postal code").fill("94105");
      await sp.getByLabel("Country code").fill("US");

      await expect(sp.getByTestId("delivery-methods").locator('input[name="method"]')).toHaveCount(1);
      await expect(sp.getByTestId("method-pickup")).toBeChecked();
      await shopper.close();

      // The change is in the audit log with before/after.
      const { data: audit } = await service
        .from("audit_log")
        .select("after")
        .eq("entity_type", "account_delivery_settings")
        .eq("entity_id", profileId)
        .order("created_at", { ascending: false })
        .limit(1)
        .single();
      expect((audit?.after as { allowed_method_ids?: string[] } | null)?.allowed_method_ids).toHaveLength(1);
    } finally {
      await setAccountDelivery(profileId, null);
      await clearAccountCart(profileId);
    }
  });
});

async function refundIds(orderId: string): Promise<string[]> {
  const { data } = await service.from("refunds").select("id").eq("order_id", orderId);
  return (data ?? []).map((r) => r.id);
}
