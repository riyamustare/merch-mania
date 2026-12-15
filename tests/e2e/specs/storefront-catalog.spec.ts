import { expect, test } from "@playwright/test";
import { flushRedis, service } from "../lib/admin";
import { STOREFRONT_URL } from "../lib/env";

// Each test starts with empty rate-limit buckets.
test.beforeEach(flushRedis);

async function anyActiveProduct() {
  const { data, error } = await service
    .from("products")
    .select("id, slug, title")
    .eq("status", "active")
    .order("created_at", { ascending: false })
    .limit(1)
    .single();
  if (error) throw error;
  return data;
}

test.describe("storefront: browsing", () => {
  test("home → department → filters → product", async ({ page }) => {
    await page.goto(`${STOREFRONT_URL}/`);
    await expect(page.getByRole("heading", { name: "New arrivals" })).toBeVisible();
    await expect(page.getByTestId("product-card").first()).toBeVisible();

    await page.getByRole("navigation", { name: "Categories" }).getByRole("link", { name: "Apparel" }).click();
    await expect(page).toHaveURL(/\/c\/apparel$/);
    await expect(page.getByRole("heading", { level: 1, name: "Apparel" })).toBeVisible();
    const allCount = Number((await page.getByTestId("result-count").textContent())?.match(/\d+/)?.[0]);
    expect(allCount).toBeGreaterThan(24);

    // Checking a filter submits the form (progressive enhancement) and keeps a shareable URL.
    await page.getByRole("checkbox", { name: /^XL/ }).check();
    await expect(page).toHaveURL(/\/c\/apparel\?.*size=XL/);
    const xlCount = Number((await page.getByTestId("result-count").textContent())?.match(/\d+/)?.[0]);
    expect(xlCount).toBeGreaterThan(0);
    expect(xlCount).toBeLessThan(allCount);
    // Filtered views aren't indexed.
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);

    await page.getByLabel("Sort by").selectOption("price_asc");
    await expect(page).toHaveURL(/sort=price_asc/);

    await page.getByTestId("product-card").first().getByRole("link").click();
    await expect(page).toHaveURL(/\/p\//);
    await expect(page.getByTestId("stock-status")).not.toHaveText("Checking stock…");
  });

  test("pagination uses crawlable links", async ({ page }) => {
    await page.goto(`${STOREFRONT_URL}/c/apparel`);
    await page.getByRole("navigation", { name: "Pagination" }).getByRole("link", { name: "Next" }).click();
    await expect(page).toHaveURL(/\/c\/apparel\?page=2$/);
    await expect(page.getByRole("link", { name: "2", exact: true })).toHaveAttribute("aria-current", "page");
  });

  test("product page: live price and stock, variant switch, structured data", async ({ page }) => {
    const product = await anyActiveProduct();
    await page.goto(`${STOREFRONT_URL}/p/${product.slug}`);
    await expect(page.getByRole("heading", { level: 1, name: product.title })).toBeVisible();
    await expect(page.getByTestId("price")).toHaveText(/\$\d/);
    await expect(page.getByTestId("stock-status")).toHaveText(/In stock|Only \d+ left|Low stock|Out of stock/);

    const jsonLd = JSON.parse((await page.locator('script[type="application/ld+json"]').textContent()) ?? "{}") as {
      "@graph": { "@type": string; name?: string; offers?: { priceCurrency: string } }[];
    };
    const productLd = jsonLd["@graph"].find((n) => n["@type"] === "Product");
    expect(productLd?.name).toBe(product.title);
    expect(productLd?.offers?.priceCurrency).toMatch(/^[A-Z]{3}$/);
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", new RegExp(`/p/${product.slug}$`));
  });

  test("search tolerates typos and suggests as you type", async ({ page }) => {
    await page.goto(`${STOREFRONT_URL}/search?q=hedphones`);
    await expect(page.getByTestId("result-count")).toContainText("close matches");
    await expect(page.getByTestId("product-card").first()).toContainText(/Headphones/);

    const box = page.getByRole("combobox", { name: "Search products" });
    await box.fill("headph");
    const option = page.getByRole("option").first();
    await expect(option).toContainText(/Headphones/);
    await box.press("ArrowDown");
    await box.press("Enter");
    await expect(page).toHaveURL(/\/p\//);
  });

  test("unknown and draft products are not served", async ({ page }) => {
    await page.goto(`${STOREFRONT_URL}/p/no-such-product-anywhere`);
    await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);

    const { data: draft } = await service.from("products").select("slug").eq("status", "draft").limit(1).single();
    await page.goto(`${STOREFRONT_URL}/p/${draft?.slug ?? "x"}`);
    await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
  });

  test("sitemap, robots and APIs", async ({ request }) => {
    const product = await anyActiveProduct();
    const sitemap = await (await request.get(`${STOREFRONT_URL}/sitemap.xml`)).text();
    expect(sitemap).toContain(`/p/${product.slug}</loc>`);
    expect(await (await request.get(`${STOREFRONT_URL}/robots.txt`)).text()).toContain("Sitemap:");

    const availability = await request.get(`${STOREFRONT_URL}/api/products/${product.id}/availability`);
    expect(availability.status()).toBe(200);
    expect((await availability.json()) as unknown[]).not.toHaveLength(0);
    expect((await request.get(`${STOREFRONT_URL}/api/products/not-a-uuid/availability`)).status()).toBe(400);

    // The revalidate endpoint is only for the worker / admin.
    expect((await request.post(`${STOREFRONT_URL}/api/revalidate`, { data: { tags: ["catalog"] } })).status()).toBe(401);
    expect(
      (await request.post(`${STOREFRONT_URL}/api/revalidate`, { data: { tags: ["catalog"] }, headers: { authorization: "Bearer wrong-secret-value" } })).status(),
    ).toBe(401);
  });
});

test.describe("storefront: cache revalidation", () => {
  test("a catalog change reaches the cached product page within seconds", async ({ page }) => {
    const product = await anyActiveProduct();
    const url = `${STOREFRONT_URL}/p/${product.slug}`;
    // Warm the cache.
    await page.goto(url);
    await page.goto(url);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(product.title);

    const renamed = `${product.title} (updated ${String(Date.now())})`;
    const { error } = await service.from("products").update({ title: renamed }).eq("id", product.id);
    expect(error).toBeNull();
    try {
      // DB trigger → queue → pg_cron (5s) → revalidate-worker → /api/revalidate.
      await expect(async () => {
        await page.goto(url);
        await expect(page.getByRole("heading", { level: 1 })).toHaveText(renamed, { timeout: 1000 });
      }).toPass({ timeout: 45_000, intervals: [1000] });
    } finally {
      await service.from("products").update({ title: product.title }).eq("id", product.id);
    }
  });
});
